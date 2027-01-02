import { Body, Controller, Get, Injectable, Param, Post, Query } from '@nestjs/common';
import { id as idField, reverseSchema, shipSchema } from '@erp/shared';
import { z } from 'zod';
import { writeAudit, type Actor } from '../audit.js';
import { CurrentActor, Need } from '../auth/auth.guard.js';
import { rejectDeclared } from '../customs/links.js';
import { Db, type Tx } from '../db.js';
import { D, dayOf, sum, toDate } from '../decimal.js';
import { AppError, fieldError, notFound, parse } from '../errors.js';
import { failedFinal } from '../inspection/inspection.js';
import type { Prisma } from '../generated/prisma/client.js';
import { autoReserve } from '../sales/follow.js';
import { postOnce, postStock, reverseStock, type NewMove } from '../stock/ledger.js';
import { auditStock, describeMoves, productOption, splitSerials } from '../stock/stock.js';
import { checkShippable, lockCustomer, shipmentLabel } from './shipping.js';

// 仓库按发货单配货出库。所有返回都不带售价。规则见 docs/shipping.md

const listQuery = z.object({
  page: z.coerce.number().int().min(1).max(1_000_000).default(1),
  pageSize: z.coerce.number().int().min(1).max(100).default(20),
  q: z.string().trim().max(100).default(''),
  /** 默认只列等出库的 */
  status: z.enum(['SHIPPED', 'all']).optional(),
});
type Shipment = Prisma.ShipmentGetPayload<{ include: { lines: true } }>;

@Injectable()
export class DeliveryService {
  constructor(private readonly db: Db) {}

  async list(query: unknown) {
    const { page, pageSize, q, status } = parse(listQuery, query);
    const contains = { contains: q, mode: 'insensitive' as const };
    const where: Prisma.ShipmentWhereInput = {
      status: status === 'all' ? { in: ['READY', 'SHIPPED'] } : (status ?? 'READY'),
      ...(q && {
        OR: [
          { code: contains },
          { customerName: contains },
          { containerNo: contains },
          { lines: { some: { OR: [{ productCode: contains }, { nameZh: contains }, { nameEn: contains }, { orderCode: contains }] } } },
        ],
      }),
    };
    const [rows, total] = await Promise.all([
      this.db.shipment.findMany({
        where,
        select: {
          id: true, code: true, status: true, date: true, shippedOn: true, customerName: true, destinationPort: true,
          lines: { select: { productCode: true, nameZh: true, orderCode: true, cartons: true }, orderBy: { position: 'asc' } },
        },
        orderBy: status ? [{ date: 'desc' }, { code: 'desc' }] : [{ date: 'asc' }, { code: 'asc' }],
        skip: (page - 1) * pageSize,
        take: pageSize,
      }),
      this.db.shipment.count({ where }),
    ]);
    return {
      items: rows.map(({ lines, ...r }) => ({
        ...r,
        date: dayOf(r.date),
        shippedOn: dayOf(r.shippedOn),
        orders: [...new Set(lines.map((l) => l.orderCode))],
        products: lines.slice(0, 2).map((l) => `${l.productCode} ${l.nameZh}`),
        lineCount: lines.length,
        cartons: lines.reduce((s, l) => s + (l.cartons ?? 0), 0),
      })),
      total,
    };
  }

  async get(id: string) {
    if (!idField().safeParse(id).success) throw notFound();
    const s = await this.db.shipment.findUnique({
      where: { id },
      include: { lines: { orderBy: { position: 'asc' }, include: { product: { select: { ...productOption, qtyPerCarton: true } } } } },
    });
    if (!s || !['READY', 'SHIPPED'].includes(s.status)) throw notFound();
    return {
      id: s.id,
      code: s.code,
      status: s.status,
      date: dayOf(s.date),
      shippedOn: dayOf(s.shippedOn),
      customerName: s.customerName,
      destinationPort: s.destinationPort,
      marks: s.marks,
      containerNo: s.containerNo,
      sealNo: s.sealNo,
      remark: s.remark,
      /** 最近一次验货不合格的产品,重验合格或让步接收以前不能出 */
      failed: s.status === 'READY' ? (await failedFinal(this.db, id)).map((f) => f.productId) : [],
      lines: s.lines.map((l) => ({
        id: l.id,
        productId: l.productId,
        productCode: l.productCode,
        nameZh: l.nameZh,
        nameEn: l.nameEn,
        spec: l.spec,
        unitCode: l.unitCode,
        product: { ...l.product, qtyPerCarton: l.product.qtyPerCarton?.toFixed() ?? null },
        quantity: l.quantity.toFixed(),
        cartons: l.cartons,
        grossWeight: l.grossWeight?.toFixed() ?? null,
        netWeight: l.netWeight?.toFixed() ?? null,
        orderCode: l.orderCode,
        customerRef: l.customerRef,
        remark: l.remark,
      })),
    };
  }

  async ship(actor: Actor, id: string, body: unknown) {
    const input = parse(shipSchema, body);
    await postOnce(this.db, actor, input.id, async (tx) => {
      const shipment = await this.lock(tx, id, 'READY');
      const orders = await tx.salesDocument.findMany({ where: { id: { in: shipment.lines.map((l) => l.orderId) } }, select: { code: true, status: true } });
      if (orders.some((o) => o.status !== 'EFFECTIVE')) throw new AppError(422, 'orderClosed');
      const products = await tx.product.findMany({ where: { id: { in: shipment.lines.map((l) => l.productId) } }, select: { id: true, unitCode: true } });
      if (shipment.lines.some((l) => products.find((p) => p.id === l.productId)?.unitCode !== l.unitCode)) throw new AppError(422, 'unitChanged');
      await checkShippable(tx, id, shipment.lines);
      if ((await failedFinal(tx, id)).length) throw new AppError(422, 'inspectionFailed');
      const moves: NewMove[] = [];
      const picked = new Map<string, D[]>();
      for (const [i, l] of input.lines.entries()) {
        const path = `lines.${i}`;
        const line = shipment.lines.find((x) => x.id === l.lineId);
        if (!line) throw fieldError(`${path}.lineId`, 'reference');
        picked.set(line.id, [...(picked.get(line.id) ?? []), l.serials.length ? new D(l.serials.length) : new D(l.quantity!)]);
        moves.push(...splitSerials({ path, productId: line.productId, locationId: l.locationId, batchNo: l.batchNo, refId: line.id }, l.serials, l.quantity, -1));
      }
      // 实际出的和发货单要一样多。临时改数量要先退回发货单,免得发票和实物对不上
      for (const line of shipment.lines) {
        if (sum(picked.get(line.id) ?? []).equals(line.quantity)) continue;
        const at = input.lines.findLastIndex((l) => l.lineId === line.id);
        if (at < 0) throw new AppError(422, 'pickMismatch');
        throw fieldError(`lines.${at}.${input.lines[at]!.serials.length ? 'serials' : 'quantity'}`, 'pickMismatch');
      }
      const { code } = await postStock(
        tx,
        actor,
        { id: input.id, kind: 'SHIPMENT', date: input.date, partnerName: shipment.customerName, sourceId: id, sourceCode: shipment.code, remark: input.remark },
        moves,
        { consume: new Map(shipment.lines.map((l) => [l.salesLineId, new D(l.quantity)])) },
      );
      await tx.shipment.update({ where: { id }, data: { status: 'SHIPPED', shippedOn: toDate(input.date), version: { increment: 1 } } });
      await this.audit(tx, actor, shipment, 'SHIP', input.id, code, input.remark);
    });
    return this.get(id);
  }

  /** 冲回出库:货退回原来的仓位,重新留给订单,发货单回到“已通知仓库” */
  async reverse(actor: Actor, id: string, body: unknown) {
    const input = parse(reverseSchema, body);
    await postOnce(this.db, actor, input.id, async (tx) => {
      const shipment = await this.lock(tx, id, 'SHIPPED');
      const orders = await tx.salesDocument.findMany({ where: { id: { in: shipment.lines.map((l) => l.orderId) } }, select: { status: true } });
      if (orders.some((o) => o.status !== 'EFFECTIVE')) throw new AppError(422, 'orderClosed');
      if (await tx.customerReturn.findFirst({ where: { shipmentId: id, status: { not: 'VOID' } } })) throw new AppError(422, 'shipmentHasReturns');
      await rejectDeclared(tx, id, true);
      const doc = await tx.stockDocument.findFirstOrThrow({ where: { sourceId: id, kind: 'SHIPMENT', reversalOfId: null, reversedBy: null } });
      const { code } = await reverseStock(tx, actor, doc.id, input);
      await auditStock(tx, actor, doc.id, doc.code, 'REVERSE', input.reason);
      await tx.shipment.update({
        where: { id },
        data: { status: 'READY', shippedOn: null, docsReleasedOn: null, statusNote: input.reason, version: { increment: 1 } },
      });
      await autoReserve(tx, shipment.lines.map((l) => ({ salesLineId: l.salesLineId, quantity: new D(l.quantity) })));
      await this.audit(tx, actor, shipment, 'REVERSE', input.id, code, input.reason);
    });
    return this.get(id);
  }

  private async lock(tx: Tx, id: string, status: string): Promise<Shipment> {
    if (!idField().safeParse(id).success) throw notFound();
    const found = await tx.shipment.findUnique({ where: { id }, select: { customerId: true } });
    if (!found) throw notFound();
    await lockCustomer(tx, found.customerId);
    await tx.$queryRaw`SELECT id FROM "Shipment" WHERE id = ${id}::uuid FOR UPDATE`;
    const row = await tx.shipment.findUniqueOrThrow({ where: { id }, include: { lines: { orderBy: { position: 'asc' } } } });
    if (row.status !== status) throw new AppError(422, 'shipmentNotReady');
    return row;
  }

  private async audit(tx: Tx, actor: Actor, shipment: Shipment, action: string, stockId: string, code: string, note: string) {
    await auditStock(tx, actor, stockId, code, 'CREATE', note);
    await writeAudit(tx, actor, {
      entity: 'shipments',
      entityId: shipment.id,
      label: shipmentLabel(shipment),
      action,
      changes: { stockDocument: [null, code], items: [null, await describeMoves(tx, stockId)], ...(note && { note: [null, note] }) },
    });
  }
}

@Controller('deliveries')
@Need('shipment.ship')
export class DeliveryController {
  constructor(private readonly delivery: DeliveryService) {}

  @Get()
  list(@Query() query: unknown) {
    return this.delivery.list(query);
  }

  @Get(':id')
  get(@Param('id') id: string) {
    return this.delivery.get(id);
  }

  @Post(':id/ship')
  ship(@CurrentActor() actor: Actor, @Param('id') id: string, @Body() body: unknown) {
    return this.delivery.ship(actor, id, body);
  }

  @Post(':id/reverse')
  reverse(@CurrentActor() actor: Actor, @Param('id') id: string, @Body() body: unknown) {
    return this.delivery.reverse(actor, id, body);
  }
}
