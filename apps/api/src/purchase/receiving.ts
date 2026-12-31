import { Body, Controller, Get, Injectable, Param, Post, Query } from '@nestjs/common';
import { id as idField, purchaseReturnSchema, receiveSchema, reverseSchema } from '@erp/shared';
import { z } from 'zod';
import { writeAudit, type Actor } from '../audit.js';
import { CurrentActor, Need } from '../auth/auth.guard.js';
import { Db, type Tx } from '../db.js';
import { D, dayOf } from '../decimal.js';
import { AppError, fieldError, notFound, parse } from '../errors.js';
import type { Prisma } from '../generated/prisma/client.js';
import { autoReserve, releaseForOut } from '../sales/follow.js';
import { lockStock, postOnce, postStock, reverseStock, type NewMove } from '../stock/ledger.js';
import { auditStock, describeMoves, productOption, splitSerials } from '../stock/stock.js';
import { receivedByLine } from './progress.js';

// 收货、退货和冲回。仓库用,所有返回都不带采购价。规则见 docs/purchase.md

const listQuery = z.object({
  page: z.coerce.number().int().min(1).max(1_000_000).default(1),
  pageSize: z.coerce.number().int().min(1).max(100).default(20),
  q: z.string().trim().max(100).default(''),
  /** 默认只列等收货的 */
  status: z.enum(['DONE', 'all']).optional(),
});
type Order = Prisma.PurchaseOrderGetPayload<{ include: { lines: true } }>;

@Injectable()
export class ReceivingService {
  constructor(private readonly db: Db) {}

  async list(query: unknown) {
    const { page, pageSize, q, status } = parse(listQuery, query);
    const contains = { contains: q, mode: 'insensitive' as const };
    const where: Prisma.PurchaseOrderWhereInput = {
      status: status === 'DONE' ? 'DONE' : status === 'all' ? { in: ['EFFECTIVE', 'DONE'] } : 'EFFECTIVE',
      ...(q && {
        OR: [
          { code: contains },
          { supplierName: contains },
          { supplierCode: contains },
          { lines: { some: { OR: [{ productCode: contains }, { nameZh: contains }, { nameEn: contains }, { salesOrderCode: contains }] } } },
        ],
      }),
    };
    const [rows, total] = await Promise.all([
      this.db.purchaseOrder.findMany({
        where,
        select: {
          id: true, code: true, status: true, supplierName: true, deliveryDate: true,
          lines: { select: { id: true, quantity: true, productCode: true, nameZh: true }, orderBy: { position: 'asc' } },
        },
        orderBy: status ? [{ date: 'desc' }, { code: 'desc' }] : [{ deliveryDate: 'asc' }, { code: 'asc' }],
        skip: (page - 1) * pageSize,
        take: pageSize,
      }),
      this.db.purchaseOrder.count({ where }),
    ]);
    const received = await receivedByLine(this.db, rows.flatMap((r) => r.lines.map((l) => l.id)));
    return {
      items: rows.map(({ lines, ...r }) => ({
        ...r,
        deliveryDate: dayOf(r.deliveryDate),
        products: lines.slice(0, 2).map((l) => `${l.productCode} ${l.nameZh}`),
        lineCount: lines.length,
        receivedLines: lines.filter((l) => received.get(l.id)?.greaterThanOrEqualTo(l.quantity)).length,
        partly: lines.some((l) => received.get(l.id)?.greaterThan(0)),
      })),
      total,
    };
  }

  async get(id: string) {
    if (!idField().safeParse(id).success) throw notFound();
    const order = await this.db.purchaseOrder.findUnique({
      where: { id },
      include: { lines: { orderBy: { position: 'asc' }, include: { product: { select: productOption } } } },
    });
    if (!order || !['EFFECTIVE', 'DONE'].includes(order.status)) throw notFound();
    const received = await receivedByLine(this.db, order.lines.map((l) => l.id));
    return {
      id: order.id,
      code: order.code,
      status: order.status,
      supplierName: order.supplierName,
      deliveryDate: dayOf(order.deliveryDate),
      deliverTo: order.deliverTo,
      tolerancePercent: order.tolerancePercent.toFixed(),
      remark: order.remark,
      lines: order.lines.map((l) => {
        const done = received.get(l.id) ?? new D(0);
        return {
          id: l.id,
          productId: l.productId,
          productCode: l.productCode,
          nameZh: l.nameZh,
          nameEn: l.nameEn,
          spec: l.spec,
          unitCode: l.unitCode,
          product: l.product,
          quantity: l.quantity.toFixed(),
          received: done.toFixed(),
          left: D.max(new D(l.quantity).minus(done), 0).toFixed(),
          salesOrderCode: l.salesOrderCode,
          remark: l.remark,
        };
      }),
    };
  }

  async receive(actor: Actor, id: string, body: unknown) {
    const input = parse(receiveSchema, body);
    await postOnce(this.db, actor, input.id, async (tx) => {
      const order = await this.lock(tx, id, ['EFFECTIVE']);
      const received = await receivedByLine(tx, order.lines.map((l) => l.id));
      await this.checkUnits(tx, order);
      const moves: NewMove[] = [];
      const adding = new Map<string, D>();
      for (const [i, l] of input.lines.entries()) {
        const path = `lines.${i}`;
        const line = order.lines.find((x) => x.id === l.lineId);
        if (!line) throw fieldError(`${path}.lineId`, 'reference');
        const unitCost = new D(line.unitPrice).times(order.rate!);
        const quantity = l.serials.length ? new D(l.serials.length) : new D(l.quantity!);
        const total = (adding.get(line.id) ?? new D(0)).plus(quantity);
        adding.set(line.id, total);
        const most = new D(line.quantity).times(new D(100).plus(order.tolerancePercent)).div(100);
        if (total.plus(received.get(line.id) ?? 0).greaterThan(most)) {
          throw fieldError(`${path}.${l.serials.length ? 'serials' : 'quantity'}`, 'overReceived');
        }
        moves.push(
          ...splitSerials(
            { path, productId: line.productId, locationId: l.locationId, batchNo: l.batchNo, unitCost, refId: line.id, remark: l.remark },
            l.serials,
            l.quantity,
            1,
          ),
        );
      }
      const { code } = await postStock(tx, actor, { id: input.id, kind: 'PURCHASE', date: input.date, ...this.source(order), remark: input.remark }, moves, {
        batchStatus: input.inspect ? 'PENDING' : 'PASSED',
      });
      // 专门为订单买的货,收到就留给那张订单
      await autoReserve(
        tx,
        order.lines.flatMap((l) => (l.salesLineId && adding.has(l.id) ? [{ salesLineId: l.salesLineId, quantity: adding.get(l.id)! }] : [])),
      );
      await this.finish(tx, actor, order, 'RECEIVE', input.id, code, input.remark);
    });
    return this.get(id);
  }

  async giveBack(actor: Actor, id: string, body: unknown) {
    const input = parse(purchaseReturnSchema, body);
    await postOnce(this.db, actor, input.id, async (tx) => {
      const order = await this.lock(tx, id, ['EFFECTIVE', 'DONE']);
      const received = await receivedByLine(tx, order.lines.map((l) => l.id));
      const moves: NewMove[] = [];
      const returning = new Map<string, D>();
      for (const [i, l] of input.lines.entries()) {
        const path = `lines.${i}`;
        const line = order.lines.find((x) => x.id === l.lineId);
        if (!line) throw fieldError(`${path}.lineId`, 'reference');
        const unitCost = new D(line.unitPrice).times(order.rate!);
        const quantity = l.serials.length ? new D(l.serials.length) : new D(l.quantity!);
        const total = (returning.get(line.id) ?? new D(0)).plus(quantity);
        returning.set(line.id, total);
        if (total.greaterThan(received.get(line.id) ?? 0)) {
          throw fieldError(`${path}.${l.serials.length ? 'serials' : 'quantity'}`, 'overReturned');
        }
        const base = { path, productId: line.productId, locationId: l.locationId, batchNo: l.batchNo, refId: line.id, remark: l.remark };
        for (const m of splitSerials(base, l.serials, l.quantity, -1)) {
          moves.push({ ...m, amount: unitCost.times(new D(m.quantity).abs()).toDecimalPlaces(4) });
        }
      }
      await lockStock(tx, moves.map((m) => m.productId));
      const consume = await releaseForOut(
        tx,
        order.lines.flatMap((l) => (l.salesLineId && returning.has(l.id) ? [{ salesLineId: l.salesLineId, quantity: returning.get(l.id)! }] : [])),
      );
      const { code } = await postStock(
        tx,
        actor,
        { id: input.id, kind: 'PURCHASE_RETURN', date: input.date, ...this.source(order), remark: input.remark },
        moves,
        { consume },
      );
      await this.finish(tx, actor, order, 'RETURN', input.id, code, input.remark, input.replace);
    });
    return this.get(id);
  }

  /** 冲回这张采购单的一次收货或退货 */
  async reverse(actor: Actor, id: string, documentId: string, body: unknown) {
    const input = parse(reverseSchema, body);
    if (!idField().safeParse(documentId).success) throw notFound();
    await postOnce(this.db, actor, input.id, async (tx) => {
      const order = await this.lock(tx, id, ['EFFECTIVE', 'DONE']);
      const doc = await tx.stockDocument.findFirst({ where: { id: documentId, sourceId: id }, include: { moves: true } });
      if (!doc) throw notFound();
      await lockStock(tx, doc.moves.map((m) => m.productId));
      if (doc.kind === 'PURCHASE') {
        const back = new Map<string, D>();
        for (const m of doc.moves) back.set(m.refId!, (back.get(m.refId!) ?? new D(0)).plus(m.quantity));
        const release = await releaseForOut(
          tx,
          order.lines.flatMap((l) => (l.salesLineId && back.has(l.id) ? [{ salesLineId: l.salesLineId, quantity: back.get(l.id)! }] : [])),
        );
        for (const [salesLineId, quantity] of release) {
          await tx.stockReservation.update({ where: { salesLineId }, data: { quantity: { decrement: quantity } } });
        }
      }
      const { code } = await reverseStock(tx, actor, documentId, input);
      await auditStock(tx, actor, documentId, doc.code, 'REVERSE', input.reason);
      await this.finish(tx, actor, order, 'REVERSE', input.id, code, input.reason, true);
    });
    return this.get(id);
  }

  // ───────────── 内部 ─────────────

  private source(order: Order) {
    return { partnerName: order.supplierName, sourceId: order.id, sourceCode: order.code };
  }

  private async lock(tx: Tx, id: string, statuses: string[]): Promise<Order> {
    if (!idField().safeParse(id).success) throw notFound();
    await tx.$queryRaw`SELECT id FROM "PurchaseOrder" WHERE id = ${id}::uuid FOR UPDATE`;
    const order = await tx.purchaseOrder.findUnique({ where: { id }, include: { lines: { orderBy: { position: 'asc' } } } });
    if (!order) throw notFound();
    if (!statuses.includes(order.status)) throw new AppError(422, 'purchaseNotOpen');
    return order;
  }

  /** 下单之后产品改了单位的话,数量就对不上了 */
  private async checkUnits(tx: Tx, order: Order) {
    const products = await tx.product.findMany({ where: { id: { in: order.lines.map((l) => l.productId) } }, select: { id: true, unitCode: true } });
    const changed = order.lines.find((l) => products.find((p) => p.id === l.productId)?.unitCode !== l.unitCode);
    if (changed) throw new AppError(422, 'unitChanged');
  }

  /** 记录,并按收齐与否改采购单状态。reopen:还要继续收货 */
  private async finish(tx: Tx, actor: Actor, order: Order, action: string, stockId: string, code: string, note: string, reopen = false) {
    await auditStock(tx, actor, stockId, code, 'CREATE', note);
    const received = await receivedByLine(tx, order.lines.map((l) => l.id));
    const full = order.lines.every((l) => received.get(l.id)?.greaterThanOrEqualTo(l.quantity));
    const status = full && order.status === 'EFFECTIVE' ? 'DONE' : !full && reopen && order.status === 'DONE' ? 'EFFECTIVE' : order.status;
    await tx.purchaseOrder.update({ where: { id: order.id }, data: { status, version: { increment: 1 } } });
    const entry = { entity: 'purchase-orders' as const, entityId: order.id, label: `${order.code} ${order.supplierName}` };
    await writeAudit(tx, actor, {
      ...entry,
      action,
      changes: { stockDocument: [null, code], items: [null, await describeMoves(tx, stockId)], ...(note && { note: [null, note] }) },
    });
    if (status !== order.status) await writeAudit(tx, actor, { ...entry, action: status === 'DONE' ? 'COMPLETE' : 'REOPEN', changes: {} });
  }
}

@Controller('purchase/receiving')
@Need('purchase.receive')
export class ReceivingController {
  constructor(private readonly receiving: ReceivingService) {}

  @Get()
  list(@Query() query: unknown) {
    return this.receiving.list(query);
  }

  @Get(':id')
  get(@Param('id') id: string) {
    return this.receiving.get(id);
  }

  @Post(':id/receive')
  receive(@CurrentActor() actor: Actor, @Param('id') id: string, @Body() body: unknown) {
    return this.receiving.receive(actor, id, body);
  }

  @Post(':id/return')
  giveBack(@CurrentActor() actor: Actor, @Param('id') id: string, @Body() body: unknown) {
    return this.receiving.giveBack(actor, id, body);
  }

  @Post(':id/reverse/:documentId')
  reverse(
    @CurrentActor() actor: Actor,
    @Param('id') id: string,
    @Param('documentId') documentId: string,
    @Body() body: unknown,
  ) {
    return this.receiving.reverse(actor, id, documentId, body);
  }
}
