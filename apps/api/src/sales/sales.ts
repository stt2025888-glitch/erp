import { Body, Controller, Get, HttpCode, Injectable, Param, Patch, Post, Query } from '@nestjs/common';
import {
  belowMargin,
  can,
  compareDecimal,
  currencyCode as currencyField,
  day,
  fitsAmount,
  hasScale,
  id as idField,
  isZero,
  missingForSubmit,
  multiply,
  SALES_ACTIONS,
  SALES_KINDS,
  SALES_PERMISSION,
  SALES_STATUSES,
  salesSchema,
  salesTotals,
  optionalText,
  text,
  type ApprovalReason,
  type Permission,
  type SalesInput,
  type SalesKind,
} from '@erp/shared';
import { z } from 'zod';
import { diff, toAuditEntry, writeAudit, type Actor, type Changes } from '../audit.js';
import { CurrentActor, SignedIn } from '../auth/auth.guard.js';
import { ownerScope, ownerScopeSql } from '../auth/scope.js';
import { Db, type Tx } from '../db.js';
import { rateDrops } from '../rates.js';
import { AppError, conflict, fieldError, forbidden, isUniqueViolation, notFound, parse } from '../errors.js';
import { Prisma } from '../generated/prisma/client.js';
import { stockTotals } from '../stock/ledger.js';
import { lockBaseCurrency } from '../system/company.js';
import { agreedPrices } from './customer-prices.js';
import { receivableRows } from './receivable.js';
import { beforeOrderChange, checkNotShipped, openWorkOf, nextDelivery, receivedByOrder, releaseReservations, shippedInFull } from './follow.js';

// 报价单和销售订单。业务规则见 docs/sales.md,字段和金额算法在 @erp/shared 的 sales.ts

const DB_KIND = { quotations: 'QUOTATION', orders: 'ORDER' } as const;
const PREFIX = { quotations: 'QT', orders: 'SO' } as const;

const versionInput = z.object({ version: z.number().int().min(1) });
const newIdInput = z.object({ id: idField() });
const statusInput = versionInput.extend({ action: z.enum(SALES_ACTIONS), note: optionalText(500) });
const changeInput = versionInput.extend({ id: idField(), reason: text(500) });
const copyInput = newIdInput.extend({ date: day() });
/** rest 只带出还没下单的数量;all 照整张报价再下一次 */
const convertInput = newIdInput.extend({ date: day(), mode: z.enum(['rest', 'all']).default('rest') });
/** 提前几天提醒报价和订单快到期 */
const DUE_DAYS = 7;
/** 报价发出几天没动静就该去问 */
const CHASE_DAYS = 5;
const listQuery = z.object({
  page: z.coerce.number().int().min(1).max(1_000_000).default(1),
  pageSize: z.coerce.number().int().min(1).max(100).default(20),
  q: z.string().trim().max(100).default(''),
  /** 默认不列作废的。PENDING 也包括有变更等待审批的;CONFIRMED 是已生效和已完成;LOST 是没成交的报价 */
  status: z.enum([...SALES_STATUSES, 'DUE', 'CHASE', 'RATE', 'SHIPPED', 'CONFIRMED', 'LOST', 'all']).optional(),
  /** 只有 DUE 用:以使用者那里的今天为准 */
  today: day().default(() => new Date().toISOString().slice(0, 10)),
  customerId: idField().optional(),
  /** 只看有这个产品的,并带上它的数量和单价 */
  productId: idField().optional(),
  from: day().optional(),
  to: day().optional(),
});
const optionQuery = z.object({ q: z.string().trim().max(100).default(''), id: idField().optional() });
const pricesInput = z.object({
  customerId: idField(),
  currencyCode: currencyField(),
  productIds: z.array(idField()).max(200),
  /** 单据日期,协议价看这一天有没有效 */
  date: day().optional(),
  /** 正在编辑的这一张不算 */
  exceptId: idField().optional(),
});
/** 从 Excel 粘贴明细时要找的产品:产品编号、客户货号或条码 */
const matchInput = z.object({ customerId: idField().optional(), keys: z.array(z.string().trim().min(1).max(100)).min(1).max(200, 'range') });
const rateQuery = z.object({ currencyCode: currencyField(), date: day() });

const full = {
  lines: { orderBy: { position: 'asc' } },
  changes: { orderBy: { createdAt: 'desc' } },
  customer: { select: { ownerId: true } },
  source: { select: { id: true, code: true } },
  orders: { select: { id: true, code: true, status: true, date: true }, orderBy: { code: 'asc' } },
  losses: { where: { status: 'VALID' } },
} as const satisfies Prisma.SalesDocumentInclude;
type FullDocument = Prisma.SalesDocumentGetPayload<{ include: typeof full }>;

/** 单据的完整内容:金额是字符串,日期是 YYYY-MM-DD。数据库、变更记录和接口都用这一种形状 */
interface Content {
  date: string;
  customerId: string;
  customerCode: string;
  customerName: string;
  customerCountry: string;
  ownerName: string;
  contactName: string;
  shipTo: string;
  customerRef: string;
  currencyCode: string;
  currencyDecimals: number;
  baseCurrencyCode: string;
  rate: string | null;
  rateDate: string | null;
  tradeTerm: string | null;
  loadingPortId: string | null;
  loadingPort: string;
  destinationPortId: string | null;
  destinationPort: string;
  paymentTermId: string | null;
  paymentTerm: PaymentTermCopy | null;
  bankAccountId: string | null;
  bank: Record<string, string> | null;
  seller: Record<string, string>;
  validUntil: string | null;
  deliveryDate: string | null;
  leadTime: string;
  tolerancePercent: string;
  charges: { id: string; name: string; amount: string }[];
  goodsAmount: string;
  discount: string;
  total: string;
  baseTotal: string | null;
  remark: string;
  internalNote: string;
  lines: ContentLine[];
}
interface PaymentTermCopy {
  code: string;
  nameZh: string;
  nameEn: string;
  depositPercent: string;
  balanceTrigger: string;
  balanceDays: number;
}
interface ContentLine {
  id: string;
  productId: string;
  productCode: string;
  nameZh: string;
  nameEn: string;
  spec: string;
  specEn: string;
  hsCode: string;
  unitCode: string;
  quantity: string;
  unitPrice: string;
  amount: string;
  unitCost: string | null;
  customerItemNo: string;
  remark: string;
  sourceLineId: string | null;
  imageId: string | null;
  /** 以前提交的变更里没有 */
  deliveryDate?: string | null;
}

const dayOf = (d: Date | null) => d?.toISOString().slice(0, 10) ?? null;
const toDate = (d: string | null) => (d ? new Date(`${d}T00:00:00Z`) : null);

const contentOf = (d: FullDocument): Content => ({
  date: dayOf(d.date)!,
  customerId: d.customerId,
  customerCode: d.customerCode,
  customerName: d.customerName,
  customerCountry: d.customerCountry,
  ownerName: d.ownerName,
  contactName: d.contactName,
  shipTo: d.shipTo,
  customerRef: d.customerRef,
  currencyCode: d.currencyCode,
  currencyDecimals: d.currencyDecimals,
  baseCurrencyCode: d.baseCurrencyCode,
  rate: d.rate?.toFixed() ?? null,
  rateDate: dayOf(d.rateDate),
  tradeTerm: d.tradeTerm,
  loadingPortId: d.loadingPortId,
  loadingPort: d.loadingPort,
  destinationPortId: d.destinationPortId,
  destinationPort: d.destinationPort,
  paymentTermId: d.paymentTermId,
  paymentTerm: d.paymentTerm as unknown as PaymentTermCopy | null,
  bankAccountId: d.bankAccountId,
  bank: d.bank as Content['bank'],
  seller: d.seller as Content['seller'],
  validUntil: dayOf(d.validUntil),
  deliveryDate: dayOf(d.deliveryDate),
  leadTime: d.leadTime,
  tolerancePercent: d.tolerancePercent.toFixed(),
  charges: d.charges as Content['charges'],
  goodsAmount: d.goodsAmount.toFixed(),
  discount: d.discount.toFixed(),
  total: d.total.toFixed(),
  baseTotal: d.baseTotal?.toFixed() ?? null,
  remark: d.remark,
  internalNote: d.internalNote,
  lines: d.lines.map(({ documentId: _, position: __, ...l }) => ({
    ...l,
    quantity: l.quantity.toFixed(),
    unitPrice: l.unitPrice.toFixed(),
    amount: l.amount.toFixed(),
    unitCost: l.unitCost?.toFixed() ?? null,
    deliveryDate: dayOf(l.deliveryDate),
  })),
});

const toRow = ({ lines: _, ...c }: Content) => ({
  ...c,
  date: toDate(c.date)!,
  rateDate: toDate(c.rateDate),
  validUntil: toDate(c.validUntil),
  deliveryDate: toDate(c.deliveryDate),
  paymentTerm: (c.paymentTerm ?? Prisma.DbNull) as Prisma.InputJsonValue | typeof Prisma.DbNull,
  bank: c.bank ?? Prisma.DbNull,
});

/** 操作记录里写名称和金额,不写内部 id,也不写成本 */
const describe = (c: Content) => ({
  customerId: `${c.customerCode} ${c.customerName}`,
  date: c.date,
  contactName: c.contactName,
  shipTo: c.shipTo,
  customerRef: c.customerRef,
  currencyCode: c.currencyCode,
  rate: c.rate,
  tradeTerm: c.tradeTerm,
  loadingPortId: c.loadingPort,
  destinationPortId: c.destinationPort,
  paymentTermId: c.paymentTerm?.code ?? '',
  bankAccountId: c.bank ? `${c.bank.code} ${c.bank.bankName}` : '',
  validUntil: c.validUntil,
  deliveryDate: c.deliveryDate,
  leadTime: c.leadTime,
  tolerancePercent: c.tolerancePercent,
  items: c.lines.map((l) =>
    [`${l.productCode} ${l.nameZh} × ${l.quantity} ${l.unitCode} @ ${l.unitPrice}`, l.customerItemNo && `[${l.customerItemNo}]`, l.deliveryDate, l.remark && `(${l.remark})`]
      .filter(Boolean)
      .join(' '),
  ),
  charges: c.charges.map((x) => `${x.name}: ${x.amount}`),
  discount: c.discount,
  total: `${c.total} ${c.currencyCode}`,
  remark: c.remark,
  internalNote: c.internalNote,
});

/** 整张单据的估计利润。有的行没有成本时只列出行数,不给出会误导人的利润率 */
function marginOf(c: Content) {
  const missing = c.lines.filter((l) => l.unitCost === null).length;
  if (c.rate === null || c.lines.length === 0 || missing) return { missing, cost: null, profit: null, percent: null };
  const D = Prisma.Decimal;
  const cost = c.lines.reduce((s, l) => s.plus(new D(l.unitCost!).times(l.quantity)), new D(0));
  const revenue = new D(c.goodsAmount).minus(c.discount).times(c.rate);
  const profit = revenue.minus(cost);
  return {
    missing,
    cost: cost.toFixed(2),
    profit: profit.toFixed(2),
    percent: revenue.isZero() ? null : profit.div(revenue).times(100).toFixed(2, D.ROUND_DOWN),
  };
}

/** 一行的利润率,折扣按金额分摊。只用来显示;要不要审批由 belowMargin 精确判断 */
function lineMargin(c: Content, l: ContentLine) {
  if (c.rate === null || l.unitCost === null) return null;
  const revenue = new Prisma.Decimal(l.amount).times(c.rate).times(new Prisma.Decimal(c.goodsAmount).minus(c.discount));
  if (revenue.isZero()) return null;
  const cost = new Prisma.Decimal(l.unitCost).times(l.quantity).times(c.goodsAmount);
  return revenue.minus(cost).div(revenue).times(100).toFixed(2, Prisma.Decimal.ROUND_DOWN);
}

const visibleContent = (c: Content, showCost: boolean) => ({
  ...c,
  lines: c.lines.map(({ unitCost, ...l }) => ({
    ...l,
    ...(showCost && { unitCost, marginPercent: lineMargin(c, { ...l, unitCost }) }),
  })),
});

/** 所有接口的返回都经过这里,没有 sales.margin 权限的人拿不到成本和“低于利润率”这个原因 */
function serialize(d: FullDocument, actor: Actor) {
  const showCost = can(actor.permissions, 'sales.margin');
  const content = contentOf(d);
  const reasons = (list: string[]) => (showCost ? list : list.filter((r) => r !== 'MARGIN'));
  return {
    id: d.id,
    code: d.code,
    status: d.status,
    revision: d.revision,
    version: d.version,
    statusNote: d.statusNote,
    approvalReasons: reasons(d.approvalReasons),
    createdAt: d.createdAt,
    source: d.source,
    loss: d.losses[0] ? { reason: d.losses[0].reason, note: d.losses[0].note, name: d.losses[0].createdByName } : null,
    orders: can(actor.permissions, 'order.view') ? d.orders : [],
    ...visibleContent(content, showCost),
    ...(showCost && { margin: marginOf(content) }),
    changes: d.changes.map((c) => ({
      id: c.id,
      status: c.status,
      revision: c.revision,
      reason: c.reason,
      note: c.note,
      approvalReasons: reasons(c.approvalReasons),
      createdByName: c.createdByName,
      createdAt: c.createdAt,
      decidedByName: c.decidedByName,
      decidedAt: c.decidedAt,
      content: visibleContent(c.content as unknown as Content, showCost),
      before: c.before && visibleContent(c.before as unknown as Content, showCost),
      ...(showCost && { margin: marginOf(c.content as unknown as Content) }),
    })),
  };
}

const label = (d: { code: string; customerName: string }) => `${d.code} ${d.customerName}`;
const scope = (actor: Actor): Prisma.CustomerWhereInput => ownerScope(actor, 'customer');

type Mode = 'draft' | 'submit' | 'change';

@Injectable()
export class SalesService {
  constructor(private readonly db: Db) {}

  /** take 给导出用:不分页,从头取这么多条 */
  async list(actor: Actor, kind: SalesKind, query: unknown, take?: number) {
    this.authorize(actor, kind, 'view');
    const { page, pageSize, q, status, today, customerId, productId, from, to } = parse(listQuery, query);
    const soon = new Date(toDate(today)!.getTime() + DUE_DAYS * 86_400_000);
    const done = kind === 'orders' && status === 'SHIPPED' ? await shippedInFull(this.db) : [];
    const waiting = kind === 'orders' && status === 'DUE' ? [...(await nextDelivery(this.db, { until: soon }))] : [];
    // 快到期:报价快过有效期、还没转订单;订单快到交期或已经过了、货还没出够
    const due: Prisma.SalesDocumentWhereInput =
      kind === 'quotations'
        ? { status: 'EFFECTIVE', validUntil: { gte: toDate(today)!, lte: soon }, orders: { none: { status: { not: 'VOID' } } }, losses: { none: { status: 'VALID' } } }
        : { status: 'EFFECTIVE', id: { in: waiting.map(([id]) => id) } };
    const dropped = kind === 'quotations' && status === 'RATE' ? await rateDrops(this.db, today) : [];
    // 该去问结果的报价:发出几天了,没下单、没标没成交、没过期,这几天也没联系过客户、没约好以后再联系
    const silent = new Date(toDate(today)!.getTime() - CHASE_DAYS * 86_400_000);
    const chase: Prisma.SalesDocumentWhereInput = {
      status: 'EFFECTIVE',
      date: { lte: silent },
      validUntil: { gte: toDate(today)! },
      orders: { none: { status: { not: 'VOID' } } },
      losses: { none: { status: 'VALID' } },
      customer: { active: true, followUps: { none: { status: 'VALID', OR: [{ date: { gt: silent } }, { nextDate: { gt: toDate(today)! } }] } } },
    };
    const contains = { contains: q, mode: 'insensitive' as const };
    const pendingChange = { changes: { some: { status: 'PENDING' } } };
    const where: Prisma.SalesDocumentWhereInput = {
      kind: DB_KIND[kind],
      customer: scope(actor),
      customerId,
      date: { gte: toDate(from ?? null) ?? undefined, lte: toDate(to ?? null) ?? undefined },
      ...(productId && { lines: { some: { productId } } }),
      AND: [
        status === undefined
          ? { status: { not: 'VOID' } }
          : status === 'PENDING'
            ? { OR: [{ status }, pendingChange] }
            : status === 'all'
              ? {}
              : status === 'DUE'
                ? due
                : status === 'CHASE'
                  ? kind === 'quotations'
                    ? chase
                    : { id: { in: [] } }
                : status === 'RATE'
                  ? { id: { in: dropped.map((r) => r.id) } }
                : status === 'SHIPPED'
                  ? { id: { in: done } }
                : status === 'LOST'
                  ? { status: 'EFFECTIVE', losses: { some: { status: 'VALID' } } }
                : status === 'CONFIRMED'
                  ? { status: { in: ['EFFECTIVE', 'DONE'] } }
                  : { status },
        q
          ? {
              OR: [
                { code: contains },
                { customerName: contains },
                { customerCode: contains },
                { customerRef: contains },
                { lines: { some: { OR: [{ productCode: contains }, { nameZh: contains }, { nameEn: contains }, { customerItemNo: contains }] } } },
              ],
            }
          : {},
      ],
    };
    const [rows, total] = await Promise.all([
      this.db.salesDocument.findMany({
        where,
        select: {
          id: true,
          code: true,
          status: true,
          revision: true,
          date: true,
          customerId: true,
          customerCode: true,
          customerName: true,
          customerRef: true,
          currencyCode: true,
          total: true,
          validUntil: true,
          deliveryDate: true,
          customer: { select: { owner: { select: { name: true } } } },
          losses: { where: { status: 'VALID' }, select: { reason: true } },
          ...(productId && {
            lines: { where: { productId }, orderBy: { position: 'asc' as const }, select: { quantity: true, unitPrice: true, unitCode: true } },
          }),
          _count: {
            select: { changes: { where: { status: 'PENDING' } }, orders: { where: { status: { not: 'VOID' } } } },
          },
        },
        orderBy: [
          ...(status === 'CHASE' ? [{ date: 'asc' as const }] : []),
          ...(status === 'DUE' ? [kind === 'quotations' ? { validUntil: 'asc' as const } : { deliveryDate: 'asc' as const }] : []),
          { date: 'desc' as const },
          { code: 'desc' as const },
        ],
        skip: take ? 0 : (page - 1) * pageSize,
        take: take ?? pageSize,
      }),
      this.db.salesDocument.count({ where }),
    ]);
    const shipped = new Set(kind === 'orders' ? await shippedInFull(this.db, rows.map((d) => d.id)) : []);
    const next = kind === 'orders' ? await nextDelivery(this.db, { ids: rows.map((d) => d.id) }) : new Map<string, string>();
    return {
      items: rows.map(({ customer, _count, lines, losses, ...d }) => ({
        ...d,
        allShipped: shipped.has(d.id),
        /** 还没出够的明细里最早的交期,分批交货时和整单的交期不一样 */
        nextDelivery: next.get(d.id) ?? null,
        lossReason: losses[0]?.reason ?? null,
        ...(lines && { lines: lines.map((l) => ({ ...l, quantity: l.quantity.toFixed(), unitPrice: l.unitPrice.toFixed() })) }),
        date: dayOf(d.date),
        validUntil: dayOf(d.validUntil),
        deliveryDate: dayOf(d.deliveryDate),
        total: d.total.toFixed(),
        ownerName: customer.owner.name,
        changePending: _count.changes > 0,
        orderCount: _count.orders,
      })),
      total,
    };
  }

  async get(actor: Actor, kind: SalesKind, id: string) {
    this.authorize(actor, kind, 'view');
    const doc = await this.find(this.db, actor, kind, id);
    return { ...(await this.detail(actor, kind, doc)), packing: await this.packing(doc) };
  }

  private async detail(actor: Actor, kind: SalesKind, doc: FullDocument) {
    const { id } = doc;
    if (kind === 'quotations' && doc.orders.length && can(actor.permissions, 'order.view')) {
      const { quantities } = await this.orderedFrom(this.db, id);
      return { ...serialize(doc, actor), ordered: Object.fromEntries([...quantities].map(([line, n]) => [line, n.toFixed()])) };
    }
    if (kind !== 'orders') return { ...serialize(doc, actor), rateDrop: doc.status === 'EFFECTIVE' ? ((await rateDrops(this.db, dayOf(new Date())!, id))[0] ?? null) : null };
    // 同一个客户订单号录了两次,多半是重复录单。只提醒,不拦住,因为客户也会一张单分批下
    const sameRef =
      doc.customerRef && doc.status !== 'VOID'
        ? await this.db.salesDocument.findMany({
            where: {
              kind: 'ORDER',
              customerId: doc.customerId,
              customerRef: { equals: doc.customerRef, mode: 'insensitive' },
              status: { not: 'VOID' },
              id: { not: id },
            },
            select: { id: true, code: true },
            orderBy: { code: 'asc' },
            take: 5,
          })
        : [];
    const change = doc.changes.find((c) => c.status === 'PENDING');
    // 作废或标为完成前提醒:还有为它开的单据在进行
    const openWork = doc.status === 'EFFECTIVE' ? await openWorkOf(this.db, doc.lines.map((l) => l.id)) : undefined;
    if (doc.status !== 'PENDING' && !change) return { ...serialize(doc, actor), sameRef, openWork };
    // 提交之后可能又有别的订单生效,所以给审批人看的是现在的额度占用
    const content = change ? (change.content as unknown as Content) : contentOf(doc);
    return { ...serialize(doc, actor), sameRef, openWork, credit: await this.creditUse(this.db, id, content), overdue: await this.overdue(this.db, doc.customerId, 0) };
  }

  /** 按产品现在的装箱资料估算箱数、体积和重量,每一行不满一箱也算一箱。只是方便订舱询价,不存进单据 */
  private async packing(doc: FullDocument) {
    const D = Prisma.Decimal;
    const products = await this.db.product.findMany({
      where: { id: { in: doc.lines.map((l) => l.productId) } },
      select: { id: true, qtyPerCarton: true, cartonVolume: true, cartonGrossWeight: true, cartonNetWeight: true },
    });
    const sum = { cartons: new D(0), volume: new D(0), grossWeight: new D(0), netWeight: new D(0) };
    let missing = 0;
    for (const l of doc.lines) {
      const p = products.find((x) => x.id === l.productId)!;
      if (!p.qtyPerCarton || !p.cartonVolume || !p.cartonGrossWeight || !p.cartonNetWeight) {
        missing++;
        continue;
      }
      const cartons = l.quantity.div(p.qtyPerCarton).ceil();
      sum.cartons = sum.cartons.plus(cartons);
      sum.volume = sum.volume.plus(cartons.times(p.cartonVolume));
      sum.grossWeight = sum.grossWeight.plus(cartons.times(p.cartonGrossWeight));
      sum.netWeight = sum.netWeight.plus(cartons.times(p.cartonNetWeight));
    }
    return {
      missing,
      cartons: sum.cartons.toFixed(),
      volume: sum.volume.toDecimalPlaces(2).toFixed(),
      grossWeight: sum.grossWeight.toDecimalPlaces(1).toFixed(),
      netWeight: sum.netWeight.toDecimalPlaces(1).toFixed(),
    };
  }

  async history(actor: Actor, kind: SalesKind, id: string) {
    await this.get(actor, kind, id);
    const rows = await this.db.auditLog.findMany({
      where: { entity: kind, entityId: id },
      orderBy: { id: 'desc' },
      take: 200,
    });
    return rows.map(toAuditEntry);
  }

  // ───────────── 填单时的选项 ─────────────
  // 单独提供,这样不需要另外给产品、公司资料或汇率的查看权限

  async customers(actor: Actor, kind: SalesKind, query: unknown) {
    this.authorize(actor, kind, 'view');
    const { q, id } = parse(optionQuery, query);
    const contains = { contains: q, mode: 'insensitive' as const };
    return this.db.customer.findMany({
      where: {
        AND: [
          scope(actor),
          id ? { id } : { active: true, OR: [{ code: contains }, { name: contains }, { shortName: contains }] },
        ],
      },
      select: {
        id: true,
        code: true,
        name: true,
        active: true,
        currencyCode: true,
        paymentTermId: true,
        tradeTerm: true,
        destinationPortId: true,
        contacts: true,
        addresses: true,
      },
      orderBy: { code: 'asc' },
      take: 30,
    });
  }

  async products(actor: Actor, kind: SalesKind, query: unknown) {
    this.authorize(actor, kind, 'view');
    const { q, id } = parse(optionQuery, query);
    const contains = { contains: q, mode: 'insensitive' as const };
    return this.db.product.findMany({
      where: id
        ? { id }
        : {
            active: true,
            OR: [{ code: contains }, { nameZh: contains }, { nameEn: contains }, { spec: contains }],
          },
      select: { id: true, code: true, nameZh: true, nameEn: true, spec: true, type: true, unitCode: true, active: true, imageId: true },
      orderBy: { code: 'asc' },
      take: 30,
    });
  }

  /** 按编号、这个客户用过的货号、条码找产品,依次找到为止。大小写不计;找不到或条码重复的返回 null */
  async match(actor: Actor, kind: SalesKind, body: unknown) {
    this.authorize(actor, kind, 'view');
    const { customerId, keys } = parse(matchInput, body);
    const wanted = [...new Set(keys.map((k) => k.toLowerCase()))];
    const kinds = SALES_KINDS.filter((k) => can(actor.permissions, `${SALES_PERMISSION[k]}.view`)).map((k) => DB_KIND[k]);
    const found = await this.db.$queryRaw<{ key: string; productId: string }[]>`
      SELECT DISTINCT ON (key) key, id AS "productId" FROM (
        SELECT lower(code) AS key, id, 1 AS rank, now() AS at FROM "Product" WHERE active AND lower(code) = ANY(${wanted}::text[])
        UNION ALL
        SELECT lower(l."customerItemNo"), p.id, 2, d."createdAt"
        FROM "SalesLine" l JOIN "SalesDocument" d ON d.id = l."documentId" AND d.status <> 'VOID' AND d.kind = ANY(${kinds}::text[]) AND d."customerId" = ${customerId ?? null}::uuid
        JOIN "Customer" c ON c.id = d."customerId" JOIN "User" u ON u.id = c."ownerId"
        JOIN "Product" p ON p.id = l."productId" AND p.active
        WHERE ${ownerScopeSql(actor, 'customer', Prisma.sql`u`)} AND lower(l."customerItemNo") = ANY(${wanted}::text[])
        UNION ALL
        SELECT lower(barcode), min(id::text)::uuid, 3, now() FROM "Product" WHERE active AND lower(barcode) = ANY(${wanted}::text[]) GROUP BY 1 HAVING count(*) = 1
      ) x ORDER BY key, rank, at DESC, id`;
    const products = await this.db.product.findMany({
      where: { id: { in: found.map((f) => f.productId) } },
      select: { id: true, code: true, nameZh: true, nameEn: true, spec: true, type: true, unitCode: true, active: true, imageId: true },
    });
    return keys.map((key) => ({ key, product: products.find((p) => p.id === found.find((f) => f.key === key.toLowerCase())?.productId) ?? null }));
  }

  async banks(actor: Actor, kind: SalesKind) {
    this.authorize(actor, kind, 'view');
    return this.db.companyBankAccount.findMany({
      select: { id: true, code: true, bankName: true, currencyCode: true, active: true },
      orderBy: { code: 'asc' },
    });
  }

  async rate(actor: Actor, kind: SalesKind, query: unknown) {
    this.authorize(actor, kind, 'view');
    const { currencyCode, date } = parse(rateQuery, query);
    const { baseCurrencyCode } = await this.db.company.findUniqueOrThrow({ where: { id: 1 } });
    return this.findRate(this.db, currencyCode, baseCurrencyCode, date);
  }

  /**
   * 填单价时的参考:上次给这个客户、同一币种的价格(只看生效过的单据,每个产品取最近一条),
   * 标准售价,以及上次写的客户货号(不分币种)。
   */
  async prices(actor: Actor, kind: SalesKind, body: unknown) {
    this.authorize(actor, kind, 'view');
    const { customerId, currencyCode, productIds, exceptId, date } = parse(pricesInput, body);
    const kinds = SALES_KINDS.filter((k) => can(actor.permissions, `${SALES_PERMISSION[k]}.view`)).map((k) => DB_KIND[k]);
    const itemNos = await this.db.salesLine.findMany({
      where: { productId: { in: productIds }, customerItemNo: { not: '' }, document: { kind: { in: kinds }, status: { not: 'VOID' }, customerId, customer: scope(actor) } },
      distinct: ['productId'],
      orderBy: [{ document: { date: 'desc' } }, { document: { createdAt: 'desc' } }, { position: 'asc' }],
      select: { productId: true, customerItemNo: true },
    });
    const standard = can(actor.permissions, 'quotation.view')
      ? await this.db.productPrice.findMany({ where: { productId: { in: productIds }, currencyCode }, select: { productId: true, tiers: true } })
      : [];
    const agreed =
      can(actor.permissions, 'quotation.view') && can(actor.permissions, 'customer.view') && (await this.db.customer.count({ where: { id: customerId, ...scope(actor) } }))
        ? await agreedPrices(this.db, { customerId, currencyCode, productIds, date: date ?? dayOf(new Date())! })
        : [];
    const rows = await this.db.salesLine.findMany({
      where: {
        productId: { in: productIds },
        document: {
          kind: { in: kinds },
          status: { in: ['EFFECTIVE', 'DONE'] },
          customerId,
          currencyCode,
          customer: scope(actor),
          ...(exceptId && { id: { not: exceptId } }),
        },
      },
      distinct: ['productId'],
      orderBy: [{ document: { date: 'desc' } }, { document: { createdAt: 'desc' } }, { position: 'asc' }],
      select: { productId: true, unitPrice: true, quantity: true, document: { select: { code: true, date: true } } },
    });
    const last = rows.map((r) => ({
      productId: r.productId,
      unitPrice: r.unitPrice.toFixed(),
      quantity: r.quantity.toFixed(),
      code: r.document.code,
      date: dayOf(r.document.date),
    }));
    const usable = can(actor.permissions, 'stock.view') ? await stockTotals(this.db, productIds) : new Map<string, never>();
    // 正在改的订单自己留的货不用减
    const stock = can(actor.permissions, 'stock.view')
      ? productIds.map((productId) => {
          const t = usable.get(productId);
          return { productId, available: t ? Prisma.Decimal.max(new Prisma.Decimal(t.usable).minus(t.reserved), 0).toFixed() : '0' };
        })
      : [];
    // 成本只给能看利润的人
    const costs = can(actor.permissions, 'sales.margin') ? await this.costHints(productIds) : undefined;
    const packing = await this.db.product.findMany({
      where: { id: { in: productIds }, OR: [{ minOrder: { gt: 0 } }, { qtyPerCarton: { gt: 0 } }] },
      select: { id: true, minOrder: true, qtyPerCarton: true },
    });
    return { last, itemNos, standard, agreed, stock, packing: packing.map((p) => ({ productId: p.id, minOrder: p.minOrder, qtyPerCarton: p.qtyPerCarton })), ...(costs && { costs }) };
  }

  /** 填单价时看利润率用的参考成本和最低利润率 */
  private async costHints(productIds: string[]) {
    const [{ baseCurrencyCode }, { minMarginPercent }] = await Promise.all([
      this.db.company.findUniqueOrThrow({ where: { id: 1 } }),
      this.db.salesSetting.findUniqueOrThrow({ where: { id: 1 } }),
    ]);
    const rows = await this.db.productCost.findMany({ where: { productId: { in: productIds }, baseCurrencyCode, cost: { not: null } }, select: { productId: true, cost: true } });
    return { minMarginPercent: minMarginPercent?.toFixed() ?? null, products: rows.map((r) => ({ productId: r.productId, cost: r.cost!.toFixed() })) };
  }

  // ───────────── 草稿 ─────────────

  async create(actor: Actor, kind: SalesKind, body: unknown) {
    this.authorize(actor, kind, 'edit');
    const { id } = parse(newIdInput, body);
    return this.insert(actor, kind, id, async () => ({ input: parse(salesSchema, body), source: null }));
  }

  /** 照一张旧单据再做一张草稿:内容一样,日期是今天,汇率、品名和成本按现在的 */
  async copy(actor: Actor, kind: SalesKind, sourceId: string, body: unknown) {
    this.authorize(actor, kind, 'edit');
    const { id, date } = parse(copyInput, body);
    return this.insert(actor, kind, id, async (tx) => {
      const source = await this.find(tx, actor, kind, sourceId);
      const content = contentOf(source);
      const input = parse(salesSchema, {
        ...content,
        date,
        customerRef: '',
        validUntil: null,
        deliveryDate: null,
        charges: content.charges.map((c) => ({ ...c, id: crypto.randomUUID() })),
        lines: content.lines.map((l) => ({ ...l, id: crypto.randomUUID(), deliveryDate: null })),
      });
      return { input, source: null, copiedFrom: source };
    });
  }

  /** 报价单转订单,成为订单草稿。一张报价单可以转几次,后面的只带出剩下的数量、费用和折扣 */
  async convert(actor: Actor, quotationId: string, body: unknown) {
    this.authorize(actor, 'quotations', 'view');
    this.authorize(actor, 'orders', 'edit');
    const { id, date, mode } = parse(convertInput, body);
    return this.insert(actor, 'orders', id, async (tx) => {
      // 两个人同时转同一张时一个一个来,否则两张都会带出全部数量
      await tx.$queryRaw`SELECT id FROM "SalesDocument" WHERE id = ${quotationId}::uuid FOR UPDATE`;
      const source = await this.find(tx, actor, 'quotations', quotationId);
      if (source.status !== 'EFFECTIVE') throw new AppError(422, 'salesStatus');
      if (source.changes.some((c) => c.status === 'PENDING')) throw new AppError(422, 'salesChangePending');
      if (source.losses.length) throw new AppError(422, 'quotationLost');
      // 服务器用 UTC,要等全世界都过了那一天才算过期
      if (dayOf(source.validUntil)! < new Date(Date.now() - 12 * 3_600_000).toISOString().slice(0, 10)) {
        throw new AppError(422, 'quotationExpired');
      }
      const content = contentOf(source);
      const { lines, charges, discount } = mode === 'all' ? content : await this.restOf(tx, source.id, content);
      if (lines.length === 0) throw new AppError(422, 'quotationAllOrdered');
      // 备注还是报价单的那段固定文字时,换成订单的
      const { quotationRemark, orderRemark } = await tx.company.findUniqueOrThrow({ where: { id: 1 } });
      const input = parse(salesSchema, {
        ...content,
        date,
        customerRef: '',
        remark: content.remark === quotationRemark ? orderRemark : content.remark,
        charges,
        discount,
        lines: lines.map((l) => ({ ...l, id: crypto.randomUUID() })),
      });
      return { input, source, sourceLineIds: lines.map((l) => l.id) };
    });
  }

  /** 这张报价单转出的订单(作废的不算)每一行已经下了多少,用掉了哪些费用和多少折扣 */
  private async orderedFrom(client: Db | Tx, quotationId: string) {
    const orders = await client.salesDocument.findMany({
      where: { sourceId: quotationId, status: { not: 'VOID' } },
      select: { charges: true, discount: true, lines: { select: { sourceLineId: true, quantity: true } } },
    });
    const zero = new Prisma.Decimal(0);
    const quantities = new Map<string, Prisma.Decimal>();
    for (const { sourceLineId: line, quantity } of orders.flatMap((o) => o.lines)) {
      if (line) quantities.set(line, (quantities.get(line) ?? zero).plus(quantity));
    }
    return {
      quantities,
      charges: new Set(orders.flatMap((o) => (o.charges as Content['charges']).map((c) => c.id))),
      discount: orders.reduce((sum, o) => sum.plus(o.discount), zero),
    };
  }

  /** 报价单还没下单的部分。例如模具费已经在第一张订单收过,第二张就不再带出 */
  private async restOf(tx: Tx, quotationId: string, c: Content) {
    const used = await this.orderedFrom(tx, quotationId);
    const lines = c.lines.flatMap((l) => {
      const rest = new Prisma.Decimal(l.quantity).minus(used.quantities.get(l.id) ?? 0);
      return rest.greaterThan(0) ? [{ ...l, quantity: rest.toFixed() }] : [];
    });
    const charges = c.charges.filter((x) => !used.charges.has(x.id));
    const left = Prisma.Decimal.max(0, new Prisma.Decimal(c.discount).minus(used.discount)).toFixed();
    // 剩下的折扣比剩下的货款还多时不带出,由业务员自己决定
    const discount = salesTotals({ lines, charges, discount: left }, c.currencyDecimals) ? left : '0';
    return { lines, charges, discount };
  }

  /** after 和建单在同一个事务里,给别的模块(询盘)回写用 */
  async insert(
    actor: Actor,
    kind: SalesKind,
    id: string,
    prepare: (tx: Tx) => Promise<{ input: SalesInput; source: FullDocument | null; sourceLineIds?: string[]; copiedFrom?: FullDocument; after?: (code: string) => Promise<unknown> }>,
  ) {
    const alreadyCreated = async () => {
      const row = await this.db.salesDocument.findUnique({ where: { id }, include: full });
      if (!row) return null;
      if (row.createdById !== actor.id || row.kind !== DB_KIND[kind]) throw conflict();
      return serialize(await this.find(this.db, actor, kind, id), actor);
    };
    const created = await alreadyCreated();
    if (created) return created;
    try {
      return await this.db.$transaction(async (tx) => {
        const { input, source, sourceLineIds, copiedFrom, after } = await prepare(tx);
        await lockBaseCurrency(tx);
        // 原来就选着的停用资料可以先留在草稿里,提交时再拦
        const from = source ?? copiedFrom;
        const content = await this.resolve(tx, actor, kind, input, from ? contentOf(from) : null, 'draft');
        if (sourceLineIds) content.lines.forEach((l, i) => (l.sourceLineId = sourceLineIds[i]!));
        await tx.salesDocument.create({
          data: {
            ...toRow(content),
            id,
            kind: DB_KIND[kind],
            code: await this.nextCode(tx, kind, content.date),
            sourceId: source?.id ?? null,
            createdById: actor.id,
          },
        });
        await this.writeLines(tx, id, [], content.lines);
        const row = await this.find(tx, actor, kind, id);
        await this.audit(tx, actor, kind, row, 'CREATE', {
          ...(source && { sourceId: [null, source.code] }),
          ...(copiedFrom && { copiedFrom: [null, copiedFrom.code] }),
          ...diff(null, describe(content)),
        });
        await after?.(row.code);
        return serialize(row, actor);
      });
    } catch (e) {
      // 同一个请求同时到达两次:后到的返回先建好的那张
      const repeated = isUniqueViolation(e) || (e instanceof AppError && ['quotationAllOrdered', 'conflict'].includes(e.code));
      const row = repeated ? await alreadyCreated() : null;
      if (row) return row;
      throw e;
    }
  }

  /** 只有草稿能直接改。只传要改的字段,没传的保留原值 */
  async update(actor: Actor, kind: SalesKind, id: string, body: unknown) {
    this.authorize(actor, kind, 'edit');
    const { version } = parse(versionInput, body);
    return this.db.$transaction(async (tx) => {
      const existing = await this.find(tx, actor, kind, id);
      if (version !== existing.version) throw conflict();
      if (existing.status !== 'DRAFT') throw new AppError(422, 'salesStatus');
      const before = contentOf(existing);
      const input = parse(salesSchema, { ...before, ...(body as object) });
      const content = await this.resolve(tx, actor, kind, input, before, 'draft');
      const changes = diff(describe(before), describe(content));
      if (Object.keys(diff({ ...before }, { ...content })).length === 0) return serialize(existing, actor);
      await this.bump(tx, existing, toRow(content));
      await this.writeLines(tx, id, before.lines, content.lines);
      const row = await this.find(tx, actor, kind, id);
      if (Object.keys(changes).length) await this.audit(tx, actor, kind, row, 'UPDATE', changes);
      return serialize(row, actor);
    });
  }

  // ───────────── 状态 ─────────────

  async setStatus(actor: Actor, kind: SalesKind, id: string, body: unknown) {
    const { version, action, note } = parse(statusInput, body);
    if (action === 'APPROVE' || action === 'REJECT') {
      this.authorize(actor, kind, 'view');
      if (!can(actor.permissions, 'sales.approve')) throw forbidden();
    } else if (kind === 'orders' && (action === 'COMPLETE' || action === 'REOPEN') && this.canComplete(actor)) {
      this.authorize(actor, kind, 'view');
    } else if (kind === 'orders' && action === 'COMPLETE') throw forbidden();
    else this.authorize(actor, kind, 'edit');

    return this.db.$transaction(async (tx) => {
      const found = await this.find(tx, actor, kind, id);
      if (kind === 'orders') await this.lockCustomer(tx, found.customerId);
      const doc = await this.find(tx, actor, kind, id);
      if (version !== doc.version) throw conflict();
      const change = doc.changes.find((c) => c.status === 'PENDING');

      if (doc.status === 'EFFECTIVE' && change) {
        if (action === 'APPROVE') await this.applyChange(tx, actor, doc, change);
        else if (action === 'REJECT' || action === 'WITHDRAW') {
          if (action === 'REJECT' && !note) throw fieldError('note', 'required');
          await this.bump(tx, doc, {});
          await tx.salesChange.update({
            where: { id: change.id },
            data: {
              status: action === 'REJECT' ? 'REJECTED' : 'WITHDRAWN',
              note,
              decidedByName: actor.name,
              decidedAt: new Date(),
            },
          });
        } else throw new AppError(422, 'salesChangePending');
        const row = await this.find(tx, actor, kind, id);
        await this.audit(tx, actor, kind, row, `CHANGE_${action}`, {
          ...(action === 'APPROVE' && { revision: [doc.revision, row.revision] }),
          ...(note && { note: [null, note] }),
        });
        return serialize(row, actor);
      }

      if (action === 'SUBMIT') return this.submit(tx, actor, kind, doc);
      const from: Record<Exclude<typeof action, 'SUBMIT'>, string[]> = {
        APPROVE: ['PENDING'],
        REJECT: ['PENDING'],
        WITHDRAW: ['PENDING'],
        VOID: ['DRAFT', 'EFFECTIVE'],
        COMPLETE: kind === 'orders' ? ['EFFECTIVE'] : [],
        REOPEN: ['DONE'],
      };
      if (!from[action].includes(doc.status)) throw new AppError(422, 'salesStatus');
      if (!note && (action === 'REJECT' || (action === 'VOID' && doc.status === 'EFFECTIVE'))) {
        throw fieldError('note', 'required');
      }
      const status = {
        APPROVE: 'EFFECTIVE',
        REJECT: 'DRAFT',
        WITHDRAW: 'DRAFT',
        VOID: 'VOID',
        COMPLETE: 'DONE',
        REOPEN: 'EFFECTIVE',
      }[action];
      // 收了钱的订单要先把钱退掉(登记退款),否则钱就对不上了
      if (action === 'VOID' && (await receivedByOrder(tx, [id])).get(id)?.isZero() === false) {
        throw new AppError(422, 'orderHasReceipts');
      }
      if (action === 'REOPEN' && !can(actor.permissions, 'sales.approve')) {
        // 否则先标完成、再下新单、再重新打开,就能绕过额度审批
        if ((await this.creditUse(tx, id, contentOf(doc)))?.over) throw new AppError(422, 'reopenOverCredit');
      }
      if (status === 'VOID' && doc.status === 'EFFECTIVE') await checkNotShipped(tx, id);
      await this.bump(tx, doc, { status, statusNote: note });
      if (status === 'VOID' || status === 'DONE') await releaseReservations(tx, id);
      const row = await this.find(tx, actor, kind, id);
      await this.audit(tx, actor, kind, row, action, note ? { note: [null, note] } : {});
      return serialize(row, actor);
    });
  }

  private async submit(tx: Tx, actor: Actor, kind: SalesKind, doc: FullDocument) {
    if (doc.status !== 'DRAFT') throw new AppError(422, 'salesStatus');
    const before = contentOf(doc);
    const input = parse(salesSchema, before);
    this.checkComplete(kind, input);
    // 重新抄一次基础资料并取汇率:草稿可能放了好几天
    const content = await this.resolve(tx, actor, kind, input, before, 'submit');
    const reasons = await this.approvalReasons(tx, kind, doc.id, content);
    const effective = reasons.length === 0 || can(actor.permissions, 'sales.approve');
    await this.bump(tx, doc, { ...toRow(content), approvalReasons: reasons, statusNote: '' });
    await this.writeLines(tx, doc.id, before.lines, content.lines);
    await tx.salesDocument.update({ where: { id: doc.id }, data: { status: effective ? 'EFFECTIVE' : 'PENDING' } });
    const row = await this.find(tx, actor, kind, doc.id);
    await this.audit(tx, actor, kind, row, effective ? 'EFFECTIVE' : 'SUBMIT', diff(describe(before), describe(content)));
    return serialize(row, actor);
  }

  // ───────────── 变更 ─────────────

  /** 已生效的单据改内容。不用审批就立刻生效,否则保留旧内容等审批 */
  async change(actor: Actor, kind: SalesKind, id: string, body: unknown) {
    this.authorize(actor, kind, 'edit');
    const { version, id: changeId, reason } = parse(changeInput, body);
    return this.db.$transaction(async (tx) => {
      const found = await this.find(tx, actor, kind, id);
      if (kind === 'orders') await this.lockCustomer(tx, found.customerId);
      const doc = await this.find(tx, actor, kind, id);
      // 同一个变更重复提交
      if (doc.changes.some((c) => c.id === changeId)) return serialize(doc, actor);
      if (version !== doc.version) throw conflict();
      if (doc.status !== 'EFFECTIVE') throw new AppError(422, 'salesStatus');
      if (doc.changes.some((c) => c.status === 'PENDING')) throw new AppError(422, 'salesChangePending');

      const before = contentOf(doc);
      const input = parse(salesSchema, { ...before, ...(body as object) });
      for (const field of ['customerId', 'currencyCode', 'date'] as const) {
        if (input[field] !== before[field]) throw fieldError(field, 'immutable');
      }
      this.checkComplete(kind, input);
      const content = await this.resolve(tx, actor, kind, input, before, 'change');
      if (Object.keys(diff({ ...before }, { ...content })).length === 0) throw new AppError(422, 'salesNoChange');

      const reasons = await this.approvalReasons(tx, kind, id, content, before);
      const change = await tx.salesChange.create({
        data: {
          id: changeId,
          documentId: id,
          status: 'PENDING',
          reason,
          content: content as unknown as Prisma.InputJsonValue,
          approvalReasons: reasons,
          createdById: actor.id,
          createdByName: actor.name,
        },
      });
      const effective = reasons.length === 0 || can(actor.permissions, 'sales.approve');
      if (effective) await this.applyChange(tx, actor, doc, change);
      else await this.bump(tx, doc, {});
      const row = await this.find(tx, actor, kind, id);
      await this.audit(tx, actor, kind, row, effective ? 'CHANGE' : 'CHANGE_SUBMIT', {
        reason: [null, reason],
        ...(effective && { revision: [doc.revision, row.revision] }),
        ...diff(describe(before), describe(content)),
      });
      return serialize(row, actor);
    });
  }

  /** 审批的是哪些内容,生效的就是哪些内容,所以直接用提交时存下的 content */
  private async applyChange(tx: Tx, actor: Actor, doc: FullDocument, change: { id: string; content: unknown }) {
    const before = contentOf(doc);
    const content = change.content as Content;
    if (doc.kind === 'ORDER') await beforeOrderChange(tx, doc.id, content.lines);
    await tx.$executeRaw`SELECT set_config('erp.sales_change', ${doc.id}, true)`;
    await this.bump(tx, doc, { ...toRow(content), revision: doc.revision + 1 });
    await this.writeLines(tx, doc.id, before.lines, content.lines);
    await tx.salesChange.update({
      where: { id: change.id },
      data: {
        status: 'APPLIED',
        revision: doc.revision + 1,
        before: before as unknown as Prisma.InputJsonValue,
        decidedByName: actor.name,
        decidedAt: new Date(),
      },
    });
  }

  // ───────────── 内部 ─────────────

  /** 完成会释放信用额度,所以由收款的人或审批人决定,不由业务员自己标 */
  private canComplete(actor: Actor) {
    return can(actor.permissions, 'order.complete') || can(actor.permissions, 'sales.approve');
  }

  private authorize(actor: Actor, kind: SalesKind, action: 'view' | 'edit') {
    if (!SALES_KINDS.includes(kind)) throw notFound();
    if (!can(actor.permissions, `${SALES_PERMISSION[kind]}.${action}` as Permission)) throw forbidden();
  }

  async find(client: Db | Tx, actor: Actor, kind: SalesKind, id: string): Promise<FullDocument> {
    if (!idField().safeParse(id).success) throw notFound();
    const row = await client.salesDocument.findFirst({
      where: { id, kind: DB_KIND[kind], customer: scope(actor) },
      include: full,
    });
    if (!row) throw notFound();
    return row;
  }

  private checkComplete(kind: SalesKind, input: SalesInput) {
    const missing = missingForSubmit(kind, input);
    if (missing.length) throw new AppError(422, 'validation', missing);
  }

  async findRate(client: Db | Tx, currencyCode: string, baseCurrencyCode: string, date: string) {
    if (currencyCode === baseCurrencyCode) return { rate: '1', rateDate: null };
    const row = await client.exchangeRate.findFirst({
      where: { currencyCode, baseCurrencyCode, active: true, date: { lte: toDate(date)! } },
      orderBy: { date: 'desc' },
    });
    return { rate: row?.rate.toFixed() ?? null, rateDate: dayOf(row?.date ?? null) };
  }

  /**
   * 检查引用的资料,抄下当时的名称,算出金额。
   * 草稿和提交时每次都重新抄;变更时没动过的部分沿用单据上原来的内容和汇率。
   */
  private async resolve(
    tx: Tx,
    actor: Actor,
    kind: SalesKind,
    input: SalesInput,
    before: Content | null,
    mode: Mode,
  ): Promise<Content> {
    const keep = mode === 'change' ? before : null;
    /** 引用的资料必须存在。停用的只能留着原来选的,提交时一律不行 */
    const check = <T extends { active: boolean }>(row: T | null, path: string, unchanged: boolean): T => {
      if (!row) throw fieldError(path, 'reference');
      if (!row.active && (mode === 'submit' || !unchanged)) throw fieldError(path, 'referenceInactive');
      return row;
    };

    // 服务器用 UTC,留一天余量给东边的时区
    if (input.date > new Date(Date.now() + 86_400_000).toISOString().slice(0, 10)) throw fieldError('date', 'futureDate');
    const company = await tx.company.findUniqueOrThrow({ where: { id: 1 }, include: { baseCurrency: true } });
    const customer = check(
      await tx.customer.findFirst({
        where: { AND: [{ id: input.customerId }, scope(actor)] },
        include: { owner: { select: { name: true } } },
      }),
      'customerId',
      input.customerId === before?.customerId,
    );
    const currency = check(
      await tx.currency.findUnique({ where: { code: input.currencyCode } }),
      'currencyCode',
      input.currencyCode === before?.currencyCode,
    );
    const port = async (field: 'loadingPort' | 'destinationPort') => {
      const id = input[`${field}Id`];
      if (!id) return '';
      if (keep && keep[`${field}Id`] === id) return keep[field];
      const row = await tx.port.findUnique({ where: { id } });
      return check(row, `${field}Id`, before?.[`${field}Id`] === id).nameEn;
    };
    const paymentTerm = async (): Promise<PaymentTermCopy | null> => {
      const id = input.paymentTermId;
      if (!id) return null;
      if (keep?.paymentTermId === id) return keep.paymentTerm;
      const row = check(await tx.paymentTerm.findUnique({ where: { id } }), 'paymentTermId', before?.paymentTermId === id);
      const { code, nameZh, nameEn, balanceTrigger, balanceDays } = row;
      return { code, nameZh, nameEn, balanceTrigger, balanceDays, depositPercent: row.depositPercent.toFixed() };
    };
    const bank = async () => {
      const id = kind === 'orders' ? input.bankAccountId : null;
      if (!id) return null;
      if (keep?.bankAccountId === id) return keep.bank;
      const row = await tx.companyBankAccount.findUnique({ where: { id } });
      const b = check(row, 'bankAccountId', before?.bankAccountId === id);
      if (b.currencyCode !== input.currencyCode) throw fieldError('bankAccountId', 'bankCurrency');
      const { code, accountName, accountNo, bankName, bankAddress, swift } = b;
      return { code, accountName, accountNo, bankName, bankAddress, swift };
    };

    const { rate, rateDate } = keep ?? (await this.findRate(tx, input.currencyCode, company.baseCurrencyCode, input.date));
    if (rate === null && mode !== 'draft') throw fieldError('currencyCode', 'rateMissing');
    const lines = await this.resolveLines(tx, kind, input, before, keep, company.baseCurrencyCode, check);
    const decimals = keep?.currencyDecimals ?? currency.decimals;
    if (!hasScale(input.discount, decimals)) throw fieldError('discount', 'scale');
    input.charges.forEach((c, i) => {
      if (!hasScale(c.amount, decimals)) throw fieldError(`charges.${i}.amount`, 'scale');
    });
    const totals = salesTotals(input, decimals);
    if (!totals) throw fieldError('discount', 'discountTooLarge');
    const tooLarge = totals.amounts.findIndex((a) => !fitsAmount(a));
    if (tooLarge >= 0) throw fieldError(`lines.${tooLarge}.unitPrice`, 'range');
    const baseTotal = rate === null ? null : multiply(totals.total, rate, company.baseCurrency.decimals);
    if (![totals.goods, totals.total, baseTotal ?? '0'].every(fitsAmount)) throw new AppError(422, 'salesTooLarge');

    return {
      ...input,
      customerCode: keep?.customerCode ?? customer.code,
      customerName: keep?.customerName ?? customer.name,
      customerCountry: keep?.customerCountry ?? customer.country,
      ownerName: keep?.ownerName ?? customer.owner.name,
      currencyDecimals: decimals,
      baseCurrencyCode: keep?.baseCurrencyCode ?? company.baseCurrencyCode,
      rate,
      rateDate,
      loadingPort: await port('loadingPort'),
      destinationPort: await port('destinationPort'),
      paymentTerm: await paymentTerm(),
      bankAccountId: kind === 'orders' ? input.bankAccountId : null,
      bank: await bank(),
      seller: keep?.seller ?? {
        nameZh: company.nameZh,
        nameEn: company.nameEn,
        addressZh: company.addressZh,
        addressEn: company.addressEn,
        phone: company.phone,
        email: company.email,
        logoId: company.logoId ?? '',
        sealId: company.sealId ?? '',
      },
      validUntil: kind === 'quotations' ? input.validUntil : null,
      deliveryDate: kind === 'orders' ? input.deliveryDate : null,
      tolerancePercent: kind === 'orders' ? input.tolerancePercent : '0',
      goodsAmount: totals.goods,
      total: totals.total,
      baseTotal,
      lines: lines.map((l, i) => ({ ...l, amount: totals.amounts[i]! })),
    };
  }

  private async resolveLines(
    tx: Tx,
    kind: SalesKind,
    input: SalesInput,
    before: Content | null,
    keep: Content | null,
    baseCurrencyCode: string,
    check: <T extends { active: boolean }>(row: T | null, path: string, unchanged: boolean) => T,
  ): Promise<Omit<ContentLine, 'amount'>[]> {
    const ids = [...new Set(input.lines.map((l) => l.productId))];
    // 保存期间不让别人改这些产品的单位(registry.ts 改单位时用互斥的锁)
    await tx.$queryRaw`SELECT id FROM "Product" WHERE id = ANY(${ids}::uuid[]) ORDER BY id FOR SHARE`;
    const products = await tx.product.findMany({
      where: { id: { in: ids } },
      include: { cost: true, unit: { select: { decimals: true } } },
    });
    return input.lines.map((l, i) => {
      const old = before?.lines.find((x) => x.id === l.id);
      const same = before?.lines.some((x) => x.productId === l.productId) ?? false;
      const p = check(products.find((x) => x.id === l.productId) ?? null, `lines.${i}.productId`, same);
      if (!hasScale(l.quantity, p.unit.decimals)) throw fieldError(`lines.${i}.quantity`, 'scale');
      const base = { ...l, deliveryDate: kind === 'orders' ? l.deliveryDate : null, sourceLineId: old?.sourceLineId ?? null };
      const kept = keep?.lines.find((x) => x.id === l.id && x.productId === l.productId);
      if (kept) {
        const { productCode, nameZh, nameEn, spec, specEn, hsCode, unitCode, unitCost } = kept;
        // 这一版以前提交的变更里没有图片
        const imageId = kept.imageId ?? null;
        return { ...base, imageId, productCode, nameZh, nameEn, spec, specEn, hsCode, unitCode, unitCost };
      }
      const cost = p.cost?.baseCurrencyCode === baseCurrencyCode ? p.cost.cost : null;
      return {
        ...base,
        productCode: p.code,
        nameZh: p.nameZh,
        nameEn: p.nameEn,
        spec: p.spec,
        specEn: p.specEn,
        hsCode: p.hsCode,
        unitCode: p.unitCode,
        unitCost: cost?.toFixed() ?? null,
        imageId: p.imageId,
      };
    });
  }

  /** 变更时传 before:价格没动、金额没增加的部分以前已经通过,不用再审批 */
  private async approvalReasons(
    tx: Tx,
    kind: SalesKind,
    id: string,
    c: Content,
    before: Content | null = null,
  ): Promise<ApprovalReason[]> {
    const pricing = (v: Content) =>
      JSON.stringify([v.tradeTerm, v.discount, v.lines.map((l) => [l.id, l.productId, l.quantity, l.unitPrice].join()).sort()]);
    const samePricing = before !== null && pricing(before) === pricing(c);
    const sameCredit =
      before !== null && before.paymentTermId === c.paymentTermId && compareDecimal(c.total, before.total) <= 0;
    const reasons: ApprovalReason[] = [];
    const { minMarginPercent, overdueDays } = await tx.salesSetting.findUniqueOrThrow({ where: { id: 1 } });
    if (
      !samePricing &&
      minMarginPercent !== null &&
      c.lines.some(
        (l) =>
          l.unitCost !== null &&
          !isZero(l.unitPrice) &&
          belowMargin({
            amount: l.amount,
            quantity: l.quantity,
            unitCost: l.unitCost,
            rate: c.rate!,
            goods: c.goodsAmount,
            discount: c.discount,
            minMarginPercent: minMarginPercent.toFixed(),
          }),
      )
    ) {
      reasons.push('MARGIN');
    }
    // 单价很小时,金额四舍五入后也可能是 0
    if (!samePricing && (c.lines.some((l) => isZero(l.amount)) || c.discount === c.goodsAmount)) reasons.push('ZERO_PRICE');
    if (kind === 'orders' && !sameCredit && (await this.creditUse(tx, id, c))?.over) reasons.push('CREDIT');
    if (kind === 'orders' && !sameCredit && overdueDays !== null && (await this.overdue(tx, c.customerId, overdueDays)).length) reasons.push('OVERDUE');
    if (kind === 'orders' && !sameCredit && (await tx.customer.count({ where: { id: c.customerId, holdReason: { not: '' } } }))) reasons.push('HOLD');
    return reasons;
  }

  /** 这个客户已经过期 days 天以上还没付的钱,每种币种一行 */
  private async overdue(tx: Db | Tx, customerId: string, days: number) {
    const since = dayOf(new Date(Date.now() - days * 86_400_000))!;
    return tx.$queryRaw<{ currencyCode: string; amount: string }[]>`
      SELECT "currencyCode", trim_scale(sum(overdue))::text AS amount
      FROM (${await receivableRows(tx, Prisma.sql`true`, { customerId }, since)}) r WHERE overdue > 0 GROUP BY 1 ORDER BY 1`;
  }

  /** 客户现在占用了多少信用额度。调用前要先确认看得到这个客户 */
  async customerCredit(customer: { id: string; currencyCode: string }) {
    const { baseCurrencyCode } = await this.db.company.findUniqueOrThrow({ where: { id: 1 } });
    // 当作再加一张 0 元的订单来算
    return this.creditUse(this.db, customer.id, { customerId: customer.id, currencyCode: customer.currencyCode, total: '0', baseTotal: '0', baseCurrencyCode });
  }

  /**
   * 这个客户别的订单还欠的钱加上这一张,占用了多少信用额度。没设额度返回 null,缺少汇率时 used 是 null。
   * 用结果决定能不能生效时,调用前要先锁住客户。
   */
  private async creditUse(
    tx: Db | Tx,
    id: string,
    c: Pick<Content, 'customerId' | 'currencyCode' | 'total' | 'baseTotal' | 'baseCurrencyCode'>,
  ) {
    const customer = await tx.customer.findUniqueOrThrow({ where: { id: c.customerId } });
    if (customer.creditLimit === null) return null;
    const credit = { limit: customer.creditLimit.toFixed(), currencyCode: customer.currencyCode };
    const D = Prisma.Decimal;
    // 别的订单占用的是客户还欠的钱。已完成的订单只有真的出过货、还没收齐才算,以前没有发货记录的老订单完成后就不占用
    const open = await tx.$queryRaw<{ currencyCode: string; total: Prisma.Decimal; baseTotal: Prisma.Decimal }[]>`
      SELECT "currencyCode", outstanding AS total, outstanding * rate AS "baseTotal"
      FROM (${await receivableRows(tx, Prisma.sql`true`, { customerId: c.customerId }, dayOf(new Date())!)}) r
      WHERE id <> ${id}::uuid AND outstanding > 0 AND (status = 'EFFECTIVE' OR "shippedOn" IS NOT NULL)`;
    const own = await tx.customerReturnLine.aggregate({
      where: { return: { status: 'DONE', replace: false }, orderId: id },
      _sum: { credit: true },
    });
    // 这一张可能正在变更,按改后的金额减掉已经收到的和退货扣款;本位币金额按没收的比例算
    const settled = ((await receivedByOrder(tx, [id])).get(id) ?? new D(0)).plus(own._sum.credit ?? 0);
    const total = new D(c.total);
    const left = D.max(0, total.minus(settled));
    const orders = [...open, { currencyCode: c.currencyCode, total: left, baseTotal: total.isZero() ? left : left.times(c.baseTotal!).div(total) }];
    // 和额度同币种的直接加,其他的用本位币换算
    let rate = '1';
    if (orders.some((o) => o.currencyCode !== customer.currencyCode)) {
      const today = new Date().toISOString().slice(0, 10);
      const found = await this.findRate(tx, customer.currencyCode, c.baseCurrencyCode, today);
      if (found.rate === null) return { ...credit, used: null, over: true };
      rate = found.rate;
    }
    const used = orders.reduce(
      (sum, o) =>
        sum.plus(o.currencyCode === customer.currencyCode ? o.total : o.baseTotal.div(rate)),
      new D(0),
    );
    // 显示时进位到 2 位小数,免得超了一点点却显示刚好
    return { ...credit, used: used.toDecimalPlaces(2, Prisma.Decimal.ROUND_UP).toFixed(), over: used.greaterThan(customer.creditLimit) };
  }

  /** 同一个客户的订单一张一张处理,两张同时提交时额度才不会都算漏。登记收款也用这个锁 */
  lockCustomer(tx: Tx, customerId: string) {
    return tx.$queryRaw`SELECT id FROM "Customer" WHERE id = ${customerId}::uuid FOR NO KEY UPDATE`;
  }

  /** 行的 id 不变:只增加新行、改动过的行、去掉删掉的行 */
  private async writeLines(tx: Tx, documentId: string, before: ContentLine[], after: ContentLine[]) {
    const removed = before.filter((b) => !after.some((l) => l.id === b.id)).map((b) => b.id);
    if (removed.length) await tx.salesLine.deleteMany({ where: { documentId, id: { in: removed } } });
    const added: Prisma.SalesLineCreateManyInput[] = [];
    for (const [i, line] of after.entries()) {
      const at = before.findIndex((b) => b.id === line.id);
      const data = { ...line, deliveryDate: toDate(line.deliveryDate ?? null), position: i + 1 };
      if (at < 0) added.push({ ...data, documentId });
      else if (at !== i || removed.length || Object.keys(diff({ ...before[at]! }, { ...line })).length) {
        await tx.salesLine.updateMany({ where: { id: line.id, documentId }, data });
      }
    }
    if (added.length) await tx.salesLine.createMany({ data: added });
  }

  private async bump(tx: Tx, doc: { id: string; version: number }, data: Prisma.SalesDocumentUncheckedUpdateManyInput) {
    const { count } = await tx.salesDocument.updateMany({
      where: { id: doc.id, version: doc.version },
      data: { ...data, version: { increment: 1 } },
    });
    if (count === 0) throw conflict();
  }

  private audit(tx: Tx, actor: Actor, kind: SalesKind, doc: FullDocument, action: string, changes: Changes) {
    return writeAudit(tx, actor, { entity: kind, entityId: doc.id, label: label(doc), action, changes });
  }

  /** 编号按单据日期的年月分段,例:SO202612-001 */
  private async nextCode(tx: Tx, kind: SalesKind, date: string) {
    const prefix = `${PREFIX[kind]}${date.slice(0, 7).replace('-', '')}`;
    const [row] = await tx.$queryRaw<{ last: number }[]>`
      INSERT INTO "NumberSequence" (key, last) VALUES (${prefix}, 1)
      ON CONFLICT (key) DO UPDATE SET last = "NumberSequence".last + 1
      RETURNING last`;
    if (!row) throw new AppError(500, 'server');
    return `${prefix}-${String(row.last).padStart(3, '0')}`;
  }
}

/** kind 是 quotations 或 orders,权限在 SalesService 里逐个检查 */
@Controller('sales/:kind')
@SignedIn()
export class SalesController {
  constructor(private readonly sales: SalesService) {}

  @Get()
  list(@CurrentActor() actor: Actor, @Param('kind') kind: SalesKind, @Query() query: unknown) {
    return this.sales.list(actor, kind, query);
  }

  @Get('options/customers')
  customers(@CurrentActor() actor: Actor, @Param('kind') kind: SalesKind, @Query() query: unknown) {
    return this.sales.customers(actor, kind, query);
  }

  @Get('options/products')
  products(@CurrentActor() actor: Actor, @Param('kind') kind: SalesKind, @Query() query: unknown) {
    return this.sales.products(actor, kind, query);
  }

  /** 只读,用 POST 是因为编号可能很多 */
  @Post('options/match')
  @HttpCode(200)
  match(@CurrentActor() actor: Actor, @Param('kind') kind: SalesKind, @Body() body: unknown) {
    return this.sales.match(actor, kind, body);
  }

  @Get('options/banks')
  banks(@CurrentActor() actor: Actor, @Param('kind') kind: SalesKind) {
    return this.sales.banks(actor, kind);
  }

  @Get('options/rate')
  rate(@CurrentActor() actor: Actor, @Param('kind') kind: SalesKind, @Query() query: unknown) {
    return this.sales.rate(actor, kind, query);
  }

  /** 只读,用 POST 是因为产品可能很多,放不进网址 */
  @Post('options/prices')
  @HttpCode(200)
  prices(@CurrentActor() actor: Actor, @Param('kind') kind: SalesKind, @Body() body: unknown) {
    return this.sales.prices(actor, kind, body);
  }

  @Post()
  create(@CurrentActor() actor: Actor, @Param('kind') kind: SalesKind, @Body() body: unknown) {
    return this.sales.create(actor, kind, body);
  }

  @Get(':id')
  get(@CurrentActor() actor: Actor, @Param('kind') kind: SalesKind, @Param('id') id: string) {
    return this.sales.get(actor, kind, id);
  }

  @Get(':id/history')
  history(@CurrentActor() actor: Actor, @Param('kind') kind: SalesKind, @Param('id') id: string) {
    return this.sales.history(actor, kind, id);
  }

  @Patch(':id')
  update(
    @CurrentActor() actor: Actor,
    @Param('kind') kind: SalesKind,
    @Param('id') id: string,
    @Body() body: unknown,
  ) {
    return this.sales.update(actor, kind, id, body);
  }

  @Post(':id/status')
  @HttpCode(200)
  setStatus(
    @CurrentActor() actor: Actor,
    @Param('kind') kind: SalesKind,
    @Param('id') id: string,
    @Body() body: unknown,
  ) {
    return this.sales.setStatus(actor, kind, id, body);
  }

  @Post(':id/change')
  @HttpCode(200)
  change(
    @CurrentActor() actor: Actor,
    @Param('kind') kind: SalesKind,
    @Param('id') id: string,
    @Body() body: unknown,
  ) {
    return this.sales.change(actor, kind, id, body);
  }

  @Post(':id/copy')
  copy(@CurrentActor() actor: Actor, @Param('kind') kind: SalesKind, @Param('id') id: string, @Body() body: unknown) {
    return this.sales.copy(actor, kind, id, body);
  }

  @Post(':id/order')
  convert(@CurrentActor() actor: Actor, @Param('kind') kind: SalesKind, @Param('id') id: string, @Body() body: unknown) {
    if (kind !== 'quotations') throw notFound();
    return this.sales.convert(actor, id, body);
  }
}
