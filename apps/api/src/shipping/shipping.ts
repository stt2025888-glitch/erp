import { Body, Controller, Get, HttpCode, Injectable, Param, Patch, Post, Query } from '@nestjs/common';
import {
  day,
  fitsAmount,
  hasScale,
  id as idField,
  logisticsSchema,
  multiply,
  optionalText,
  salesTotals,
  SHIPMENT_ACTIONS,
  SHIPMENT_STATUSES,
  shipmentSchema,
  type Logistics,
  type ShipmentInput,
} from '@erp/shared';
import { z } from 'zod';
import { diff, toAuditEntry, writeAudit, type Actor, type Changes } from '../audit.js';
import { CurrentActor, Need } from '../auth/auth.guard.js';
import { ownerScope } from '../auth/scope.js';
import { Db, type Tx } from '../db.js';
import { D, dayOf, toDate } from '../decimal.js';
import { AppError, conflict, fieldError, isUniqueViolation, notFound, parse } from '../errors.js';
import { Prisma } from '../generated/prisma/client.js';
import { nextCode } from '../numbering.js';
import { orderDemand } from '../sales/follow.js';
import { rejectDeclared, startDocList } from '../customs/links.js';

// 发货单和船务资料。规则见 docs/shipping.md,仓库出库在 delivery.ts

const versionInput = z.object({ version: z.number().int().min(1) });
const newIdInput = z.object({ id: idField() });
const statusInput = versionInput.extend({ action: z.enum(SHIPMENT_ACTIONS), note: optionalText(500) });
const listQuery = z.object({
  page: z.coerce.number().int().min(1).max(1_000_000).default(1),
  pageSize: z.coerce.number().int().min(1).max(100).default(20),
  q: z.string().trim().max(100).default(''),
  /** OPEN 是还没出货的(草稿和已通知仓库);DOCS 是已出货、单据还没交给客户的 */
  status: z.enum([...SHIPMENT_STATUSES, 'OPEN', 'DOCS', 'all']).optional(),
  customerId: idField().optional(),
  orderId: idField().optional(),
  /** 出货日期 */
  from: day().optional(),
  to: day().optional(),
});
const customerQuery = z.object({ q: z.string().trim().max(100).default(''), id: idField().optional() });
const lineQuery = z.object({
  customerId: idField(),
  currencyCode: z.string().max(10),
  /** 正在编辑的发货单,它自己占用的数量不算 */
  except: idField().optional(),
});

const full = { lines: { orderBy: { position: 'asc' } } } as const satisfies Prisma.ShipmentInclude;
export type FullShipment = Prisma.ShipmentGetPayload<{ include: typeof full }>;

interface Content extends Omit<ShipmentInput, 'lines'> {
  customerCode: string;
  customerName: string;
  customerCountry: string;
  currencyDecimals: number;
  baseCurrencyCode: string;
  loadingPort: string;
  destinationPort: string;
  paymentTerm: Prisma.JsonObject | null;
  bank: Record<string, string> | null;
  seller: Record<string, string>;
  goodsAmount: string;
  total: string;
  baseTotal: string;
  lines: ContentLine[];
}
type ContentLine = ShipmentInput['lines'][number] & {
  orderId: string;
  orderCode: string;
  customerRef: string;
  rate: string;
  productId: string;
  productCode: string;
  nameZh: string;
  nameEn: string;
  spec: string;
  specEn: string;
  hsCode: string;
  unitCode: string;
  unitPrice: string;
  amount: string;
};

const contentOf = (d: FullShipment): Content => ({
  date: dayOf(d.date)!,
  customerId: d.customerId,
  customerCode: d.customerCode,
  customerName: d.customerName,
  customerCountry: d.customerCountry,
  currencyCode: d.currencyCode,
  currencyDecimals: d.currencyDecimals,
  baseCurrencyCode: d.baseCurrencyCode,
  shipTo: d.shipTo,
  notifyParty: d.notifyParty,
  tradeTerm: d.tradeTerm as Content['tradeTerm'],
  loadingPortId: d.loadingPortId,
  loadingPort: d.loadingPort,
  destinationPortId: d.destinationPortId,
  destinationPort: d.destinationPort,
  paymentTerm: d.paymentTerm as Prisma.JsonObject | null,
  bankAccountId: d.bankAccountId,
  bank: d.bank as Content['bank'],
  seller: d.seller as Content['seller'],
  marks: d.marks,
  charges: d.charges as Content['charges'],
  goodsAmount: d.goodsAmount.toFixed(),
  discount: d.discount.toFixed(),
  total: d.total.toFixed(),
  baseTotal: d.baseTotal.toFixed(),
  remark: d.remark,
  internalNote: d.internalNote,
  lines: d.lines.map(({ shipmentId: _, position: __, ...l }) => ({
    ...l,
    rate: l.rate.toFixed(),
    quantity: l.quantity.toFixed(),
    unitPrice: l.unitPrice.toFixed(),
    amount: l.amount.toFixed(),
    netWeight: l.netWeight?.toFixed() ?? null,
    grossWeight: l.grossWeight?.toFixed() ?? null,
    volume: l.volume?.toFixed() ?? null,
  })),
});
const toRow = ({ lines: _, ...c }: Content) => ({
  ...c,
  date: toDate(c.date),
  paymentTerm: c.paymentTerm ?? Prisma.DbNull,
  bank: c.bank ?? Prisma.DbNull,
});
export const logisticsOf = (d: FullShipment): Logistics => ({
  forwarder: d.forwarder,
  bookingNo: d.bookingNo,
  vessel: d.vessel,
  containerNo: d.containerNo,
  sealNo: d.sealNo,
  blNo: d.blNo,
  customsNo: d.customsNo,
  etd: dayOf(d.etd),
  eta: dayOf(d.eta),
  docsReleasedOn: dayOf(d.docsReleasedOn),
});
/** 操作记录里写名称和金额,不写内部 id */
const describe = (c: Content) => ({
  customerId: `${c.customerCode} ${c.customerName}`,
  date: c.date,
  currencyCode: c.currencyCode,
  shipTo: c.shipTo,
  notifyParty: c.notifyParty,
  tradeTerm: c.tradeTerm,
  loadingPortId: c.loadingPort,
  destinationPortId: c.destinationPort,
  bankAccountId: c.bank ? `${c.bank.code} ${c.bank.bankName}` : '',
  marks: c.marks,
  items: c.lines.map((l) =>
    [`${l.orderCode} ${l.productCode} ${l.nameZh} × ${l.quantity} ${l.unitCode}`, l.cartons !== null && `${l.cartons} CTNS`, l.remark && `(${l.remark})`]
      .filter(Boolean)
      .join(' '),
  ),
  charges: c.charges.map((x) => `${x.name}: ${x.amount}`),
  discount: c.discount,
  total: `${c.total} ${c.currencyCode}`,
  remark: c.remark,
  internalNote: c.internalNote,
});

const serialize = (d: FullShipment) => ({
  id: d.id,
  code: d.code,
  status: d.status,
  version: d.version,
  statusNote: d.statusNote,
  shippedOn: dayOf(d.shippedOn),
  createdByName: d.createdByName,
  createdAt: d.createdAt,
  ...contentOf(d),
  ...logisticsOf(d),
});
export const shipmentLabel = (d: { code: string; customerName: string }) => `${d.code} ${d.customerName}`;

/** 跟订单的变更、作废用同一把锁(sales.ts 的 lockCustomer),一个客户的单据一张一张处理 */
export const lockCustomer = (tx: Tx, customerId: string) =>
  tx.$queryRaw`SELECT id FROM "Customer" WHERE id = ${customerId}::uuid FOR NO KEY UPDATE`;

/** 已经通知仓库、还没出的数量,按订单明细 */
export async function readyByLine(client: Db | Tx, lineIds: string[], except?: string) {
  const rows = await client.shipmentLine.groupBy({
    by: ['salesLineId'],
    where: { salesLineId: { in: lineIds }, shipment: { status: 'READY', ...(except && { id: { not: except } }) } },
    _sum: { quantity: true },
  });
  return new Map(rows.map((r) => [r.salesLineId, new D(r._sum.quantity ?? 0)]));
}

/** 每行还能不能出这么多。连同别的已经通知仓库的一起,不超过订单数量加溢短装 */
export async function checkShippable(tx: Tx, shipmentId: string, lines: { salesLineId: string; orderId: string; quantity: D | string }[]) {
  const ready = await readyByLine(tx, lines.map((l) => l.salesLineId), shipmentId);
  const orders = new Map<string, Awaited<ReturnType<typeof orderDemand>>>();
  for (const [i, l] of lines.entries()) {
    if (!orders.has(l.orderId)) orders.set(l.orderId, await orderDemand(tx, l.orderId));
    const demand = orders.get(l.orderId)!.find((d) => d.salesLineId === l.salesLineId)!;
    if (new D(l.quantity).plus(ready.get(l.salesLineId) ?? 0).greaterThan(demand.maxShip)) {
      throw fieldError(`lines.${i}.quantity`, 'overShipped');
    }
  }
}

@Injectable()
export class ShippingService {
  constructor(private readonly db: Db) {}

  /** take 给导出用:不分页,从头取这么多条 */
  async list(actor: Actor, query: unknown, take?: number) {
    const { page, pageSize, q, status, customerId, orderId, from, to } = parse(listQuery, query);
    const contains = { contains: q, mode: 'insensitive' as const };
    const where: Prisma.ShipmentWhereInput = {
      customerId,
      ...(orderId && { lines: { some: { orderId } } }),
      ...((from || to) && { shippedOn: { ...(from && { gte: toDate(from) }), ...(to && { lte: toDate(to) }) } }),
      AND: [
        { customer: ownerScope(actor, 'customer') },
        status === undefined
          ? { status: { not: 'VOID' } }
          : status === 'OPEN'
            ? { status: { in: ['DRAFT', 'READY'] } }
            : status === 'DOCS'
              ? { status: 'SHIPPED', docsReleasedOn: null }
              : status === 'all'
                ? {}
                : { status },
        q
          ? {
              OR: [
                { code: contains },
                { customerName: contains },
                { customerCode: contains },
                { containerNo: contains },
                { blNo: contains },
                { bookingNo: contains },
                { vessel: contains },
                { lines: { some: { OR: [{ orderCode: contains }, { productCode: contains }, { nameZh: contains }, { nameEn: contains }] } } },
              ],
            }
          : {},
      ],
    };
    const [rows, total] = await Promise.all([
      this.db.shipment.findMany({
        where,
        include: { lines: { select: { orderCode: true, cartons: true } } },
        orderBy: [{ date: 'desc' }, { code: 'desc' }],
        skip: take ? 0 : (page - 1) * pageSize,
        take: take ?? pageSize,
      }),
      this.db.shipment.count({ where }),
    ]);
    return {
      items: rows.map((r) => ({
        id: r.id,
        code: r.code,
        status: r.status,
        date: dayOf(r.date),
        shippedOn: dayOf(r.shippedOn),
        customerCode: r.customerCode,
        customerName: r.customerName,
        currencyCode: r.currencyCode,
        total: r.total.toFixed(),
        orders: [...new Set(r.lines.map((l) => l.orderCode))],
        cartons: r.lines.reduce((s, l) => s + (l.cartons ?? 0), 0),
        destinationPort: r.destinationPort,
        vessel: r.vessel,
        etd: dayOf(r.etd),
        eta: dayOf(r.eta),
        docsReleasedOn: dayOf(r.docsReleasedOn),
      })),
      total,
    };
  }

  async get(actor: Actor, id: string) {
    return serialize(await this.find(this.db, actor, id));
  }

  async history(actor: Actor, id: string) {
    await this.find(this.db, actor, id);
    const rows = await this.db.auditLog.findMany({ where: { entity: 'shipments', entityId: id }, orderBy: { id: 'desc' }, take: 200 });
    return rows.map(toAuditEntry);
  }

  // ───────────── 填单时的选项 ─────────────

  /** 有生效订单的客户 */
  async customers(actor: Actor, query: unknown) {
    const { q, id } = parse(customerQuery, query);
    const contains = { contains: q, mode: 'insensitive' as const };
    const rows = await this.db.customer.findMany({
      where: {
        AND: [
          ownerScope(actor, 'customer'),
          id
            ? { id }
            : {
                sales: { some: { kind: 'ORDER', status: 'EFFECTIVE' } },
                OR: [{ code: contains }, { name: contains }, { shortName: contains }],
              },
        ],
      },
      select: {
        id: true,
        code: true,
        name: true,
        active: true,
        addresses: true,
        sales: { where: { kind: 'ORDER', status: 'EFFECTIVE' }, select: { currencyCode: true }, distinct: ['currencyCode'] },
      },
      orderBy: { code: 'asc' },
      take: 30,
    });
    return rows.map(({ sales, ...r }) => ({ ...r, currencies: sales.map((d) => d.currencyCode) }));
  }

  /** 这个客户还没出完的订单明细,带上填单要用的订单条款和装箱资料 */
  async openLines(actor: Actor, query: unknown) {
    const { customerId, currencyCode, except } = parse(lineQuery, query);
    const orders = await this.db.salesDocument.findMany({
      where: { kind: 'ORDER', status: 'EFFECTIVE', customerId, currencyCode, customer: ownerScope(actor, 'customer') },
      include: {
        lines: {
          include: { product: { select: { qtyPerCarton: true, cartonNetWeight: true, cartonGrossWeight: true, cartonVolume: true } } },
          orderBy: { position: 'asc' },
        },
      },
      orderBy: [{ deliveryDate: 'asc' }, { code: 'asc' }],
      take: 100,
    });
    const ids = orders.flatMap((o) => o.lines.map((l) => l.id));
    const ready = await readyByLine(this.db, ids, except);
    const billed = await this.db.shipmentLine.findMany({
      where: { orderId: { in: orders.map((o) => o.id) }, shipment: { status: { not: 'VOID' }, ...(except && { id: { not: except } }) } },
      select: { orderId: true },
      distinct: ['orderId'],
    });
    const result = [];
    for (const o of orders) {
      const demand = await orderDemand(this.db, o.id);
      const lines = o.lines.flatMap((l) => {
        const d = demand.find((x) => x.salesLineId === l.id)!;
        const planned = ready.get(l.id) ?? new D(0);
        const most = new D(d.maxShip).minus(planned);
        if (most.lessThanOrEqualTo(0) || d.remaining === '0') return [];
        const { product: p } = l;
        return [
          {
            id: l.id,
            productCode: l.productCode,
            nameZh: l.nameZh,
            nameEn: l.nameEn,
            spec: l.spec,
            unitCode: l.unitCode,
            unitPrice: l.unitPrice.toFixed(),
            ordered: d.ordered,
            shipped: d.shipped,
            reserved: d.reserved,
            deliveryDate: dayOf(l.deliveryDate ?? o.deliveryDate),
            /** 还要出的,减掉已经通知仓库的 */
            left: D.max(new D(d.remaining).minus(planned), 0).toFixed(),
            most: most.toFixed(),
            packing: {
              qtyPerCarton: p.qtyPerCarton?.toFixed() ?? null,
              cartonNetWeight: p.cartonNetWeight?.toFixed() ?? null,
              cartonGrossWeight: p.cartonGrossWeight?.toFixed() ?? null,
              cartonVolume: p.cartonVolume?.toFixed() ?? null,
            },
          },
        ];
      });
      if (!lines.length) continue;
      result.push({
        id: o.id,
        code: o.code,
        customerRef: o.customerRef,
        deliveryDate: dayOf(o.deliveryDate),
        shipTo: o.shipTo,
        tradeTerm: o.tradeTerm,
        loadingPortId: o.loadingPortId,
        destinationPortId: o.destinationPortId,
        bankAccountId: o.bankAccountId,
        currencyDecimals: o.currencyDecimals,
        // 已经开过发货单的订单,费用和折扣不再自动带出,免得收两次
        charges: billed.some((b) => b.orderId === o.id) ? [] : o.charges,
        discount: billed.some((b) => b.orderId === o.id) ? '0' : o.discount.toFixed(),
        lines,
      });
    }
    return result;
  }

  banks() {
    return this.db.companyBankAccount.findMany({
      select: { id: true, code: true, bankName: true, currencyCode: true, active: true },
      orderBy: { code: 'asc' },
    });
  }

  // ───────────── 草稿 ─────────────

  async create(actor: Actor, body: unknown) {
    const { id } = parse(newIdInput, body);
    const input = parse(shipmentSchema, body);
    const existing = async () => {
      const row = await this.db.shipment.findUnique({ where: { id }, include: full });
      if (row && row.createdById !== actor.id) throw conflict();
      return row && serialize(row);
    };
    const created = await existing();
    if (created) return created;
    try {
      return await this.db.$transaction(async (tx) => {
        const content = await this.resolve(tx, actor, id, input, null);
        await tx.shipment.create({
          data: { ...toRow(content), id, code: await nextCode(tx, 'SH', content.date), createdById: actor.id, createdByName: actor.name },
        });
        await this.writeLines(tx, id, content.lines);
        const row = await this.find(tx, actor, id);
        await this.audit(tx, actor, row, 'CREATE', diff(null, describe(content)));
        return serialize(row);
      });
    } catch (e) {
      const row = isUniqueViolation(e) ? await existing() : null;
      if (row) return row;
      throw e;
    }
  }

  async update(actor: Actor, id: string, body: unknown) {
    const { version } = parse(versionInput, body);
    return this.db.$transaction(async (tx) => {
      const doc = await this.lock(tx, actor, id);
      if (version !== doc.version) throw conflict();
      if (doc.status !== 'DRAFT') throw new AppError(422, 'salesStatus');
      const before = contentOf(doc);
      const input = parse(shipmentSchema, { ...before, ...(body as object) });
      if (input.customerId !== doc.customerId) throw fieldError('customerId', 'immutable');
      const content = await this.resolve(tx, actor, id, input, before);
      if (Object.keys(diff({ ...before }, { ...content })).length === 0) return serialize(doc);
      await this.rewrite(tx, doc, content);
      const row = await this.find(tx, actor, id);
      const changes = diff(describe(before), describe(content));
      if (Object.keys(changes).length) await this.audit(tx, actor, row, 'UPDATE', changes);
      return serialize(row);
    });
  }

  // ───────────── 状态和船务 ─────────────

  async setStatus(actor: Actor, id: string, body: unknown) {
    const { version, action, note } = parse(statusInput, body);
    return this.db.$transaction(async (tx) => {
      const doc = await this.lock(tx, actor, id);
      if (version !== doc.version) throw conflict();
      const [from, to] = { READY: ['DRAFT', 'READY'], WITHDRAW: ['READY', 'DRAFT'], VOID: ['DRAFT', 'VOID'] }[action] as [string, string];
      if (doc.status !== from) throw new AppError(422, 'salesStatus');
      let changes: Changes = {};
      if (action === 'READY') {
        // 重新抄一次订单的价格和资料:草稿可能放了好几天
        const before = contentOf(doc);
        const content = await this.resolve(tx, actor, id, parse(shipmentSchema, before), before);
        changes = diff(describe(before), describe(content));
        await this.rewrite(tx, doc, content);
        await tx.shipment.update({ where: { id }, data: { status: to, statusNote: '' } });
        await startDocList(tx, actor, await tx.shipment.findUniqueOrThrow({ where: { id } }));
      } else if (action === 'WITHDRAW') {
        await rejectDeclared(tx, id);
        await this.bump(tx, doc, { status: to, statusNote: note });
      } else await this.bump(tx, doc, { status: to, statusNote: note });
      const row = await this.find(tx, actor, id);
      await this.audit(tx, actor, row, action === 'READY' ? 'NOTIFY' : action, { ...changes, ...(note && { note: [null, note] }) });
      return serialize(row);
    });
  }

  /** 船务资料出货后也能补 */
  async logistics(actor: Actor, id: string, body: unknown) {
    const { version } = parse(versionInput, body);
    return this.db.$transaction(async (tx) => {
      const doc = await this.lock(tx, actor, id);
      if (version !== doc.version) throw conflict();
      if (doc.status === 'VOID') throw new AppError(422, 'salesStatus');
      const before = logisticsOf(doc);
      const input = parse(logisticsSchema, { ...before, ...(body as object) });
      if (input.etd && input.eta && input.eta < input.etd) throw fieldError('eta', 'beforeEtd');
      if (input.docsReleasedOn && doc.status !== 'SHIPPED') throw fieldError('docsReleasedOn', 'notShipped');
      const changes = diff({ ...before }, { ...input });
      if (Object.keys(changes).length === 0) return serialize(doc);
      const date = (v: string | null) => (v ? toDate(v) : null);
      await this.bump(tx, doc, { ...input, etd: date(input.etd), eta: date(input.eta), docsReleasedOn: date(input.docsReleasedOn) });
      const row = await this.find(tx, actor, id);
      await this.audit(tx, actor, row, 'UPDATE', changes);
      return serialize(row);
    });
  }

  // ───────────── 内部 ─────────────

  private async find(client: Db | Tx, actor: Actor, id: string): Promise<FullShipment> {
    if (!idField().safeParse(id).success) throw notFound();
    const row = await client.shipment.findFirst({ where: { id, customer: ownerScope(actor, 'customer') }, include: full });
    if (!row) throw notFound();
    return row;
  }
  private async lock(tx: Tx, actor: Actor, id: string) {
    const { customerId } = await this.find(tx, actor, id);
    await lockCustomer(tx, customerId);
    await tx.$queryRaw`SELECT id FROM "Shipment" WHERE id = ${id}::uuid FOR UPDATE`;
    return this.find(tx, actor, id);
  }

  private async resolve(tx: Tx, actor: Actor, id: string, input: ShipmentInput, before: Content | null): Promise<Content> {
    await lockCustomer(tx, input.customerId);
    const check = <T extends { active: boolean }>(row: T | null, path: string, unchanged: boolean): T => {
      if (!row) throw fieldError(path, 'reference');
      if (!row.active && !unchanged) throw fieldError(path, 'referenceInactive');
      return row;
    };
    const company = await tx.company.findUniqueOrThrow({ where: { id: 1 }, include: { baseCurrency: true } });
    const customer = await tx.customer.findFirst({ where: { AND: [{ id: input.customerId }, ownerScope(actor, 'customer')] } });
    if (!customer) throw fieldError('customerId', 'reference');
    const port = async (field: 'loadingPort' | 'destinationPort') => {
      const portId = input[`${field}Id`];
      return portId ? check(await tx.port.findUnique({ where: { id: portId } }), `${field}Id`, before?.[`${field}Id`] === portId).nameEn : '';
    };
    let bank: Content['bank'] = null;
    if (input.bankAccountId) {
      const b = check(
        await tx.companyBankAccount.findUnique({ where: { id: input.bankAccountId } }),
        'bankAccountId',
        before?.bankAccountId === input.bankAccountId,
      );
      if (b.currencyCode !== input.currencyCode) throw fieldError('bankAccountId', 'bankCurrency');
      const { code, accountName, accountNo, bankName, bankAddress, swift } = b;
      bank = { code, accountName, accountNo, bankName, bankAddress, swift };
    }
    const salesLines = await tx.salesLine.findMany({
      where: { id: { in: input.lines.map((l) => l.salesLineId) }, document: { kind: 'ORDER', customerId: input.customerId, currencyCode: input.currencyCode } },
      include: { document: true, unit: { select: { decimals: true } } },
    });
    const sources = input.lines.map((l, i) => {
      const s = salesLines.find((x) => x.id === l.salesLineId);
      if (!s) throw fieldError(`lines.${i}.salesLineId`, 'reference');
      if (s.document.status !== 'EFFECTIVE') throw fieldError(`lines.${i}.quantity`, 'orderClosed');
      if (!hasScale(l.quantity, s.unit.decimals)) throw fieldError(`lines.${i}.quantity`, 'scale');
      if (l.netWeight !== null && l.grossWeight !== null && new D(l.grossWeight).lessThan(l.netWeight)) {
        throw fieldError(`lines.${i}.grossWeight`, 'grossBelowNet');
      }
      return s;
    });
    await checkShippable(tx, id, input.lines.map((l, i) => ({ ...l, orderId: sources[i]!.documentId })));

    const first = sources[0]!.document;
    const decimals = first.currencyDecimals;
    const totals = salesTotals(
      {
        lines: input.lines.map((l, i) => ({ quantity: l.quantity, unitPrice: sources[i]!.unitPrice.toFixed() })),
        charges: input.charges,
        discount: input.discount,
      },
      decimals,
    );
    if (!totals) throw fieldError('discount', 'discountTooLarge');
    const badScale = [...input.charges.map((c, i) => [`charges.${i}.amount`, c.amount]), ['discount', input.discount]].find(([, v]) => !hasScale(v!, decimals));
    if (badScale) throw fieldError(badScale[0]!, 'scale');
    // 各行按自己订单的汇率;费用和折扣按第一行订单的汇率
    const base = sources.reduce((s, x, i) => s.plus(multiply(totals.amounts[i]!, x.document.rate!.toFixed(), 6)), new D(0));
    const rest = new D(totals.charges).minus(input.discount).times(first.rate!);
    const baseTotal = D.max(base.plus(rest), 0).toDecimalPlaces(company.baseCurrency.decimals).toFixed();
    if (![totals.goods, totals.total, baseTotal].every(fitsAmount)) throw new AppError(422, 'salesTooLarge');
    return {
      ...input,
      customerCode: customer.code,
      customerName: customer.name,
      customerCountry: customer.country,
      currencyDecimals: decimals,
      baseCurrencyCode: first.baseCurrencyCode,
      loadingPort: await port('loadingPort'),
      destinationPort: await port('destinationPort'),
      paymentTerm: first.paymentTerm as Prisma.JsonObject | null,
      bank,
      seller: {
        nameZh: company.nameZh,
        nameEn: company.nameEn,
        addressZh: company.addressZh,
        addressEn: company.addressEn,
        phone: company.phone,
        email: company.email,
        logoId: company.logoId ?? '',
        sealId: company.sealId ?? '',
      },
      goodsAmount: totals.goods,
      total: totals.total,
      baseTotal,
      lines: input.lines.map((l, i): ContentLine => {
        const { document: o, ...s } = sources[i]!;
        return {
          ...l,
          orderId: o.id,
          orderCode: o.code,
          customerRef: o.customerRef,
          rate: o.rate!.toFixed(),
          productId: s.productId,
          productCode: s.productCode,
          nameZh: s.nameZh,
          nameEn: s.nameEn,
          spec: s.spec,
          specEn: s.specEn,
          hsCode: s.hsCode,
          unitCode: s.unitCode,
          unitPrice: s.unitPrice.toFixed(),
          amount: totals.amounts[i]!,
        };
      }),
    };
  }

  private async rewrite(tx: Tx, doc: FullShipment, content: Content) {
    await this.bump(tx, doc, toRow(content));
    // 草稿的明细没有别处引用,整份重写
    await tx.shipmentLine.deleteMany({ where: { shipmentId: doc.id } });
    await this.writeLines(tx, doc.id, content.lines);
  }
  private async writeLines(tx: Tx, shipmentId: string, lines: ContentLine[]) {
    await tx.shipmentLine.createMany({ data: lines.map((l, i) => ({ ...l, shipmentId, position: i + 1 })) });
  }
  private async bump(tx: Tx, doc: { id: string; version: number }, data: Prisma.ShipmentUncheckedUpdateManyInput) {
    const { count } = await tx.shipment.updateMany({ where: { id: doc.id, version: doc.version }, data: { ...data, version: { increment: 1 } } });
    if (count === 0) throw conflict();
  }
  private audit(tx: Tx, actor: Actor, doc: FullShipment, action: string, changes: Changes) {
    return writeAudit(tx, actor, { entity: 'shipments', entityId: doc.id, label: shipmentLabel(doc), action, changes });
  }
}

@Controller('shipments')
export class ShippingController {
  constructor(private readonly shipping: ShippingService) {}

  @Need('shipment.view')
  @Get()
  list(@CurrentActor() actor: Actor, @Query() query: unknown) {
    return this.shipping.list(actor, query);
  }

  @Need('shipment.edit')
  @Get('options/customers')
  customers(@CurrentActor() actor: Actor, @Query() query: unknown) {
    return this.shipping.customers(actor, query);
  }

  @Need('shipment.edit')
  @Get('options/lines')
  openLines(@CurrentActor() actor: Actor, @Query() query: unknown) {
    return this.shipping.openLines(actor, query);
  }

  @Need('shipment.edit')
  @Get('options/banks')
  banks() {
    return this.shipping.banks();
  }

  @Need('shipment.view')
  @Get(':id')
  get(@CurrentActor() actor: Actor, @Param('id') id: string) {
    return this.shipping.get(actor, id);
  }

  @Need('shipment.view')
  @Get(':id/history')
  history(@CurrentActor() actor: Actor, @Param('id') id: string) {
    return this.shipping.history(actor, id);
  }

  @Need('shipment.edit')
  @Post()
  create(@CurrentActor() actor: Actor, @Body() body: unknown) {
    return this.shipping.create(actor, body);
  }

  @Need('shipment.edit')
  @Patch(':id')
  update(@CurrentActor() actor: Actor, @Param('id') id: string, @Body() body: unknown) {
    return this.shipping.update(actor, id, body);
  }

  @Need('shipment.edit')
  @Post(':id/status')
  @HttpCode(200)
  setStatus(@CurrentActor() actor: Actor, @Param('id') id: string, @Body() body: unknown) {
    return this.shipping.setStatus(actor, id, body);
  }

  @Need('shipment.edit')
  @Patch(':id/logistics')
  logistics(@CurrentActor() actor: Actor, @Param('id') id: string, @Body() body: unknown) {
    return this.shipping.logistics(actor, id, body);
  }
}
