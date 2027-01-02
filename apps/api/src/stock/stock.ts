import { Body, Controller, Get, HttpCode, Injectable, Param, Post, Query } from '@nestjs/common';
import {
  can,
  day,
  id as idField,
  inspectSchema,
  MANUAL_STOCK_KINDS,
  parseScan,
  PRODUCT_TYPES,
  reserveSchema,
  reverseSchema,
  shortSerials,
  STOCK_KINDS,
  stockDocumentSchema,
  type StockKind,
} from '@erp/shared';
import { z } from 'zod';
import { toAuditEntry, writeAudit, type Actor } from '../audit.js';
import { CurrentActor, Need, SignedIn } from '../auth/auth.guard.js';
import { ownerScope } from '../auth/scope.js';
import { Db, type Tx } from '../db.js';
import { D, dayOf, toDate } from '../decimal.js';
import { AppError, conflict, fieldError, forbidden, notFound, parse } from '../errors.js';
import { Prisma } from '../generated/prisma/client.js';
import { orderDemand } from '../sales/follow.js';
import { finishedByOrder } from '../production/progress.js';
import { incomingByProduct, incomingForLines } from '../purchase/progress.js';
import { lockStock, postOnce, postStock, reverseStock, stockTotals, type NewMove } from './ledger.js';

// 库存查询和手工出入库。规则见 docs/stock.md,过账在 ledger.ts

const paging = {
  page: z.coerce.number().int().min(1).max(1_000_000).default(1),
  pageSize: z.coerce.number().int().min(1).max(100).default(20),
  q: z.string().trim().max(100).default(''),
};
const productQuery = z.object({
  ...paging,
  type: z.enum(PRODUCT_TYPES).optional(),
  warehouseId: idField().optional(),
  /** in 有库存或有预留的;short 预留超过可用的;hold 有待检或不合格的;all 全部产品 */
  show: z.enum(['in', 'low', 'short', 'hold', 'all']).default('in'),
});
const moveQuery = z.object({
  ...paging,
  productId: idField().optional(),
  batchNo: z.string().trim().toUpperCase().max(50).optional(),
  serialNo: z.string().trim().toUpperCase().max(50).optional(),
  documentId: idField().optional(),
});
const documentQuery = z.object({
  ...paging,
  kind: z.enum(STOCK_KINDS).optional(),
  sourceId: idField().optional(),
  from: day().optional(),
  to: day().optional(),
});
const balanceQuery = z.object({
  productId: idField().optional(),
  warehouseId: idField().optional(),
  locationId: idField().optional(),
  /** outside 是外加工厂里的 */
  place: z.enum(['own', 'outside', 'all']).default('own'),
});
const optionQuery = z.object({ q: z.string().trim().max(100).default(''), id: idField().optional() });

export const productOption = {
  id: true,
  code: true,
  nameZh: true,
  nameEn: true,
  spec: true,
  type: true,
  unitCode: true,
  active: true,
  trackBatch: true,
  trackSerial: true,
} as const;

const canSeeCost = (actor: Actor) => can(actor.permissions, 'stock.cost');
/** 客户名称只给能看全部客户的人和仓库看,供应商名称给能看供应商的人和仓库看 */
export const canSeePartner = (actor: Actor, kind: string) =>
  can(actor.permissions, 'stock.edit') ||
  can(actor.permissions, kind === 'SHIPMENT' || kind === 'CUSTOMER_RETURN' ? 'customer.viewAll' : 'supplier.view');

/** 流水的一行。同一张单据同一行的几十个序列号合成一行显示 */
interface MoveLine {
  documentId: string;
  position: number;
  productId: string;
  productCode: string;
  nameZh: string;
  nameEn: string;
  spec: string;
  unitCode: string;
  locationId: string | null;
  warehouseCode: string;
  locationCode: string;
  batchNo: string;
  serials: string[];
  quantity: string;
  amount?: string;
  remark: string;
}

/** 一个批次合不合格。这里和验货单都用它 */
export async function judgeBatch(tx: Tx, actor: Actor, { productId, batchNo }: { productId: string; batchNo: string }, status: 'PASSED' | 'REJECTED', note: string, version?: number) {
  await lockStock(tx, [productId]);
  const key = { productId_batchNo: { productId, batchNo } };
  const batch = await tx.stockBatch.findUnique({ where: key, include: { product: { select: { code: true } } } });
  if (!batch) return null;
  if (version !== undefined && batch.version !== version) throw conflict();
  if (status === 'REJECTED' && !note) throw fieldError('note', 'required');
  const row = await tx.stockBatch.update({ where: key, data: { status, note, version: { increment: 1 } } });
  await writeAudit(tx, actor, {
    entity: 'stock-batches',
    entityId: `${productId}|${batchNo}`,
    label: `${batch.product.code} ${batchNo}`,
    action: 'UPDATE',
    changes: { batchStatus: [batch.status, status], ...(note && { note: [batch.note, note] }) },
  });
  return row;
}

@Injectable()
export class StockService {
  constructor(private readonly db: Db) {}

  // ───────────── 查询 ─────────────

  /** take 给导出用:不分页,从头取这么多条 */
  async products(actor: Actor, query: unknown, take?: number) {
    const { page, pageSize, q: typed, type, warehouseId, show } = parse(productQuery, query);
    // 在搜索框里扫标签,只按产品编号找
    const scanned = parseScan(typed);
    const q = scanned.kind === 'PRODUCT' ? scanned.code : typed;
    const [totals, low] = await Promise.all([stockTotals(this.db), show === 'low' ? this.belowMinimum() : []]);
    const contains = { contains: q, mode: 'insensitive' as const };
    const chosen =
      show === 'low'
        ? low
        : [...totals.values()]
            .filter((t) => (show === 'short' ? new D(t.reserved).greaterThan(t.usable) : show === 'hold' ? !new D(t.hold).isZero() : true))
            .map((t) => t.productId);
    const where: Prisma.ProductWhereInput = {
      type,
      ...(show === 'all' ? { active: true } : { id: { in: chosen } }),
      ...(warehouseId && { stockBalances: { some: { quantity: { gt: 0 }, location: { warehouseId } } } }),
      ...(q && {
        OR: [
          { code: contains },
          { nameZh: contains },
          { nameEn: contains },
          { spec: contains },
          { barcode: contains },
          // 批次和序列号要完整输入
          { stockBalances: { some: { quantity: { gt: 0 }, OR: [{ batchNo: q.toUpperCase() }, { serialNo: q.toUpperCase() }] } } },
        ],
      }),
    };
    const [rows, total] = await Promise.all([
      this.db.product.findMany({
        where,
        select: { ...productOption, minStock: true, stockValue: true },
        orderBy: { code: 'asc' },
        skip: take ? 0 : (page - 1) * pageSize,
        take: take ?? pageSize,
      }),
      this.db.product.count({ where }),
    ]);
    const incoming = await this.incoming(rows.map((r) => r.id));
    return {
      items: rows.map(({ stockValue, ...p }) => ({
        ...p,
        ...this.totalsOf(totals.get(p.id)),
        incoming: incoming.get(p.id)?.toFixed() ?? '0',
        ...(canSeeCost(actor) && this.valueOf(stockValue)),
      })),
      total,
      ...(canSeeCost(actor) && {
        value: (await this.db.stockValue.aggregate({ _sum: { amount: true } }))._sum.amount?.toFixed(2) ?? '0',
      }),
    };
  }

  /** 能用的比安全库存少的产品 */
  private async belowMinimum(): Promise<string[]> {
    const products = await this.db.product.findMany({ where: { active: true, minStock: { gt: 0 } }, select: { id: true, minStock: true } });
    const totals = await stockTotals(this.db, products.map((p) => p.id));
    return products.filter((p) => p.minStock!.greaterThan(totals.get(p.id)?.usable ?? 0)).map((p) => p.id);
  }

  async product(actor: Actor, id: string) {
    if (!idField().safeParse(id).success) throw notFound();
    const product = await this.db.product.findUnique({ where: { id }, select: { ...productOption, minStock: true, stockValue: true } });
    if (!product) throw notFound();
    const [totals, balances, batches, reservations, incoming] = await Promise.all([
      stockTotals(this.db, [id]),
      this.balances({ productId: id, place: 'all' }),
      this.db.stockBatch.findMany({ where: { productId: id }, orderBy: [{ date: 'desc' }, { batchNo: 'desc' }], take: 200 }),
      this.db.stockReservation.findMany({
        where: { productId: id, quantity: { gt: 0 } },
        include: { salesLine: { select: { deliveryDate: true, document: { select: { id: true, code: true, deliveryDate: true } } } } },
      }),
      this.incoming([id]),
    ]);
    const { stockValue, ...p } = product;
    return {
      ...p,
      ...this.totalsOf(totals.get(id)),
      incoming: incoming.get(id)?.toFixed() ?? '0',
      ...(canSeeCost(actor) && this.valueOf(stockValue)),
      balances,
      batches: batches.map((b) => ({
        ...b,
        date: dayOf(b.date),
        partnerName: canSeePartner(actor, 'PURCHASE') ? b.partnerName : '',
      })),
      reservations: reservations
        .map((r) => ({
          salesLineId: r.salesLineId,
          orderId: r.salesLine.document.id,
          orderCode: r.salesLine.document.code,
          deliveryDate: dayOf(r.salesLine.deliveryDate ?? r.salesLine.document.deliveryDate),
          quantity: r.quantity.toFixed(),
        }))
        .sort((a, b) => ((a.deliveryDate ?? '') < (b.deliveryDate ?? '') ? -1 : 1)),
    };
  }

  /** 选货时用:每个仓位、批次、序列号各有多少 */
  async balances(query: unknown) {
    const { productId, warehouseId, locationId, place } = parse(balanceQuery, query);
    if (!productId && !warehouseId && !locationId) throw fieldError('locationId', 'required');
    const rows = await this.db.stockBalance.findMany({
      where: {
        quantity: { gt: 0 },
        productId,
        locationId,
        location: { warehouseId, ...(place !== 'all' && { warehouse: { type: place === 'own' ? 'OWN' : { not: 'OWN' } } }) },
      },
      include: {
        product: { select: productOption },
        location: { select: { id: true, code: true, zone: true, warehouse: { select: { code: true, nameZh: true, nameEn: true, type: true } } } },
      },
      orderBy: [{ product: { code: 'asc' } }, { location: { code: 'asc' } }, { batchNo: 'asc' }, { serialNo: 'asc' }],
      take: 5000,
    });
    const statuses = await this.db.stockBatch.findMany({
      where: { productId: { in: [...new Set(rows.map((r) => r.productId))] }, status: { not: 'PASSED' } },
    });
    return rows.map((r) => ({
      productId: r.productId,
      product: r.product,
      locationId: r.locationId,
      location: r.location,
      batchNo: r.batchNo,
      serialNo: r.serialNo,
      quantity: r.quantity.toFixed(),
      status: statuses.find((s) => s.productId === r.productId && s.batchNo === r.batchNo)?.status ?? 'PASSED',
    }));
  }

  async moves(actor: Actor, query: unknown) {
    const { page, pageSize, productId, batchNo, serialNo } = parse(moveQuery, query);
    if (!productId && !batchNo && !serialNo) throw fieldError('productId', 'required');
    const where = Prisma.sql`
      ${productId ? Prisma.sql`m."productId" = ${productId}::uuid` : Prisma.sql`true`}
      AND ${batchNo ? Prisma.sql`m."batchNo" = ${batchNo}` : Prisma.sql`true`}
      AND ${serialNo ? Prisma.sql`m."serialNo" = ${serialNo}` : Prisma.sql`true`}
      AND ${canSeeCost(actor) ? Prisma.sql`true` : Prisma.sql`m.quantity <> 0`}`;
    const lines = await this.moveLines(where, pageSize + 1, (page - 1) * pageSize);
    const documents = await this.db.stockDocument.findMany({
      where: { id: { in: [...new Set(lines.map((l) => l.documentId))] } },
      include: { reversedBy: { select: { code: true } } },
    });
    return {
      items: lines.slice(0, pageSize).map((l) => {
        const d = documents.find((x) => x.id === l.documentId)!;
        return { ...this.visibleLine(actor, l), document: this.header(actor, d) };
      }),
      more: lines.length > pageSize,
    };
  }

  async documents(actor: Actor, query: unknown) {
    const { page, pageSize, q, kind, sourceId, from, to } = parse(documentQuery, query);
    const contains = { contains: q, mode: 'insensitive' as const };
    const where: Prisma.StockDocumentWhereInput = {
      sourceId,
      AND: [
        { kind },
        canSeeCost(actor) ? {} : { kind: { not: 'REVALUE' } },
        from ? { date: { gte: toDate(from) } } : {},
        to ? { date: { lte: toDate(to) } } : {},
        q
          ? {
              OR: [
                { code: contains },
                { sourceCode: contains },
                { remark: contains },
                ...(can(actor.permissions, 'stock.edit') ? [{ partnerName: contains }] : []),
                { moves: { some: { OR: [{ productCode: contains }, { nameZh: contains }, { batchNo: q.toUpperCase() }, { serialNo: q.toUpperCase() }] } } },
              ],
            }
          : {},
      ],
    };
    const [rows, total] = await Promise.all([
      this.db.stockDocument.findMany({
        where,
        include: { reversedBy: { select: { code: true } } },
        orderBy: [{ date: 'desc' }, { createdAt: 'desc' }],
        skip: (page - 1) * pageSize,
        take: pageSize,
      }),
      this.db.stockDocument.count({ where }),
    ]);
    const summary = await this.db.$queryRaw<{ documentId: string; products: string[]; count: bigint }[]>`
      SELECT "documentId", (array_agg(DISTINCT "productCode" || ' ' || "nameZh"))[1:2] AS products, count(DISTINCT "productId") AS count
      FROM "StockMove" WHERE "documentId" = ANY(${rows.map((r) => r.id)}::uuid[]) GROUP BY 1`;
    return {
      items: rows.map((d) => {
        const s = summary.find((x) => x.documentId === d.id);
        return { ...this.header(actor, d), products: s?.products ?? [], productCount: Number(s?.count ?? 0) };
      }),
      total,
    };
  }

  async document(actor: Actor, id: string) {
    if (!idField().safeParse(id).success) throw notFound();
    const d = await this.db.stockDocument.findUnique({
      where: { id },
      include: { reversedBy: { select: { id: true, code: true } }, reversalOf: { select: { id: true, code: true } } },
    });
    if (!d || (d.kind === 'REVALUE' && !canSeeCost(actor))) throw notFound();
    const lines = await this.moveLines(Prisma.sql`m."documentId" = ${id}::uuid`, 5000, 0, true);
    return { ...this.header(actor, d), reversedBy: d.reversedBy, reversalOf: d.reversalOf, lines: lines.map((l) => this.visibleLine(actor, l)) };
  }

  async history(actor: Actor, entity: 'stock-documents' | 'stock-batches', entityId: string) {
    if (entity === 'stock-documents') await this.document(actor, entityId);
    const rows = await this.db.auditLog.findMany({ where: { entity, entityId }, orderBy: { id: 'desc' }, take: 200 });
    return rows.map(toAuditEntry);
  }

  async productOptions(query: unknown) {
    const { q, id } = parse(optionQuery, query);
    const contains = { contains: q, mode: 'insensitive' as const };
    return this.db.product.findMany({
      where: id
        ? { id }
        : { active: true, OR: [{ code: contains }, { nameZh: contains }, { nameEn: contains }, { spec: contains }, { barcode: contains }] },
      select: productOption,
      orderBy: { code: 'asc' },
      take: 30,
    });
  }

  /** 自己仓库的仓位。数量不多,一次全部给出 */
  async locationOptions() {
    const rows = await this.db.location.findMany({
      where: { warehouse: { type: 'OWN' } },
      select: { id: true, code: true, zone: true, active: true, warehouse: { select: { id: true, code: true, nameZh: true, nameEn: true, active: true } } },
      orderBy: [{ warehouse: { code: 'asc' } }, { code: 'asc' }],
    });
    return rows.map((r) => ({ ...r, active: r.active && r.warehouse.active }));
  }

  // ───────────── 手工单据 ─────────────

  async create(actor: Actor, body: unknown) {
    const input = parse(stockDocumentSchema, body);
    const costing = input.kind === 'REVALUE';
    if (!can(actor.permissions, costing ? 'stock.cost' : 'stock.edit')) throw forbidden();
    const priced = input.lines.findIndex((l) => l.unitCost !== null);
    if (priced >= 0 && !canSeeCost(actor)) throw fieldError(`lines.${priced}.unitCost`, 'costPermission');

    return this.once(actor, input.id, async (tx) => {
      const ids = await lockStock(tx, input.lines.map((l) => l.productId));
      const products = await tx.product.findMany({ where: { id: { in: ids } }, select: productOption });
      const values = costing ? await tx.stockValue.findMany({ where: { productId: { in: ids } } }) : [];
      const moves: NewMove[] = [];
      for (const [i, l] of input.lines.entries()) {
        const path = `lines.${i}`;
        const p = products.find((x) => x.id === l.productId);
        if (!p) throw fieldError(`${path}.productId`, 'reference');
        const base = { path, productId: p.id, locationId: l.locationId, batchNo: l.batchNo, remark: l.remark };
        if (costing) {
          const v = values.find((x) => x.productId === p.id)!;
          if (v.quantity.isZero()) throw fieldError(`${path}.productId`, 'stockNone');
          const amount = new D(l.unitCost!).times(v.quantity).toDecimalPlaces(4).minus(v.amount);
          moves.push({ ...base, locationId: null, batchNo: '', quantity: '0', amount });
        } else if (input.kind === 'COUNT') {
          moves.push(...(await this.countedMove(tx, path, l, base)));
        } else {
          if (input.kind === 'IN' && !p.active) throw fieldError(`${path}.productId`, 'referenceInactive');
          const sign = input.kind === 'IN' ? 1 : -1;
          const extra = { ...base, unitCost: l.unitCost, ...(input.kind === 'TRANSFER' && { transferTo: l.toLocationId! }) };
          moves.push(...splitSerials(extra, l.serials, l.quantity, sign));
        }
      }
      const { code } = await postStock(tx, actor, { id: input.id, kind: input.kind, date: input.date, remark: input.remark }, moves, {
        counting: input.kind === 'COUNT',
        outside: input.kind === 'COUNT',
      });
      await this.audit(tx, actor, input.id, code, 'CREATE', costing, input.remark);
    });
  }

  /** 盘点:只记差异。打开页面之后有人进出过的,要重新数 */
  private async countedMove(
    tx: Tx,
    path: string,
    l: { productId: string; locationId: string | null; batchNo: string; serials: string[]; quantity: string | null; expected: string | null },
    base: { path: string; productId: string; locationId: string | null; batchNo: string; remark: string },
  ): Promise<NewMove[]> {
    if (l.serials.length > 1) throw fieldError(`${path}.serials`, 'serialCount');
    const serialNo = l.serials[0] ?? '';
    const now = await tx.stockBalance.findUnique({
      where: {
        productId_locationId_batchNo_serialNo: { productId: l.productId, locationId: l.locationId!, batchNo: l.batchNo, serialNo },
      },
    });
    const current = new D(now?.quantity ?? 0);
    if (!current.equals(l.expected!)) throw fieldError(`${path}.quantity`, 'stockChanged');
    const difference = new D(l.quantity!).minus(current);
    return difference.isZero() ? [] : [{ ...base, serialNo, quantity: difference }];
  }

  async reverse(actor: Actor, id: string, body: unknown) {
    const input = parse(reverseSchema, body);
    const existing = await this.document(actor, id);
    const costing = existing.kind === 'REVALUE';
    if (!can(actor.permissions, costing ? 'stock.cost' : 'stock.edit')) throw forbidden();
    if (!(MANUAL_STOCK_KINDS as readonly string[]).includes(existing.kind)) throw new AppError(422, 'stockReverseAtSource');
    return this.once(actor, input.id, async (tx) => {
      const { code } = await reverseStock(tx, actor, id, input);
      await this.audit(tx, actor, id, existing.code, 'REVERSE', costing, input.reason);
      await this.audit(tx, actor, input.id, code, 'CREATE', costing, input.reason);
    });
  }

  private async once(actor: Actor, id: string, run: (tx: Tx) => Promise<void>) {
    await postOnce(this.db, actor, id, run);
    return this.document(actor, id);
  }

  // ───────────── 检验和预留 ─────────────

  async inspect(actor: Actor, body: unknown) {
    const { productId, batchNo, version, status, note } = parse(inspectSchema, body);
    if (!can(actor.permissions, 'stock.edit') && !can(actor.permissions, 'purchase.edit')) throw forbidden();
    return this.db.$transaction(async (tx) => {
      const row = await judgeBatch(tx, actor, { productId, batchNo }, status, note, version);
      if (!row) throw notFound();
      return { ...row, date: dayOf(row.date) };
    });
  }

  /** 给订单的一行留货。改成 0 就是释放 */
  async reserve(actor: Actor, body: unknown) {
    const { salesLineId, quantity } = parse(reserveSchema, body);
    const isStock = can(actor.permissions, 'stock.edit');
    if (!isStock && !can(actor.permissions, 'order.edit')) throw forbidden();
    return this.db.$transaction(async (tx) => {
      const line = await tx.salesLine.findFirst({
        where: { id: salesLineId, document: { kind: 'ORDER', ...(!isStock && { customer: ownerScope(actor, 'customer') }) } },
        include: { document: { select: { id: true, code: true, status: true } }, unit: { select: { decimals: true } } },
      });
      if (!line) throw notFound();
      await lockStock(tx, [line.productId]);
      if (line.document.status !== 'EFFECTIVE') throw new AppError(422, 'orderClosed');
      const wanted = new D(quantity);
      if (wanted.decimalPlaces() > line.unit.decimals) throw fieldError('quantity', 'scale');
      const [demand] = await orderDemand(tx, line.document.id, [salesLineId]);
      const before = new D(demand!.reserved);
      if (wanted.equals(before)) return { quantity };
      if (wanted.greaterThan(before)) {
        if (wanted.greaterThan(demand!.maxShip)) throw fieldError('quantity', 'overOrdered');
        const t = (await stockTotals(tx, [line.productId])).get(line.productId);
        const free = t ? new D(t.usable).minus(t.reserved) : new D(0);
        if (wanted.minus(before).greaterThan(free)) throw fieldError('quantity', 'stockShort');
      }
      await tx.stockReservation.upsert({
        where: { salesLineId },
        create: { salesLineId, productId: line.productId, quantity },
        update: { quantity },
      });
      await writeAudit(tx, actor, {
        entity: 'stock-reservations',
        entityId: line.document.id,
        label: `${line.document.code} ${line.productCode}`,
        action: 'UPDATE',
        changes: { reservedQuantity: [before.toFixed(), quantity] },
      });
      return { quantity };
    });
  }

  /** 一张订单每一行:订了多少、出了多少、留了多少、还有多少可用 */
  async order(actor: Actor, orderId: string) {
    if (!idField().safeParse(orderId).success) throw notFound();
    const isStock = can(actor.permissions, 'stock.edit');
    if (!isStock && !can(actor.permissions, 'order.view')) throw forbidden();
    const order = await this.db.salesDocument.findFirst({
      where: { id: orderId, kind: 'ORDER', ...(!isStock && { customer: ownerScope(actor, 'customer') }) },
      select: { id: true, code: true, status: true },
    });
    if (!order) throw notFound();
    const demand = await orderDemand(this.db, orderId);
    const totals = await stockTotals(this.db, [...new Set(demand.map((l) => l.productId))]);
    const making = await this.db.productionOrder.findMany({
      where: { salesLineId: { in: demand.map((l) => l.salesLineId) }, status: { in: ['EFFECTIVE', 'DONE'] } },
      orderBy: { code: 'asc' },
    });
    const finished = await finishedByOrder(this.db, making.map((m) => m.id));
    const incoming = await incomingForLines(this.db, demand.map((l) => l.salesLineId));
    return {
      ...order,
      /** 为这张订单开的生产单 */
      production: making.map((m) => ({
        id: m.id,
        code: m.code,
        status: m.status,
        productCode: m.productCode,
        nameZh: m.nameZh,
        nameEn: m.nameEn,
        unitCode: m.unitCode,
        quantity: m.quantity.toFixed(),
        finished: (finished.get(m.id) ?? new D(0)).toFixed(),
        dueDate: dayOf(m.dueDate),
      })),
      lines: demand.map((l) => {
        const t = this.totalsOf(totals.get(l.productId));
        const coming = incoming.get(l.salesLineId);
        return { ...l, usable: t.usable, available: t.available, incoming: coming?.quantity ?? '0', incomingDate: coming?.date ?? null };
      }),
    };
  }

  // ───────────── 内部 ─────────────

  /** 在途:已经下单还没到的 */
  private incoming(productIds: string[]) {
    return incomingByProduct(this.db, productIds);
  }

  private totalsOf(t?: { usable: D; hold: D; outside: D; reserved: D }) {
    const [usable, hold, outside, reserved] = [t?.usable, t?.hold, t?.outside, t?.reserved].map((v) => new D(v ?? 0));
    return {
      usable: usable!.toFixed(),
      hold: hold!.toFixed(),
      outside: outside!.toFixed(),
      reserved: reserved!.toFixed(),
      available: usable!.minus(reserved!).toFixed(),
      onHand: usable!.plus(hold!).toFixed(),
    };
  }

  private valueOf(v: { quantity: D; amount: D } | null) {
    return {
      value: v?.amount.toFixed(2) ?? '0',
      averageCost: v && !v.quantity.isZero() ? new D(v.amount).div(v.quantity).toFixed(4) : null,
    };
  }

  private async moveLines(where: Prisma.Sql, take: number, skip: number, oldest = false): Promise<MoveLine[]> {
    const rows = await this.db.$queryRaw<(Omit<MoveLine, 'quantity' | 'amount'> & { quantity: D; amount: D; id: bigint })[]>`
      SELECT "documentId", position, "productId", "productCode", "nameZh", "nameEn", spec, "unitCode",
        "locationId", "warehouseCode", "locationCode", "batchNo", remark,
        array_remove(array_agg("serialNo" ORDER BY "serialNo"), '') AS serials,
        sum(quantity) AS quantity, sum(amount) AS amount, max(id) AS id
      FROM "StockMove" m WHERE ${where}
      GROUP BY 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, sign(quantity)
      ORDER BY id ${oldest ? Prisma.sql`ASC` : Prisma.sql`DESC`} LIMIT ${take} OFFSET ${skip}`;
    return rows.map(({ id: _, ...r }) => ({
      ...r,
      serials: shortSerials(r.serials),
      quantity: new D(r.quantity).toFixed(),
      amount: new D(r.amount).toFixed(2),
    }));
  }

  private visibleLine(actor: Actor, { amount, ...l }: MoveLine) {
    return { ...l, ...(canSeeCost(actor) && { amount }) };
  }

  private header(
    actor: Actor,
    d: Prisma.StockDocumentGetPayload<object> & { reversedBy: { code: string } | null },
  ) {
    return {
      id: d.id,
      code: d.code,
      kind: d.kind as StockKind,
      date: dayOf(d.date)!,
      partnerName: canSeePartner(actor, d.kind) ? d.partnerName : '',
      sourceId: d.sourceId,
      sourceCode: d.sourceCode,
      remark: d.remark,
      reversalOfId: d.reversalOfId,
      reversed: d.reversedBy !== null,
      createdByName: d.createdByName,
      createdAt: d.createdAt,
    };
  }

  private audit(tx: Tx, actor: Actor, id: string, code: string, action: string, costing: boolean, note: string) {
    return auditStock(tx, actor, id, code, action, note, costing);
  }
}

/** 库存单据的操作记录。调整成本的记在 stock-values 里,只有能看成本的人看得到 */
export async function auditStock(tx: Tx, actor: Pick<Actor, 'id' | 'name'>, id: string, code: string, action: string, note: string, costing = false) {
  await writeAudit(tx, actor, {
    entity: costing ? 'stock-values' : 'stock-documents',
    entityId: id,
    label: code,
    action,
    changes: { ...(note && { note: [null, note] }), ...(action === 'CREATE' && { items: [null, await describeMoves(tx, id)] }) },
  });
}

/** 管序列号的一件一笔,其他的一行一笔。sign 是 1 入库、-1 出库 */
export function splitSerials(
  base: Omit<NewMove, 'quantity' | 'serialNo'>,
  serials: string[],
  quantity: string | null,
  sign: 1 | -1,
): NewMove[] {
  if (serials.length === 0) return [{ ...base, quantity: new D(quantity ?? 0).times(sign) }];
  if (quantity !== null && !new D(quantity).equals(serials.length)) throw fieldError(`${base.path}.serials`, 'serialCount');
  return serials.map((serialNo) => ({ ...base, serialNo, quantity: new D(sign) }));
}

/** 操作记录里的进出内容,只有数量,没有成本 */
export async function describeMoves(tx: Tx, documentId: string) {
  const rows = await tx.stockMove.findMany({ where: { documentId, quantity: { not: 0 } }, orderBy: { id: 'asc' } });
  const lines = new Map<string, { text: string; quantity: D; unit: string; serials: string[] }>();
  for (const m of rows) {
    const text = [`${m.productCode} ${m.nameZh}`, m.batchNo, `${m.warehouseCode}/${m.locationCode}`].filter(Boolean).join(' ');
    const line = lines.get(`${text}|${m.quantity.isNegative()}`) ?? { text, quantity: new D(0), unit: m.unitCode, serials: [] };
    line.quantity = line.quantity.plus(m.quantity);
    if (m.serialNo) line.serials.push(m.serialNo);
    lines.set(`${text}|${m.quantity.isNegative()}`, line);
  }
  return [...lines.values()].map(
    (l) => `${l.text} ${l.quantity.isPositive() ? '+' : ''}${l.quantity.toFixed()} ${l.unit}${l.serials.length ? ` (${shortSerials(l.serials).join(', ')})` : ''}`,
  );
}

@Controller('stock')
export class StockController {
  constructor(private readonly stock: StockService) {}

  @Need('stock.view')
  @Get('products')
  products(@CurrentActor() actor: Actor, @Query() query: unknown) {
    return this.stock.products(actor, query);
  }

  @Need('stock.view')
  @Get('products/:id')
  product(@CurrentActor() actor: Actor, @Param('id') id: string) {
    return this.stock.product(actor, id);
  }

  @Need('stock.view')
  @Get('balances')
  balances(@Query() query: unknown) {
    return this.stock.balances(query);
  }

  @Need('stock.view')
  @Get('moves')
  moves(@CurrentActor() actor: Actor, @Query() query: unknown) {
    return this.stock.moves(actor, query);
  }

  @Need('stock.view')
  @Get('documents')
  documents(@CurrentActor() actor: Actor, @Query() query: unknown) {
    return this.stock.documents(actor, query);
  }

  @Need('stock.view')
  @Get('documents/:id')
  document(@CurrentActor() actor: Actor, @Param('id') id: string) {
    return this.stock.document(actor, id);
  }

  @Need('stock.view')
  @Get('documents/:id/history')
  history(@CurrentActor() actor: Actor, @Param('id') id: string) {
    return this.stock.history(actor, 'stock-documents', id);
  }

  @Need('stock.view') // 出入库要 stock.edit,调整成本要 stock.cost,在服务里检查
  @Post('documents')
  create(@CurrentActor() actor: Actor, @Body() body: unknown) {
    return this.stock.create(actor, body);
  }

  @Need('stock.view') // 同上
  @Post('documents/:id/reverse')
  reverse(@CurrentActor() actor: Actor, @Param('id') id: string, @Body() body: unknown) {
    return this.stock.reverse(actor, id, body);
  }

  @Need('stock.view') // 仓库或采购都能录检验结果,在服务里检查
  @Post('batches/inspect')
  @HttpCode(200)
  inspect(@CurrentActor() actor: Actor, @Body() body: unknown) {
    return this.stock.inspect(actor, body);
  }

  @SignedIn() // 订单的业务员或仓库,在服务里检查权限和客户范围
  @Post('reservations')
  @HttpCode(200)
  reserve(@CurrentActor() actor: Actor, @Body() body: unknown) {
    return this.stock.reserve(actor, body);
  }

  @SignedIn() // 同上
  @Get('orders/:id')
  order(@CurrentActor() actor: Actor, @Param('id') id: string) {
    return this.stock.order(actor, id);
  }

  @Need('stock.view')
  @Get('options/products')
  productOptions(@Query() query: unknown) {
    return this.stock.productOptions(query);
  }

  @Need('stock.view')
  @Get('options/locations')
  locationOptions() {
    return this.stock.locationOptions();
  }
}
