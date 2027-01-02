import { Body, Controller, Get, HttpCode, Injectable, Param, Post, Query } from '@nestjs/common';
import { day, hasScale, id as idField, RECEIVABLE_FILTERS, receiptBatchSchema, receiptSchema, refundSchema, text } from '@erp/shared';
import { z } from 'zod';
import { diff, writeAudit, type Actor } from '../audit.js';
import { CurrentActor, Need } from '../auth/auth.guard.js';
import { ownerScope, ownerScopeSql } from '../auth/scope.js';
import { Db, type Tx } from '../db.js';
import { addDays, sum } from '../decimal.js';
import { AppError, conflict, fieldError, isUniqueViolation, notFound, parse } from '../errors.js';
import { Prisma, type SalesReceipt, type SalesRefund } from '../generated/prisma/client.js';
import { checkOpenDate } from '../stock/ledger.js';
import { agingOf } from '../finance/aging.js';
import { receivedByOrder } from './follow.js';
import { paymentHabit, RECEIVABLE_COLUMNS, receivableRows, shippedOf, type Receivable } from './receivable.js';
import { SalesService } from './sales.js';

// 订单的收款、退款和应收款。登记后不能改,录错了作废重录。规则见 docs/sales.md

const statementQuery = z.object({ from: day(), to: day() }).refine((v) => v.to >= v.from, { path: ['to'], error: 'beforeDate' });
const createInput = z.object({ id: idField(), documentId: idField() });
const voidInput = z.object({ version: z.number().int().min(1), reason: text(500) });
const listQuery = z.object({
  page: z.coerce.number().int().min(1).max(1_000_000).default(1),
  pageSize: z.coerce.number().int().min(1).max(100).default(20),
  q: z.string().trim().max(100).default(''),
  status: z.enum(RECEIVABLE_FILTERS).default('OPEN'),
  customerId: idField().optional(),
  today: day().default(() => dayOf(new Date())),
});

const D = Prisma.Decimal;
type D = Prisma.Decimal;
/** 减少应收的退货和扣款:已完成、不补发的(docs/returns.md) */
export const creditWhere = { return: { status: 'DONE', replace: false } } satisfies Prisma.CustomerReturnLineWhereInput;
const dayOf = (d: Date) => d.toISOString().slice(0, 10);
const serialize = <R extends SalesReceipt | SalesRefund>({ createdById: _, ...r }: R) => ({
  ...r,
  date: dayOf(r.date),
  amount: r.amount.toFixed(),
  bankFee: r.bankFee.toFixed(),
  rate: r.rate.toFixed(),
  baseAmount: r.baseAmount.toFixed(),
});

/** 一笔将来要收或要付的钱 */
export interface PlannedMoney {
  /** 订单、采购单或费用 */
  id: string;
  code: string;
  partyId: string | null;
  party: string;
  customerRef?: string;
  ownerName?: string;
  currencyCode: string;
  kind: 'DEPOSIT' | 'DUE' | 'EXPECTED';
  date: string;
  amount: D;
}
interface OpenOrder {
  id: string;
  code: string;
  customerId: string;
  customerName: string;
  customerRef: string;
  ownerName: string;
  currencyCode: string;
  date: string;
  deliveryDate: string | null;
  days: number;
  deposit: D;
  reach: D;
  covered: D;
  parts: { due: string; reached: string }[] | null;
}


@Injectable()
export class ReceiptsService {
  constructor(
    private readonly db: Db,
    private readonly sales: SalesService,
  ) {}

  /** 一张订单收了多少、还差多少。作废的收款也列出来 */
  async ofOrder(actor: Actor, orderId: string) {
    const order = await this.sales.find(this.db, actor, 'orders', orderId);
    const items = await this.db.salesReceipt.findMany({ where: { documentId: orderId }, orderBy: [{ date: 'asc' }, { createdAt: 'asc' }] });
    const refunds = await this.db.salesRefund.findMany({ where: { documentId: orderId }, orderBy: [{ date: 'asc' }, { createdAt: 'asc' }] });
    const [r] = await this.db.$queryRaw<Receivable[]>`
      SELECT ${RECEIVABLE_COLUMNS} FROM (${await receivableRows(this.db, this.scope(actor), { orderId }, dayOf(new Date()))}) y`;
    const { total, payable, deposit, received, refunded, credited, outstanding, dueDate, overdue } = r ?? {
      // 草稿和作废的订单不在应收里
      total: order.total.toFixed(), payable: order.total.toFixed(), deposit: '0', received: '0', refunded: '0', credited: '0', outstanding: '0', dueDate: null, overdue: '0',
    };
    // 同一个水单号录了两次,多半是重复登记。只提醒,因为一笔钱也会付几张订单
    const references = [...new Set(items.filter((r) => r.status === 'VALID' && r.reference).map((r) => r.reference))];
    const same = references.length
      ? await this.db.salesReceipt.findMany({
          where: {
            status: 'VALID',
            OR: references.map((v) => ({ reference: { equals: v, mode: 'insensitive' as const } })),
            document: { customer: ownerScope(actor, 'customer') },
          },
          select: { id: true, reference: true, createdAt: true, document: { select: { code: true } } },
          orderBy: { createdAt: 'asc' },
        })
      : [];
    // 一笔钱分给几张订单时是同一刻登记的,那不是重复
    const sameReference = (r: (typeof items)[number], split: boolean) =>
      r.status === 'VALID' && r.reference
        ? [
            ...new Set(
              same
                .filter((x) => x.id !== r.id && x.reference.toLowerCase() === r.reference.toLowerCase() && (x.createdAt.getTime() === r.createdAt.getTime()) === split)
                .map((x) => x.document.code),
            ),
          ]
        : [];
    return {
      currencyCode: order.currencyCode,
      depositPercent: (order.paymentTerm as { depositPercent?: string } | null)?.depositPercent ?? '0',
      total, payable, deposit, received, refunded, credited, outstanding, dueDate, overdue,
      items: items.map((r) => ({ ...serialize(r), sameReference: sameReference(r, false), splitWith: sameReference(r, true) })),
      refunds: refunds.map((r) => serialize(r)),
    };
  }

  create(actor: Actor, body: unknown) {
    return this.record(actor, body, 'receipt');
  }

  refund(actor: Actor, body: unknown) {
    return this.record(actor, body, 'refund');
  }

  /** 收款和退款的规则几乎一样:当天的汇率、金额的小数位、收款账户、重复提交 */
  private async record(actor: Actor, body: unknown, type: 'receipt' | 'refund') {
    const { id, documentId } = parse(createInput, body);
    const input = type === 'receipt' ? { ...parse(receiptSchema, body), reason: '' } : { ...parse(refundSchema, body), remark: '' };
    const alreadyCreated = async (client: Db | Tx) => {
      const row = type === 'receipt' ? await client.salesReceipt.findUnique({ where: { id } }) : await client.salesRefund.findUnique({ where: { id } });
      if (row && (row.createdById !== actor.id || row.documentId !== documentId)) throw conflict();
      return row && serialize(row);
    };
    try {
      return await this.db.$transaction(async (tx) => {
        const { customerId } = await this.sales.find(tx, actor, 'orders', documentId);
        // 和作废订单、额度检查、同时登记的另一笔收款互斥
        await this.sales.lockCustomer(tx, customerId);
        const created = await alreadyCreated(tx);
        if (created) return created;
        await checkOpenDate(tx, input.date);
        return this.write(tx, actor, type, id, documentId, input);
      });
    } catch (e) {
      const row = isUniqueViolation(e) ? await alreadyCreated(this.db) : null;
      if (row) return row;
      throw e;
    }
  }

  /** 客户一笔钱付几张订单:每张各登记一笔收款,要么全部成功,要么都不登记 */
  async split(actor: Actor, body: unknown) {
    const { lines, customerId, amount, bankFee, ...input } = parse(receiptBatchSchema, body);
    const ids = lines.map((l) => l.id);
    const alreadyCreated = async (client: Db | Tx) => {
      const rows = await client.salesReceipt.findMany({ where: { id: { in: ids } } });
      if (rows.some((r) => r.createdById !== actor.id || r.documentId !== lines.find((l) => l.id === r.id)!.documentId)) throw conflict();
      if (rows.length > 0 && rows.length < ids.length) throw conflict();
      return rows.length > 0 && rows.map((r) => serialize(r));
    };
    try {
      return await this.db.$transaction(async (tx) => {
        const orders: Awaited<ReturnType<SalesService['find']>>[] = [];
        for (const l of lines) orders.push(await this.sales.find(tx, actor, 'orders', l.documentId));
        const wrong = orders.findIndex((o) => o.customerId !== customerId || o.currencyCode !== orders[0]!.currencyCode);
        if (wrong >= 0) throw fieldError(`lines.${wrong}.documentId`, 'receiptMixed');
        await this.sales.lockCustomer(tx, customerId);
        const created = await alreadyCreated(tx);
        if (created) return created;
        await checkOpenDate(tx, input.date);
        if (!hasScale(bankFee, orders[0]!.currencyDecimals)) throw fieldError('bankFee', 'scale');
        const createdAt = new Date();
        // 手续费按金额分摊。算累计再相减,加起来正好等于总数,也不会出现负数
        const feeUpTo = (sum: D) => new D(bankFee).times(sum).div(amount).toDecimalPlaces(orders[0]!.currencyDecimals);
        let sum = new D(0);
        const rows = [];
        for (const [i, l] of lines.entries()) {
          const before = feeUpTo(sum);
          sum = sum.plus(l.amount);
          const fee = feeUpTo(sum).minus(before).toFixed();
          try {
            rows.push(await this.write(tx, actor, 'receipt', l.id, l.documentId, { ...input, amount: l.amount, bankFee: fee, reason: '' }, createdAt));
          } catch (e) {
            if (e instanceof AppError && e.fields?.[0]?.path === 'amount') throw fieldError(`lines.${i}.amount`, e.fields[0].code);
            throw e;
          }
        }
        return rows;
      });
    } catch (e) {
      const rows = isUniqueViolation(e) ? await alreadyCreated(this.db) : false;
      if (rows) return rows;
      throw e;
    }
  }

  /** 登记一笔。调用前要先锁住客户、检查锁账日期 */
  private async write(
    tx: Tx,
    actor: Actor,
    type: 'receipt' | 'refund',
    id: string,
    documentId: string,
    input: { date: string; amount: string; bankFee: string; bankAccountId: string | null; reference: string; remark: string; reason: string },
    createdAt = new Date(),
  ) {
    const order = await this.sales.find(tx, actor, 'orders', documentId);
    if (!['EFFECTIVE', 'DONE'].includes(order.status)) throw new AppError(422, 'salesStatus');
    for (const field of ['amount', 'bankFee'] as const) {
      if (!hasScale(input[field], order.currencyDecimals)) throw fieldError(field, 'scale');
    }
    const received = (await receivedByOrder(tx, [documentId])).get(documentId) ?? new D(0);
    if (type === 'refund') {
      if (received.lessThan(input.amount)) throw fieldError('amount', 'refundTooMuch');
    } else {
      // 溢短装以内允许多收,再多就是录错了
      const most = order.total.times(order.tolerancePercent.div(100).plus(1));
      if (received.plus(input.amount).greaterThan(most)) throw fieldError('amount', 'receiptTooMuch');
    }
    const bank = input.bankAccountId ? await tx.companyBankAccount.findUnique({ where: { id: input.bankAccountId } }) : null;
    if (input.bankAccountId && !bank) throw fieldError('bankAccountId', 'reference');
    if (bank && !bank.active) throw fieldError('bankAccountId', 'referenceInactive');
    const { rate } = await this.sales.findRate(tx, order.currencyCode, order.baseCurrencyCode, input.date);
    if (rate === null) throw fieldError('date', 'rateMissing');
    const base = await tx.currency.findUniqueOrThrow({ where: { code: order.baseCurrencyCode } });
    const data = {
      id,
      documentId,
      date: new Date(`${input.date}T00:00:00Z`),
      currencyCode: order.currencyCode,
      amount: input.amount,
      bankFee: input.bankFee,
      baseCurrencyCode: order.baseCurrencyCode,
      rate,
      baseAmount: new D(input.amount).times(rate).toDecimalPlaces(base.decimals),
      bankAccountId: input.bankAccountId,
      bank: bank ? `${bank.code} ${bank.bankName}` : '',
      reference: input.reference,
      createdAt,
      createdById: actor.id,
      createdByName: actor.name,
    };
    const row =
      type === 'receipt'
        ? await tx.salesReceipt.create({ data: { ...data, remark: input.remark } })
        : await tx.salesRefund.create({ data: { ...data, reason: input.reason } });
    await writeAudit(tx, actor, {
      entity: 'orders',
      entityId: documentId,
      label: `${order.code} ${order.customerName}`,
      action: type === 'receipt' ? 'RECEIPT' : 'REFUND',
      changes: diff(null, this.describe(row)),
    });
    return serialize(row);
  }

  async void(actor: Actor, type: 'receipt' | 'refund', id: string, body: unknown) {
    if (!idField().safeParse(id).success) throw notFound();
    const { version, reason } = parse(voidInput, body);
    return this.db.$transaction(async (tx) => {
      const find = (): Promise<SalesReceipt | SalesRefund | null> =>
        type === 'receipt' ? tx.salesReceipt.findUnique({ where: { id } }) : tx.salesRefund.findUnique({ where: { id } });
      const row = await find();
      if (!row) throw notFound();
      const { customerId } = await this.sales.find(tx, actor, 'orders', row.documentId);
      await this.sales.lockCustomer(tx, customerId);
      const order = await this.sales.find(tx, actor, 'orders', row.documentId);
      await checkOpenDate(tx, dayOf(row.date));
      // 订单作废以后钱已经结清,不能只作废其中一笔
      if (order.status === 'VOID') throw new AppError(422, 'salesStatus');
      const data = { status: 'VOID', version: { increment: 1 }, voidReason: reason, voidedByName: actor.name, voidedAt: new Date() };
      const where = { id, version, status: 'VALID' };
      const { count } = type === 'receipt' ? await tx.salesReceipt.updateMany({ where, data }) : await tx.salesRefund.updateMany({ where, data });
      if (count === 0) throw conflict();
      if ((await receivedByOrder(tx, [order.id])).get(order.id)?.isNegative()) throw new AppError(422, 'receiptRefunded');
      await writeAudit(tx, actor, {
        entity: 'orders',
        entityId: order.id,
        label: `${order.code} ${order.customerName}`,
        action: type === 'receipt' ? 'RECEIPT_VOID' : 'REFUND_VOID',
        changes: { ...Object.fromEntries(Object.entries(diff(null, this.describe(row))).map(([k, [a, b]]) => [k, [b, a]])), note: [null, reason] },
      });
      return serialize((await find())!);
    });
  }

  /** 应收款:每张生效或完成的订单应收、已收、未收,以及各币种合计。take 给导出用:不分页,从头取这么多条 */
  async receivables(actor: Actor, query: unknown, take?: number) {
    const { page, pageSize, q, status, customerId, today } = parse(listQuery, query);
    const rows = Prisma.sql`SELECT * FROM (${await receivableRows(this.db, this.scope(actor), { customerId, q }, today)}) x WHERE ${{
      OPEN: Prisma.sql`outstanding > 0`,
      OVERDUE: Prisma.sql`overdue > 0`,
      DEPOSIT: Prisma.sql`received < deposit`,
      PAID: Prisma.sql`outstanding <= 0`,
      ALL: Prisma.sql`true`,
    }[status]}`;
    const [items, [count], totals] = await Promise.all([
      this.db.$queryRaw<Receivable[]>`
        SELECT ${RECEIVABLE_COLUMNS} FROM (${rows}) y
        ORDER BY "dueDate" NULLS LAST, "deliveryDate" NULLS LAST, code LIMIT ${take ?? pageSize} OFFSET ${take ? 0 : (page - 1) * pageSize}`,
      this.db.$queryRaw<{ total: number }[]>`SELECT count(*)::int AS total FROM (${rows}) y`,
      this.db.$queryRaw<{ currencyCode: string; outstanding: string; overdue: string }[]>`
        SELECT "currencyCode", trim_scale(sum(greatest(outstanding, 0)))::text AS outstanding, trim_scale(sum(overdue))::text AS overdue
        FROM (${rows}) y GROUP BY 1 ORDER BY sum(outstanding * rate) DESC`,
    ]);
    return { items, total: count!.total, totals };
  }

  private scope(actor: Actor) {
    return ownerScopeSql(actor, 'customer', Prisma.sql`u`);
  }

  /**
   * 还没收的钱,一笔一笔分开:定金(DEPOSIT)、已经出货按付款条件到期的(DUE)、还没出货按交期估计的(EXPECTED)。
   * 加起来等于应收款页面上的未收金额。收付款计划和账龄用它
   */
  async planned(actor: Actor, today: string, customerId?: string): Promise<PlannedMoney[]> {
    const rows = await this.db.$queryRaw<OpenOrder[]>`
      SELECT p.id, p.code, p."customerId", p."customerName", p."ownerName", p."customerRef", p."currencyCode", p.date::text, p."deliveryDate"::text, p.days, p.deposit, p.payable + p.replaced AS reach,
        p.received + p.credited + p.replaced AS covered, t.parts
      FROM (${await receivableRows(this.db, this.scope(actor), { customerId }, today)}) p
      LEFT JOIN LATERAL (
        SELECT json_agg(json_build_object('due', due::text, 'reached', reached::text) ORDER BY due, id) AS parts FROM (
          SELECT id, due, least(greatest(sum(amount) OVER w, round(p.deposit + (1 - p.share) * sum(amount) OVER w, p.decimals)), p.payable + p.replaced) AS reached
          FROM (${shippedOf(Prisma.sql`p`)}) z WINDOW w AS (ORDER BY due, id)
        ) y
      ) t ON true
      WHERE p.outstanding > 0 ORDER BY p.code`;
    return rows.flatMap((o) => {
      const { id, code, customerId, customerName, customerRef, ownerName, currencyCode } = o;
      const list: PlannedMoney[] = [];
      let from = new D(o.covered);
      const upTo = (reached: D | string, kind: PlannedMoney['kind'], date: string) => {
        const amount = new D(reached).minus(from);
        if (!amount.greaterThan(0)) return;
        list.push({ id, code, partyId: customerId, party: customerName, customerRef, ownerName, currencyCode, kind, date, amount });
        from = new D(reached);
      };
      for (const p of o.parts ?? []) upTo(p.reached, 'DUE', p.due);
      if (!o.parts) upTo(o.deposit, 'DEPOSIT', o.date);
      // 交期已经过了还没出的,按今天出货估计
      upTo(o.reach, 'EXPECTED', addDays(o.deliveryDate && o.deliveryDate > today ? o.deliveryDate : today, o.days));
      return list;
    });
  }


  /** 一个客户过期没付的每一笔 */
  async overdue(actor: Actor, customerId: string, today: string) {
    if (!idField().safeParse(customerId).success) throw notFound();
    const customer = await this.db.customer.findFirst({ where: { AND: [{ id: customerId }, ownerScope(actor, 'customer')] }, select: { name: true, contacts: true } });
    if (!customer) throw notFound();
    const { nameZh, nameEn } = await this.db.company.findUniqueOrThrow({ where: { id: 1 } });
    const digits = new Map((await this.db.currency.findMany({ select: { code: true, decimals: true } })).map((c) => [c.code, c.decimals]));
    const rows = (await this.planned(actor, today, customerId)).filter((r) => r.kind === 'DUE' && r.date < today).sort((a, b) => a.date.localeCompare(b.date) || a.code.localeCompare(b.code));
    return {
      customerName: customer.name,
      contactName: (customer.contacts as { name?: string }[])[0]?.name ?? '',
      company: nameEn || nameZh,
      items: rows.map((r) => ({ code: r.code, customerRef: r.customerRef, date: r.date, currencyCode: r.currencyCode, amount: r.amount.toFixed(digits.get(r.currencyCode)) })),
      totals: [...new Set(rows.map((r) => r.currencyCode))].map((currencyCode) => ({
        currencyCode,
        amount: sum(rows.filter((r) => r.currencyCode === currencyCode).map((r) => r.amount)).toFixed(digits.get(currencyCode)),
      })),
    };
  }


  /** 客户资料上显示的:各币种还没收多少,信用额度占用多少 */
  async balance(actor: Actor, customerId: string) {
    if (!idField().safeParse(customerId).success) throw notFound();
    const customer = await this.db.customer.findFirst({
      where: { AND: [{ id: customerId }, ownerScope(actor, 'customer')] },
      select: { id: true, currencyCode: true, holdReason: true },
    });
    if (!customer) throw notFound();
    const [{ totals }, credit, habit] = await Promise.all([
      this.receivables(actor, { customerId, pageSize: 1 }),
      this.sales.customerCredit(customer),
      paymentHabit(this.db, customerId, dayOf(new Date())!),
    ]);
    return { totals, credit, habit, hold: customer.holdReason };
  }

  /** 给客户的对账单:一段时间里的订单和收款,每种币种一本账,接着之前的余额往下算 */
  async statement(actor: Actor, customerId: string, query: unknown) {
    if (!idField().safeParse(customerId).success) throw notFound();
    const { from, to } = parse(statementQuery, query);
    const customer = await this.db.customer.findFirst({
      where: { AND: [{ id: customerId }, ownerScope(actor, 'customer')] },
      select: { code: true, name: true, country: true, contacts: true },
    });
    if (!customer) throw notFound();
    const company = await this.db.company.findUniqueOrThrow({ where: { id: 1 } });
    const { nameZh, nameEn, addressZh, addressEn, phone, email, logoId } = company;
    const until = { lte: new Date(`${to}T00:00:00Z`) };
    const order = { kind: 'ORDER', status: { in: ['EFFECTIVE', 'DONE'] }, customerId };
    const [orders, receipts, refunds, credits, billed] = await Promise.all([
      this.db.salesDocument.findMany({
        where: { ...order, date: until },
        select: { code: true, customerRef: true, date: true, total: true, currencyCode: true, currencyDecimals: true },
      }),
      this.db.salesReceipt.findMany({
        where: { status: 'VALID', date: until, document: order },
        select: { date: true, amount: true, reference: true, currencyCode: true, document: { select: { code: true, customerRef: true, currencyDecimals: true } } },
      }),
      this.db.salesRefund.findMany({
        where: { status: 'VALID', date: until, document: order },
        select: { date: true, amount: true, reference: true, currencyCode: true, document: { select: { code: true, customerRef: true, currencyDecimals: true } } },
      }),
      this.db.customerReturnLine.findMany({
        where: { return: { ...creditWhere.return, customerId, doneOn: until }, credit: { gt: 0 } },
        select: { credit: true, orderCode: true, customerRef: true, return: { select: { code: true, doneOn: true, currencyCode: true, currencyDecimals: true } } },
      }),
      // 实际出货的发票和订单金额不一样的(溢短装、另加的运费),补一行差额
      this.db.$queryRaw<{ code: string; shippedOn: Date; adjust: D }[]>`
        SELECT code, "shippedOn", payable - total AS adjust FROM (${await receivableRows(this.db, this.scope(actor), { customerId }, to)}) y
        WHERE payable <> total AND "shippedOn" <= ${to}::date AND date <= ${to}::date`,
    ]);
    const turn = (e: { debit: D | null; refund: boolean }) => (e.refund ? 2 : e.debit === null ? 1 : 0);
    const entries = [
      ...orders.map((o) => ({ ...o, reference: '', debit: o.total, credit: null, refund: false })),
      ...billed.map((b) => ({ ...orders.find((o) => o.code === b.code)!, date: b.shippedOn, reference: 'Adjusted to invoiced amount', debit: b.adjust, credit: null, refund: false })),
      ...receipts.map(({ document, amount, ...r }) => ({ ...r, ...document, debit: null, credit: amount, refund: false })),
      ...refunds.map(({ document, amount, ...r }) => ({ ...r, ...document, reference: `Refund ${r.reference}`.trim(), debit: amount, credit: null, refund: true })),
      ...credits.map(({ credit, orderCode, customerRef, return: r }) => ({
        date: r.doneOn!, code: orderCode, customerRef, reference: `Credit note ${r.code}`,
        currencyCode: r.currencyCode, currencyDecimals: r.currencyDecimals, debit: null, credit, refund: false,
      })),
      // 同一天先列订单,再列收款,最后是退款
    ].sort((a, b) => a.date.getTime() - b.date.getTime() || turn(a) - turn(b) || a.code.localeCompare(b.code));
    const accounts = [...new Set(entries.map((e) => e.currencyCode))].sort().map((currencyCode) => {
      const own = entries.filter((e) => e.currencyCode === currencyCode);
      const change = (list: typeof own) => list.reduce((s, e) => s.plus(e.debit ?? 0).minus(e.credit ?? 0), new D(0));
      const opening = change(own.filter((e) => dayOf(e.date) < from));
      const inside = own.filter((e) => dayOf(e.date) >= from);
      let balance = opening;
      return {
        currencyCode,
        decimals: own[0]!.currencyDecimals,
        opening: opening.toFixed(),
        ordered: inside.reduce((s, e) => s.plus(e.refund ? 0 : (e.debit ?? 0)), new D(0)).toFixed(),
        // 退掉的钱不算收到
        received: inside.reduce((s, e) => s.plus(e.credit ?? 0).minus(e.refund ? e.debit! : 0), new D(0)).toFixed(),
        rows: inside.map((e) => {
          balance = balance.plus(e.debit ?? 0).minus(e.credit ?? 0);
          return {
            date: dayOf(e.date),
            code: e.code,
            customerRef: e.customerRef,
            reference: e.reference,
            // 差额是负数时写在贷方
            debit: e.debit?.isNegative() ? null : (e.debit?.toFixed() ?? null),
            credit: e.debit?.isNegative() ? e.debit.negated().toFixed() : (e.credit?.toFixed() ?? null),
            balance: balance.toFixed(),
          };
        }),
        closing: balance.toFixed(),
      };
    });
    return {
      customer,
      seller: { nameZh, nameEn, addressZh, addressEn, phone, email, logoId: logoId ?? '' },
      // 这段时间没有往来、余额也是 0 的币种不用列
      accounts: accounts.filter((a) => a.rows.length || a.opening !== '0'),
    };
  }

  private describe(r: SalesReceipt | SalesRefund) {
    return {
      date: dayOf(r.date),
      amount: `${r.amount.toFixed()} ${r.currencyCode}`,
      bankFee: r.bankFee.isZero() ? '' : `${r.bankFee.toFixed()} ${r.currencyCode}`,
      bankAccountId: r.bank,
      reference: r.reference,
      ...('remark' in r ? { remark: r.remark } : { reason: r.reason }),
    };
  }
}

@Controller('sales-receipts')
export class ReceiptsController {
  constructor(
    private readonly receipts: ReceiptsService,
    private readonly db: Db,
  ) {}

  @Need('order.view')
  @Get()
  list(@CurrentActor() actor: Actor, @Query() query: unknown) {
    return this.receipts.receivables(actor, query);
  }

  @Need('order.view')
  @Get('statement/:id')
  statement(@CurrentActor() actor: Actor, @Param('id') id: string, @Query() query: unknown) {
    return this.receipts.statement(actor, id, query);
  }

  /** 客户账龄。业务员只看到自己的客户 */
  @Need('order.view')
  @Get('aging')
  async aging(@CurrentActor() actor: Actor) {
    const today = dayOf(new Date());
    return agingOf(this.db, await this.receipts.planned(actor, today), today);
  }

  /** 一个客户过期没付的,写催款邮件用 */
  @Need('order.view')
  @Get('overdue/:id')
  async overdue(@CurrentActor() actor: Actor, @Param('id') id: string) {
    const today = dayOf(new Date());
    return this.receipts.overdue(actor, id, today);
  }


  @Need('order.view', 'customer.view')
  @Get('balance/:id')
  balance(@CurrentActor() actor: Actor, @Param('id') id: string) {
    return this.receipts.balance(actor, id);
  }

  @Need('order.view')
  @Get('order/:id')
  ofOrder(@CurrentActor() actor: Actor, @Param('id') id: string) {
    return this.receipts.ofOrder(actor, id);
  }

  @Need('order.receipt')
  @Post()
  create(@CurrentActor() actor: Actor, @Body() body: unknown) {
    return this.receipts.create(actor, body);
  }

  @Need('order.receipt')
  @Post('split')
  split(@CurrentActor() actor: Actor, @Body() body: unknown) {
    return this.receipts.split(actor, body);
  }

  @Need('order.receipt')
  @Post('refunds')
  refund(@CurrentActor() actor: Actor, @Body() body: unknown) {
    return this.receipts.refund(actor, body);
  }

  @Need('order.receipt')
  @Post('refunds/:id/void')
  @HttpCode(200)
  voidRefund(@CurrentActor() actor: Actor, @Param('id') id: string, @Body() body: unknown) {
    return this.receipts.void(actor, 'refund', id, body);
  }

  @Need('order.receipt')
  @Post(':id/void')
  @HttpCode(200)
  void(@CurrentActor() actor: Actor, @Param('id') id: string, @Body() body: unknown) {
    return this.receipts.void(actor, 'receipt', id, body);
  }
}
