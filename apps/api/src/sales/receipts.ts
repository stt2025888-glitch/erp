import { Body, Controller, Get, HttpCode, Injectable, Param, Post, Query } from '@nestjs/common';
import { day, hasScale, id as idField, RECEIVABLE_FILTERS, receiptSchema, refundSchema, text } from '@erp/shared';
import { z } from 'zod';
import { diff, writeAudit, type Actor } from '../audit.js';
import { CurrentActor, Need } from '../auth/auth.guard.js';
import { ownerScope, ownerScopeSql } from '../auth/scope.js';
import { Db, type Tx } from '../db.js';
import { AppError, conflict, fieldError, isUniqueViolation, notFound, parse } from '../errors.js';
import { Prisma, type SalesReceipt, type SalesRefund } from '../generated/prisma/client.js';
import { checkOpenDate } from '../stock/ledger.js';
import { receivedByOrder } from './follow.js';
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

interface Receivable {
  id: string;
  code: string;
  status: string;
  date: string;
  deliveryDate: string | null;
  customerName: string;
  ownerName: string;
  currencyCode: string;
  total: string;
  deposit: string;
  received: string;
  /** 退货和扣款 */
  credited: string;
  outstanding: string;
  lastDate: string | null;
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
    const valid = (list: (SalesReceipt | SalesRefund)[]) => list.filter((r) => r.status === 'VALID').reduce((s, r) => s.plus(r.amount), new D(0));
    const refunded = valid(refunds);
    /** 已经扣掉退款 */
    const received = valid(items).minus(refunded);
    // 客户退货和扣款直接减少应收。补发的那部分会重新开发票,所以不减
    const credits = await this.db.customerReturnLine.groupBy({ by: ['orderId'], where: { ...creditWhere, orderId }, _sum: { credit: true } });
    const credited = credits[0]?._sum.credit ?? new D(0);
    const percent = (order.paymentTerm as { depositPercent?: string } | null)?.depositPercent ?? '0';
    return {
      currencyCode: order.currencyCode,
      total: order.total.toFixed(),
      depositPercent: percent,
      deposit: order.total.times(percent).div(100).toDecimalPlaces(order.currencyDecimals).toFixed(),
      received: received.toFixed(),
      refunded: refunded.toFixed(),
      credited: credited.toFixed(),
      outstanding: order.total.minus(received).minus(credited).toFixed(),
      items: items.map((r) => serialize(r)),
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
      });
    } catch (e) {
      const row = isUniqueViolation(e) ? await alreadyCreated(this.db) : null;
      if (row) return row;
      throw e;
    }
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

  /** 应收款:每张生效或完成的订单应收、已收、未收,以及各币种合计 */
  /** take 给导出用:不分页,从头取这么多条 */
  async receivables(actor: Actor, query: unknown, take?: number) {
    const { page, pageSize, q, status, customerId } = parse(listQuery, query);
    const like = `%${q.replace(/[\\%_]/g, '\\$&')}%`;
    const rows = Prisma.sql`
      SELECT * FROM (
        SELECT d.id, d.code, d.status, d.date, d."deliveryDate", d."customerName", u.name AS "ownerName", d."currencyCode",
               d.total, d.rate, coalesce(r.received, 0) AS received, coalesce(k.credited, 0) AS credited,
               d.total - coalesce(r.received, 0) - coalesce(k.credited, 0) AS outstanding, r."lastDate",
               round(d.total * coalesce((d."paymentTerm"->>'depositPercent')::numeric, 0) / 100, d."currencyDecimals") AS deposit
        FROM "SalesDocument" d
        JOIN "Customer" c ON c.id = d."customerId"
        JOIN "User" u ON u.id = c."ownerId"
        LEFT JOIN (
          SELECT "documentId", sum(amount) AS received, max(date) FILTER (WHERE amount > 0) AS "lastDate" FROM (
            SELECT "documentId", amount, date FROM "SalesReceipt" WHERE status = 'VALID'
            UNION ALL SELECT "documentId", -amount, date FROM "SalesRefund" WHERE status = 'VALID'
          ) m GROUP BY 1
        ) r ON r."documentId" = d.id
        LEFT JOIN (
          SELECT l."orderId", sum(l.credit) AS credited FROM "CustomerReturnLine" l JOIN "CustomerReturn" p ON p.id = l."returnId"
          WHERE p.status = 'DONE' AND NOT p.replace GROUP BY 1
        ) k ON k."orderId" = d.id
        WHERE d.kind = 'ORDER' AND d.status IN ('EFFECTIVE', 'DONE') AND ${ownerScopeSql(actor, 'customer', Prisma.sql`u`)}
          ${customerId ? Prisma.sql`AND d."customerId" = ${customerId}::uuid` : Prisma.empty}
          ${q ? Prisma.sql`AND (d.code ILIKE ${like} OR d."customerName" ILIKE ${like} OR d."customerCode" ILIKE ${like} OR d."customerRef" ILIKE ${like})` : Prisma.empty}
      ) x WHERE ${{
        OPEN: Prisma.sql`outstanding > 0`,
        DEPOSIT: Prisma.sql`received < deposit`,
        PAID: Prisma.sql`outstanding <= 0`,
        ALL: Prisma.sql`true`,
      }[status]}`;
    const [items, [count], totals] = await Promise.all([
      this.db.$queryRaw<Receivable[]>`
        SELECT id, code, status, date::text, "deliveryDate"::text, "customerName", "ownerName", "currencyCode", "lastDate"::text,
               trim_scale(total)::text AS total, trim_scale(deposit)::text AS deposit,
               trim_scale(received)::text AS received, trim_scale(credited)::text AS credited, trim_scale(outstanding)::text AS outstanding
        FROM (${rows}) y ORDER BY "deliveryDate" NULLS LAST, code LIMIT ${take ?? pageSize} OFFSET ${take ? 0 : (page - 1) * pageSize}`,
      this.db.$queryRaw<{ total: number }[]>`SELECT count(*)::int AS total FROM (${rows}) y`,
      this.db.$queryRaw<{ currencyCode: string; outstanding: string }[]>`
        SELECT "currencyCode", trim_scale(sum(greatest(outstanding, 0)))::text AS outstanding FROM (${rows}) y GROUP BY 1 ORDER BY sum(outstanding * rate) DESC`,
    ]);
    return { items, total: count!.total, totals };
  }

  /** 客户资料上显示的:各币种还没收多少,信用额度占用多少 */
  async balance(actor: Actor, customerId: string) {
    if (!idField().safeParse(customerId).success) throw notFound();
    const customer = await this.db.customer.findFirst({
      where: { AND: [{ id: customerId }, ownerScope(actor, 'customer')] },
      select: { id: true, currencyCode: true },
    });
    if (!customer) throw notFound();
    const [{ totals }, credit] = await Promise.all([
      this.receivables(actor, { customerId, pageSize: 1 }),
      this.sales.customerCredit(customer),
    ]);
    return { totals, credit };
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
    const [orders, receipts, refunds, credits] = await Promise.all([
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
    ]);
    const turn = (e: { debit: D | null; refund: boolean }) => (e.refund ? 2 : e.debit === null ? 1 : 0);
    const entries = [
      ...orders.map((o) => ({ ...o, reference: '', debit: o.total, credit: null, refund: false })),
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
            debit: e.debit?.toFixed() ?? null,
            credit: e.credit?.toFixed() ?? null,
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
  constructor(private readonly receipts: ReceiptsService) {}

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
