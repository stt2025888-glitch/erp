import { Body, Controller, Get, HttpCode, Injectable, Param, Patch, Post, Query } from '@nestjs/common';
import { can, EXPENSE_CLAIM_STATUSES, expenseClaimActionSchema, expenseClaimSchema, fitsAmount, hasScale, id as idField, type ExpenseClaimInput } from '@erp/shared';
import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import { diff, toAuditEntry, writeAudit, type Actor, type Changes } from '../audit.js';
import { CurrentActor, Need } from '../auth/auth.guard.js';
import { ownerScope } from '../auth/scope.js';
import { Db, type Tx } from '../db.js';
import { dayOf, sum, toDate } from '../decimal.js';
import { AppError, conflict, fieldError, forbidden, isUniqueViolation, notFound, parse } from '../errors.js';
import type { Prisma } from '../generated/prisma/client.js';
import { nextCode } from '../numbering.js';
import { ExpensesService } from './expenses.js';

// 报销:谁垫的钱谁填,老板批准,批准后每一行生成一笔费用,财务付款。规则见 docs/finance.md

const newIdInput = z.object({ id: idField() });
const versionInput = z.object({ version: z.number().int().min(1) });
const listQuery = z.object({
  page: z.coerce.number().int().min(1).max(1_000_000).default(1),
  pageSize: z.coerce.number().int().min(1).max(100).default(20),
  q: z.string().trim().max(100).default(''),
  /** RETURNED 是被退回、还没重新交的;UNPAID 是批准了还没付清的 */
  status: z.enum([...EXPENSE_CLAIM_STATUSES, 'RETURNED', 'UNPAID', 'all']).optional(),
  mine: z.stringbool().optional(),
});
const optionQuery = z.object({ q: z.string().trim().max(100).default(''), id: idField().optional() });
const full = {
  lines: { orderBy: { no: 'asc' }, include: { expense: { select: { id: true, code: true, status: true, payments: { where: { payment: { status: 'VALID' } }, select: { amount: true } } } } } },
} as const satisfies Prisma.ExpenseClaimInclude;
type Full = Prisma.ExpenseClaimGetPayload<{ include: typeof full }>;

const paidOf = (c: Full) => sum(c.lines.flatMap((l) => l.expense?.payments.map((p) => p.amount) ?? []));
const head = (c: Full) => ({
  id: c.id, code: c.code, status: c.status, version: c.version, date: dayOf(c.date), personId: c.personId, personName: c.personName, currencyCode: c.currencyCode, amount: c.amount.toFixed(), paid: paidOf(c).toFixed(), reason: c.reason,
});
const serialize = (c: Full) => ({
  ...head(c),
  payeeAccount: c.payeeAccount,
  remark: c.remark,
  reviewedByName: c.reviewedByName,
  reviewedAt: c.reviewedAt,
  createdAt: c.createdAt,
  lines: c.lines.map((l) => ({
    id: l.id, date: dayOf(l.date), type: l.type, description: l.description, amount: l.amount.toFixed(), orderId: l.orderId, orderCode: l.orderCode, expense: l.expense && { id: l.expense.id, code: l.expense.code, status: l.expense.status },
  })),
});
/** 操作记录里写的内容 */
const describe = (c: { date: string; currencyCode: string; payeeAccount: string; remark: string; lines: { date: string; type: string; description: string; amount: string; orderCode: string }[] }) => ({
  date: c.date,
  currencyCode: c.currencyCode,
  payeeAccount: c.payeeAccount,
  remark: c.remark,
  items: c.lines.map((l) => [l.date, l.description, l.orderCode, l.amount].filter(Boolean).join(' ')),
});

@Injectable()
export class ClaimsService {
  constructor(
    private readonly db: Db,
    private readonly expenses: ExpensesService,
  ) {}

  private sees = (actor: Actor, c: { personId: string }) => c.personId === actor.id || can(actor.permissions, 'claim.viewAll');

  async find(client: Db | Tx, actor: Actor, id: string): Promise<Full> {
    if (!idField().safeParse(id).success) throw notFound();
    const row = await client.expenseClaim.findUnique({ where: { id }, include: full });
    if (!row || !this.sees(actor, row)) throw notFound();
    return row;
  }

  private async lock(tx: Tx, actor: Actor, id: string, version: number) {
    if (!idField().safeParse(id).success) throw notFound();
    await tx.$queryRaw`SELECT id FROM "ExpenseClaim" WHERE id = ${id}::uuid FOR UPDATE`;
    const row = await this.find(tx, actor, id);
    if (row.version !== version) throw conflict();
    return row;
  }

  private audit = (tx: Tx, actor: Actor, c: { id: string; code: string; personName: string }, action: string, changes: Changes = {}) =>
    writeAudit(tx, actor, { entity: 'expense-claims', entityId: c.id, label: `${c.code} ${c.personName}`, action, changes });

  async list(actor: Actor, query: unknown) {
    const { page, pageSize, q, status, mine } = parse(listQuery, query);
    const contains = { contains: q, mode: 'insensitive' as const };
    const byStatus: Prisma.ExpenseClaimWhereInput =
      status === 'all' ? {}
      : status === 'RETURNED' ? { status: 'DRAFT', reason: { not: '' } }
      : status === 'UNPAID' ? { status: 'APPROVED', lines: { some: { expense: { payments: { none: { payment: { status: 'VALID' } } } } } } }
      : { status: status ?? { not: 'VOID' } };
    const where: Prisma.ExpenseClaimWhereInput = {
      AND: [
        mine || !can(actor.permissions, 'claim.viewAll') ? { personId: actor.id } : {},
        byStatus,
        q ? { OR: [{ code: contains }, { personName: contains }, { remark: contains }, { lines: { some: { OR: [{ description: contains }, { orderCode: contains }] } } }] } : {},
      ],
    };
    const [rows, total] = await Promise.all([
      this.db.expenseClaim.findMany({ where, include: full, orderBy: [{ date: 'desc' }, { code: 'desc' }], skip: (page - 1) * pageSize, take: pageSize }),
      this.db.expenseClaim.count({ where }),
    ]);
    return { items: rows.map((c) => ({ ...head(c), items: c.lines.map((l) => l.description) })), total };
  }

  async get(actor: Actor, id: string) {
    return serialize(await this.find(this.db, actor, id));
  }

  async history(actor: Actor, id: string) {
    await this.find(this.db, actor, id);
    const rows = await this.db.auditLog.findMany({ where: { entity: 'expense-claims', entityId: id }, orderBy: { id: 'desc' }, take: 100 });
    return rows.map(toAuditEntry);
  }

  /** 自己看得到的订单。只给单号和客户名称 */
  async orders(actor: Actor, query: unknown) {
    const { q, id } = parse(optionQuery, query);
    if (!can(actor.permissions, 'order.view')) return [];
    const contains = { contains: q, mode: 'insensitive' as const };
    const rows = await this.db.salesDocument.findMany({
      where: { kind: 'ORDER', customer: ownerScope(actor, 'customer'), ...(id ? { id } : { status: { in: ['EFFECTIVE', 'DONE'] }, OR: [{ code: contains }, { customerName: contains }] }) },
      select: { id: true, code: true, customerName: true },
      orderBy: { code: 'desc' },
      take: 30,
    });
    return rows.map((r) => ({ ...r, active: true }));
  }

  /** 检查小数位和订单,抄下订单号 */
  private async resolve(tx: Tx, actor: Actor, input: ExpenseClaimInput) {
    const currency = await tx.currency.findUnique({ where: { code: input.currencyCode } });
    if (!currency?.active) throw fieldError('currencyCode', 'reference');
    const ids = [...new Set(input.lines.flatMap((l) => l.orderId ?? []))];
    const orders = ids.length && can(actor.permissions, 'order.view')
      ? await tx.salesDocument.findMany({ where: { id: { in: ids }, kind: 'ORDER', status: { in: ['EFFECTIVE', 'DONE'] }, customer: ownerScope(actor, 'customer') }, select: { id: true, code: true } })
      : [];
    const lines = input.lines.map((l, i) => {
      if (!hasScale(l.amount, currency.decimals)) throw fieldError(`lines.${i}.amount`, 'scale');
      const order = orders.find((o) => o.id === l.orderId);
      if (l.orderId && !order) throw fieldError(`lines.${i}.orderId`, 'reference');
      return { ...l, orderCode: order?.code ?? '' };
    });
    const amount = sum(lines.map((l) => l.amount));
    if (!fitsAmount(amount.toFixed())) throw new AppError(422, 'salesTooLarge');
    return { ...input, lines, amount };
  }
  private rows = (lines: Awaited<ReturnType<ClaimsService['resolve']>>['lines']) => lines.map((l, i) => ({ ...l, no: i + 1, date: toDate(l.date) }));

  async create(actor: Actor, body: unknown) {
    const { id } = parse(newIdInput, body);
    const input = parse(expenseClaimSchema, body);
    const existing = async () => {
      const row = await this.db.expenseClaim.findUnique({ where: { id }, include: full });
      if (row && row.personId !== actor.id) throw conflict();
      return row && serialize(row);
    };
    const created = await existing();
    if (created) return created;
    try {
      return await this.db.$transaction(async (tx) => {
        const { lines, ...c } = await this.resolve(tx, actor, input);
        const row = await tx.expenseClaim.create({
          data: { ...c, id, code: await nextCode(tx, 'BX', c.date), date: toDate(c.date), personId: actor.id, personName: actor.name, lines: { create: this.rows(lines) } },
          include: full,
        });
        await this.audit(tx, actor, row, 'CREATE', { items: [null, describe({ ...c, lines }).items], amount: [null, `${c.amount.toFixed()} ${c.currencyCode}`] });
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
    const input = parse(expenseClaimSchema, body);
    return this.db.$transaction(async (tx) => {
      const before = await this.lock(tx, actor, id, version);
      if (before.personId !== actor.id) throw forbidden();
      if (before.status !== 'DRAFT') throw new AppError(422, 'salesStatus');
      const { lines, ...c } = await this.resolve(tx, actor, input);
      await tx.expenseClaimLine.deleteMany({ where: { claimId: id } });
      await tx.expenseClaim.update({ where: { id }, data: { ...c, date: toDate(c.date), version: { increment: 1 }, lines: { create: this.rows(lines) } } });
      const old = serialize(before);
      await this.audit(tx, actor, before, 'UPDATE', diff(describe({ ...old, date: old.date! , lines: old.lines.map((l) => ({ ...l, date: l.date! })) }), describe({ ...c, lines })));
      return serialize(await this.find(tx, actor, id));
    });
  }

  async act(actor: Actor, id: string, body: unknown) {
    const { version } = parse(versionInput, body);
    const { action, reason, date } = parse(expenseClaimActionSchema, body);
    return this.db.$transaction(
      async (tx) => {
        const c = await this.lock(tx, actor, id, version);
        const own = c.personId === actor.id;
        const approver = can(actor.permissions, 'claim.approve');
        const allowed: Record<typeof action, [boolean, string[]]> = {
          SUBMIT: [own, ['DRAFT']],
          WITHDRAW: [own, ['PENDING']],
          APPROVE: [approver, ['PENDING']],
          REJECT: [approver, ['PENDING']],
          // 自己的草稿自己作废,批准过的要有批准权限的人来作废
          VOID: [approver || (own && c.status === 'DRAFT'), ['DRAFT', 'PENDING', 'APPROVED']],
        };
        const [may, from] = allowed[action];
        if (!may) throw forbidden();
        if (!from.includes(c.status)) throw new AppError(422, 'salesStatus');
        if (action === 'APPROVE') {
          if (own && !actor.permissions.includes('*')) throw new AppError(422, 'claimSelf');
          await this.charge(tx, actor, c, date!);
        }
        if (action === 'VOID') for (const l of c.lines) if (l.expenseId) await this.expenses.cancel(tx, actor, l.expenseId, `${c.code} ${reason}`.slice(0, 500));
        const status = { SUBMIT: 'PENDING', WITHDRAW: 'DRAFT', APPROVE: 'APPROVED', REJECT: 'DRAFT', VOID: 'VOID' }[action];
        const reviewed = ['APPROVE', 'REJECT', 'VOID'].includes(action) ? { reviewedByName: actor.name, reviewedAt: new Date() } : {};
        await tx.expenseClaim.update({ where: { id }, data: { status, reason, ...reviewed, version: { increment: 1 } } });
        await this.audit(tx, actor, c, action, reason ? { reason: [null, reason] } : {});
        return serialize(await this.find(tx, actor, id));
      },
      { timeout: 20_000 },
    );
  }

  /** 每一行登记成一笔费用,收款方是报销的人 */
  private async charge(tx: Tx, actor: Actor, c: Full, date: string) {
    for (const l of c.lines) {
      const expenseId = randomUUID();
      await this.expenses.insert(tx, actor, expenseId, {
        date, type: l.type, payeeName: c.personName, currencyCode: c.currencyCode, amount: l.amount.toFixed(), orderId: l.orderId, reference: c.code, remark: `${dayOf(l.date)} ${l.description}`,
      });
      await tx.expenseClaimLine.update({ where: { id: l.id }, data: { expenseId } });
    }
  }
}

@Controller('finance/claims')
export class ClaimsController {
  constructor(private readonly claims: ClaimsService) {}

  @Need('claim.view')
  @Get()
  list(@CurrentActor() actor: Actor, @Query() query: unknown) {
    return this.claims.list(actor, query);
  }
  @Need('claim.edit')
  @Get('options/orders')
  orders(@CurrentActor() actor: Actor, @Query() query: unknown) {
    return this.claims.orders(actor, query);
  }
  @Need('claim.view')
  @Get(':id')
  get(@CurrentActor() actor: Actor, @Param('id') id: string) {
    return this.claims.get(actor, id);
  }
  @Need('claim.view')
  @Get(':id/history')
  history(@CurrentActor() actor: Actor, @Param('id') id: string) {
    return this.claims.history(actor, id);
  }
  @Need('claim.edit')
  @Post()
  create(@CurrentActor() actor: Actor, @Body() body: unknown) {
    return this.claims.create(actor, body);
  }
  @Need('claim.edit')
  @Patch(':id')
  update(@CurrentActor() actor: Actor, @Param('id') id: string, @Body() body: unknown) {
    return this.claims.update(actor, id, body);
  }
  @Need('claim.view')
  @Post(':id/status')
  @HttpCode(200)
  act(@CurrentActor() actor: Actor, @Param('id') id: string, @Body() body: unknown) {
    return this.claims.act(actor, id, body);
  }
}
