import { Body, Controller, Get, HttpCode, Injectable, Param, Post, Query } from '@nestjs/common';
import { can, day, fitsAmount, hasScale, id as idField, PAYABLE_FILTERS, paymentSchema, voidSchema } from '@erp/shared';
import { z } from 'zod';
import { toAuditEntry, writeAudit, type Actor } from '../audit.js';
import { CurrentActor, Need } from '../auth/auth.guard.js';
import { Db, type Tx } from '../db.js';
import { D, dayOf, sum, toDate } from '../decimal.js';
import { AppError, conflict, fieldError, isUniqueViolation, notFound, parse } from '../errors.js';
import type { Prisma } from '../generated/prisma/client.js';
import { nextCode } from '../numbering.js';
import { findRate } from '../rates.js';
import { checkOpenDate } from '../stock/ledger.js';
import { lockBaseCurrency } from '../system/company.js';
import { payableExpenses, payableOrders } from './payables.js';
import { releaseRequest, requestedFor, useRequest } from './requests.js';
import { supplierStatement } from './statement.js';

// 应付和付款。规则见 docs/finance.md

const newIdInput = z.object({ id: idField() });
const paging = {
  page: z.coerce.number().int().min(1).max(1_000_000).default(1),
  pageSize: z.coerce.number().int().min(1).max(100).default(20),
  q: z.string().trim().max(100).default(''),
};
const payableQuery = z.object({ ...paging, status: z.enum(PAYABLE_FILTERS).default('OWED'), supplierId: idField().optional() });
const listQuery = z.object({
  ...paging,
  status: z.enum(['VOID', 'all']).optional(),
  supplierId: idField().optional(),
  purchaseOrderId: idField().optional(),
  expenseId: idField().optional(),
  from: day().optional(),
  to: day().optional(),
});
type Full = Prisma.PaymentGetPayload<{ include: { lines: true } }>;

const serialize = (p: Full) => ({
  id: p.id,
  code: p.code,
  status: p.status,
  date: dayOf(p.date),
  supplierId: p.supplierId,
  payeeName: p.payeeName,
  currencyCode: p.currencyCode,
  amount: p.amount.toFixed(),
  bankFee: p.bankFee.toFixed(),
  baseCurrencyCode: p.baseCurrencyCode,
  rate: p.rate.toFixed(),
  baseAmount: p.baseAmount.toFixed(),
  bank: p.bank,
  reference: p.reference,
  remark: p.remark,
  version: p.version,
  createdByName: p.createdByName,
  createdAt: p.createdAt,
  voidReason: p.voidReason,
  voidedByName: p.voidedByName,
  voidedAt: p.voidedAt,
  lines: p.lines.map((l) => ({ id: String(l.id), code: l.code, purchaseOrderId: l.purchaseOrderId, expenseId: l.expenseId, amount: l.amount.toFixed() })),
});

@Injectable()
export class PaymentsService {
  constructor(private readonly db: Db) {}

  /** 应付:采购单和费用放在一起,按到期日排。take 给导出用 */
  async payables(actor: Actor, query: unknown, take?: number) {
    const { page, pageSize, q, status, supplierId } = parse(payableQuery, query);
    const today = new Date().toISOString().slice(0, 10);
    const open = status === 'OWED' || status === 'OVERDUE';
    const all = [...(await payableOrders(this.db, { open })), ...(can(actor.permissions, 'expense.view') ? await payableExpenses(this.db, { open }) : [])];
    const word = q.toLowerCase();
    const matched = all
      .filter((p) => !supplierId || p.supplierId === supplierId)
      .filter((p) => !word || [p.code, p.payeeName, p.note].some((v) => v.toLowerCase().includes(word)))
      .filter((p) =>
        status === 'OWED'
          ? !p.owed.isZero()
          : status === 'OVERDUE'
            ? !p.owed.isZero() && p.dueDate! < today
            : status === 'PREPAID'
              ? !p.prepaid.isZero()
              : true,
      )
      .sort((a, b) => (a.dueDate ?? '9999').localeCompare(b.dueDate ?? '9999') || b.date.localeCompare(a.date) || b.code.localeCompare(a.code));
    const currencies = [...new Set(matched.map((p) => p.currencyCode))].sort();
    const shown = take ? matched.slice(0, take) : matched.slice((page - 1) * pageSize, page * pageSize);
    const requested = await requestedFor(this.db, shown.map((p) => p.id));
    return {
      items: shown.map((p) => ({
        ...p,
        /** 还没付的申请 */
        requests: requested.get(p.id) ?? [],
        total: p.total.toFixed(),
        received: p.received.toFixed(),
        deposit: p.deposit.toFixed(),
        paid: p.paid.toFixed(),
        owed: p.owed.toFixed(),
        prepaid: p.prepaid.toFixed(),
        /** 还能付多少:不超过单据总额 */
        most: D.max(D.max(p.total, p.received).minus(p.paid), 0).toFixed(),
        overdue: !p.owed.isZero() && p.dueDate! < today,
      })),
      total: matched.length,
      totals: currencies.map((currencyCode) => {
        const rows = matched.filter((p) => p.currencyCode === currencyCode);
        return {
          currencyCode,
          owed: sum(rows.map((p) => p.owed)).toFixed(),
          overdue: sum(rows.filter((p) => p.dueDate !== null && p.dueDate < today).map((p) => p.owed)).toFixed(),
          prepaid: sum(rows.map((p) => p.prepaid)).toFixed(),
        };
      }),
    };
  }

  statement(actor: Actor, supplierId: string, query: unknown) {
    return supplierStatement(this.db, actor, supplierId, query);
  }

  /** take 给导出用:不分页,从头取这么多条 */
  async list(query: unknown, take?: number) {
    const { page, pageSize, q, status, supplierId, purchaseOrderId, expenseId, from, to } = parse(listQuery, query);
    const contains = { contains: q, mode: 'insensitive' as const };
    const target = purchaseOrderId ? { purchaseOrderId } : expenseId ? { expenseId } : null;
    const where: Prisma.PaymentWhereInput = {
      ...(status === 'all' ? {} : { status: status ?? 'VALID' }),
      supplierId,
      ...(target && { lines: { some: target } }),
      ...((from || to) && { date: { ...(from && { gte: toDate(from) }), ...(to && { lte: toDate(to) }) } }),
      ...(q && {
        OR: [{ code: contains }, { payeeName: contains }, { reference: contains }, { remark: contains }, { lines: { some: { code: contains } } }],
      }),
    };
    const [rows, total] = await Promise.all([
      this.db.payment.findMany({
        where,
        include: { lines: { orderBy: { id: 'asc' } } },
        orderBy: [{ date: 'desc' }, { code: 'desc' }],
        skip: take ? 0 : (page - 1) * pageSize,
        take: take ?? pageSize,
      }),
      this.db.payment.count({ where }),
    ]);
    return { items: rows.map(serialize), total };
  }

  async get(id: string) {
    return serialize(await this.find(this.db, id));
  }

  async history(id: string) {
    await this.find(this.db, id);
    const rows = await this.db.auditLog.findMany({ where: { entity: 'payments', entityId: id }, orderBy: { id: 'desc' }, take: 50 });
    return rows.map(toAuditEntry);
  }

  banks() {
    return this.db.companyBankAccount.findMany({
      select: { id: true, code: true, bankName: true, currencyCode: true, active: true },
      orderBy: { code: 'asc' },
    });
  }

  async create(actor: Actor, body: unknown) {
    const { id } = parse(newIdInput, body);
    const input = parse(paymentSchema, body);
    const existing = async () => {
      const row = await this.db.payment.findUnique({ where: { id }, include: { lines: true } });
      if (row && row.createdById !== actor.id) throw conflict();
      return row && serialize(row);
    };
    const created = await existing();
    if (created) return created;
    try {
      return await this.db.$transaction(async (tx) => {
        await checkOpenDate(tx, input.date);
        await lockBaseCurrency(tx);
        const orderIds = input.lines.flatMap((l) => l.purchaseOrderId ?? []);
        const expenseIds = input.lines.flatMap((l) => l.expenseId ?? []);
        // 同一张单同时付两次时,一个一个来
        await tx.$queryRaw`SELECT id FROM "PurchaseOrder" WHERE id = ANY(${orderIds}::uuid[]) ORDER BY id FOR UPDATE`;
        await tx.$queryRaw`SELECT id FROM "Expense" WHERE id = ANY(${expenseIds}::uuid[]) ORDER BY id FOR UPDATE`;
        const targets = [...(await payableOrders(tx, { ids: orderIds })), ...(await payableExpenses(tx, { ids: expenseIds }))];
        const company = await tx.company.findUniqueOrThrow({ where: { id: 1 }, include: { baseCurrency: true } });
        const currency = await tx.currency.findUnique({ where: { code: input.currencyCode } });
        if (!currency) throw fieldError('currencyCode', 'reference');
        const supplier = input.supplierId ? await tx.supplier.findUnique({ where: { id: input.supplierId } }) : null;
        if (input.supplierId && !supplier) throw fieldError('supplierId', 'reference');
        const payeeName = supplier?.name ?? input.payeeName;
        const lines = input.lines.map((l, i) => {
          const target = targets.find((x) => x.id === (l.purchaseOrderId ?? l.expenseId));
          const same = target && target.currencyCode === input.currencyCode && target.supplierId === input.supplierId && (supplier || target.payeeName === payeeName);
          if (!same) throw fieldError(`lines.${i}.amount`, 'paymentTarget');
          if (!hasScale(l.amount, currency.decimals)) throw fieldError(`lines.${i}.amount`, 'scale');
          if (target.paid.plus(l.amount).greaterThan(D.max(target.total, target.received))) throw fieldError(`lines.${i}.amount`, 'overPaid');
          return { ...l, code: target.code };
        });
        if (!hasScale(input.bankFee, currency.decimals)) throw fieldError('bankFee', 'scale');
        const rate = input.currencyCode === company.baseCurrencyCode ? '1' : (input.rate ?? (await findRate(tx, input.currencyCode, company.baseCurrencyCode, input.date)).rate);
        if (rate === null) throw fieldError('rate', 'rateMissing');
        const amount = sum(lines.map((l) => l.amount));
        const baseAmount = amount.times(rate).toDecimalPlaces(company.baseCurrency.decimals);
        if (![amount, baseAmount].every((v) => fitsAmount(v.toFixed()))) throw new AppError(422, 'salesTooLarge');
        const account = input.bankAccountId ? await tx.companyBankAccount.findUnique({ where: { id: input.bankAccountId } }) : null;
        if (input.bankAccountId && !account) throw fieldError('bankAccountId', 'reference');
        const code = await nextCode(tx, 'PY', input.date);
        const row = await tx.payment.create({
          data: {
            id,
            code,
            date: toDate(input.date),
            supplierId: input.supplierId,
            payeeName,
            currencyCode: input.currencyCode,
            amount,
            bankFee: input.bankFee,
            baseCurrencyCode: company.baseCurrencyCode,
            rate,
            baseAmount,
            bankAccountId: input.bankAccountId,
            bank: account ? `${account.code} ${account.bankName}` : '',
            reference: input.reference,
            remark: input.remark,
            createdById: actor.id,
            createdByName: actor.name,
            lines: { create: lines.map(({ purchaseOrderId, expenseId, amount, code }) => ({ purchaseOrderId, expenseId, amount, code })) },
          },
          include: { lines: true },
        });
        if (input.requestId) await useRequest(tx, actor, input.requestId, { id, code, lines: lines.map((l) => ({ id: (l.purchaseOrderId ?? l.expenseId)!, amount: l.amount })) });
        await writeAudit(tx, actor, {
          entity: 'payments',
          entityId: id,
          label: `${code} ${payeeName}`,
          action: 'CREATE',
          changes: {
            date: [null, input.date],
            items: [null, lines.map((l) => `${l.code}: ${l.amount}`)],
            amount: [null, `${amount.toFixed()} ${input.currencyCode}`],
            ...(input.bankFee !== '0' && { bankFee: [null, input.bankFee] }),
            rate: [null, rate],
            ...(row.bank && { bankAccountId: [null, row.bank] }),
            ...(input.reference && { reference: [null, input.reference] }),
            ...(input.remark && { remark: [null, input.remark] }),
          },
        });
        return serialize(row);
      });
    } catch (e) {
      const row = isUniqueViolation(e) || e instanceof AppError ? await existing() : null;
      if (row) return row;
      throw e;
    }
  }

  async void(actor: Actor, id: string, body: unknown) {
    const { version, reason } = parse(voidSchema, body);
    return this.db.$transaction(async (tx) => {
      const before = await this.find(tx, id);
      if (before.status === 'VOID') throw new AppError(422, 'salesStatus');
      await checkOpenDate(tx, dayOf(before.date)!, 'reason');
      const { count } = await tx.payment.updateMany({
        where: { id, version, status: 'VALID' },
        data: { status: 'VOID', version: { increment: 1 }, voidReason: reason, voidedByName: actor.name, voidedAt: new Date() },
      });
      if (count === 0) throw conflict();
      await writeAudit(tx, actor, { entity: 'payments', entityId: id, label: `${before.code} ${before.payeeName}`, action: 'VOID', changes: { reason: [null, reason] } });
      await releaseRequest(tx, actor, before);
      return serialize(await this.find(tx, id));
    });
  }

  private async find(client: Db | Tx, id: string): Promise<Full> {
    if (!idField().safeParse(id).success) throw notFound();
    const row = await client.payment.findUnique({ where: { id }, include: { lines: { orderBy: { id: 'asc' } } } });
    if (!row) throw notFound();
    return row;
  }
}

@Controller('finance')
export class PaymentsController {
  constructor(private readonly payments: PaymentsService) {}

  @Need('payment.view')
  @Get('payables')
  payables(@CurrentActor() actor: Actor, @Query() query: unknown) {
    return this.payments.payables(actor, query);
  }

  @Need('payment.view')
  @Get('statement/:supplierId')
  statement(@CurrentActor() actor: Actor, @Param('supplierId') supplierId: string, @Query() query: unknown) {
    return this.payments.statement(actor, supplierId, query);
  }

  @Need('payment.view')
  @Get('payments')
  list(@Query() query: unknown) {
    return this.payments.list(query);
  }

  @Need('payment.edit')
  @Get('options/banks')
  banks() {
    return this.payments.banks();
  }

  @Need('payment.view')
  @Get('payments/:id')
  get(@Param('id') id: string) {
    return this.payments.get(id);
  }

  @Need('payment.view')
  @Get('payments/:id/history')
  history(@Param('id') id: string) {
    return this.payments.history(id);
  }

  @Need('payment.edit')
  @Post('payments')
  create(@CurrentActor() actor: Actor, @Body() body: unknown) {
    return this.payments.create(actor, body);
  }

  @Need('payment.edit')
  @Post('payments/:id/void')
  @HttpCode(200)
  void(@CurrentActor() actor: Actor, @Param('id') id: string, @Body() body: unknown) {
    return this.payments.void(actor, id, body);
  }
}
