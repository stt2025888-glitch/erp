import { Body, Controller, Get, HttpCode, Injectable, Param, Post, Query } from '@nestjs/common';
import { can, hasScale, id as idField, PAYMENT_REQUEST_STATUSES, paymentRequestSchema, paymentReviewSchema } from '@erp/shared';
import { z } from 'zod';
import { toAuditEntry, writeAudit, type Actor, type Changes } from '../audit.js';
import { CurrentActor, Need } from '../auth/auth.guard.js';
import { Db, type Tx } from '../db.js';
import { D, dayOf, sum, toDate } from '../decimal.js';
import { AppError, conflict, fieldError, forbidden, isUniqueViolation, notFound, parse } from '../errors.js';
import type { Prisma } from '../generated/prisma/client.js';
import { nextCode } from '../numbering.js';
import { payableExpenses, payableOrders, type Payable } from './payables.js';

// 付款申请:谁要付钱谁申请,老板批准,财务按它付款。规则见 docs/finance.md

const newIdInput = z.object({ id: idField() });
const versionInput = z.object({ version: z.number().int().min(1) });
const listQuery = z.object({
  page: z.coerce.number().int().min(1).max(1_000_000).default(1),
  pageSize: z.coerce.number().int().min(1).max(100).default(20),
  q: z.string().trim().max(100).default(''),
  status: z.enum([...PAYMENT_REQUEST_STATUSES, 'all']).optional(),
  targetId: idField().optional(),
});
const targetQuery = z.object({ q: z.string().trim().max(100).default(''), ids: z.string().max(4000).optional(), like: idField().optional() });
const full = { lines: { orderBy: { id: 'asc' } }, payment: { select: { id: true, code: true, date: true } } } as const satisfies Prisma.PaymentRequestInclude;
type Full = Prisma.PaymentRequestGetPayload<{ include: typeof full }>;

/** 还能付多少:不超过单据总额 */
const most = (p: Payable) => D.max(D.max(p.total, p.received).minus(p.paid), 0);

/** 这些单据上还没付的申请一共多少 */
export async function requestedFor(client: Db | Tx, ids: string[], except?: string) {
  const rows = await client.paymentRequestLine.findMany({
    where: { OR: [{ purchaseOrderId: { in: ids } }, { expenseId: { in: ids } }], request: { status: { in: ['PENDING', 'APPROVED'] }, ...(except && { id: { not: except } }) } },
    select: { purchaseOrderId: true, expenseId: true, amount: true, request: { select: { id: true, code: true, status: true } } },
  });
  const found = new Map<string, { id: string; code: string; status: string; amount: string }[]>();
  for (const r of rows) {
    const key = (r.purchaseOrderId ?? r.expenseId)!;
    found.set(key, [...(found.get(key) ?? []), { ...r.request, amount: r.amount.toFixed() }]);
  }
  return found;
}

/** 登记付款时用掉一张申请:要批准过,付的单据和金额不能超过申请的。必须在事务里调用 */
export async function useRequest(tx: Tx, actor: Actor, requestId: string, payment: { id: string; code: string; lines: { id: string; amount: string }[] }) {
  const request = await lock(tx, requestId);
  if (request.status !== 'APPROVED') throw new AppError(422, 'requestNotApproved');
  payment.lines.forEach((l, i) => {
    const line = request.lines.find((x) => (x.purchaseOrderId ?? x.expenseId) === l.id);
    if (!line || new D(l.amount).greaterThan(line.amount)) throw fieldError(`lines.${i}.amount`, 'overRequest');
  });
  await tx.paymentRequest.update({ where: { id: requestId }, data: { status: 'PAID', paymentId: payment.id, version: { increment: 1 } } });
  await audit(tx, actor, request, 'PAY', { paymentCode: [null, payment.code] });
}
/** 付款作废以后,申请变回等付款 */
export async function releaseRequest(tx: Tx, actor: Actor, payment: { id: string; code: string }) {
  const request = await tx.paymentRequest.findFirst({ where: { paymentId: payment.id } });
  if (!request) return;
  await tx.paymentRequest.update({ where: { id: request.id }, data: { status: 'APPROVED', paymentId: null, version: { increment: 1 } } });
  await audit(tx, actor, request, 'PAY_VOID', { paymentCode: [payment.code, null] });
}

const audit = (tx: Tx, actor: Actor, r: { id: string; code: string; payeeName: string }, action: string, changes: Changes) =>
  writeAudit(tx, actor, { entity: 'payment-requests', entityId: r.id, label: `${r.code} ${r.payeeName}`, action, changes });
async function find(client: Db | Tx, id: string): Promise<Full> {
  if (!idField().safeParse(id).success) throw notFound();
  const row = await client.paymentRequest.findUnique({ where: { id }, include: full });
  if (!row) throw notFound();
  return row;
}
async function lock(tx: Tx, id: string, version?: number) {
  if (!idField().safeParse(id).success) throw notFound();
  await tx.$queryRaw`SELECT id FROM "PaymentRequest" WHERE id = ${id}::uuid FOR UPDATE`;
  const row = await find(tx, id);
  if (version !== undefined && row.version !== version) throw conflict();
  return row;
}

@Injectable()
export class PaymentRequestsService {
  constructor(private readonly db: Db) {}

  /** 看得到应付的人看全部,其他人看自己申请的 */
  private scope(actor: Actor): Prisma.PaymentRequestWhereInput {
    return can(actor.permissions, 'payment.view') ? {} : { createdById: actor.id };
  }
  private async visible(actor: Actor, id: string) {
    const row = await find(this.db, id);
    if (!can(actor.permissions, 'payment.view') && row.createdById !== actor.id) throw notFound();
    return row;
  }

  async list(actor: Actor, query: unknown) {
    const { page, pageSize, q, status, targetId } = parse(listQuery, query);
    const contains = { contains: q, mode: 'insensitive' as const };
    const where: Prisma.PaymentRequestWhereInput = {
      AND: [
        this.scope(actor),
        status === undefined ? { status: { not: 'VOID' } } : status === 'all' ? {} : { status },
        targetId ? { lines: { some: { OR: [{ purchaseOrderId: targetId }, { expenseId: targetId }] } } } : {},
        q ? { OR: [{ code: contains }, { payeeName: contains }, { remark: contains }, { lines: { some: { code: contains } } }] } : {},
      ],
    };
    const [rows, total] = await Promise.all([
      this.db.paymentRequest.findMany({ where, include: full, orderBy: [{ date: 'desc' }, { code: 'desc' }], skip: (page - 1) * pageSize, take: pageSize }),
      this.db.paymentRequest.count({ where }),
    ]);
    return {
      items: rows.map((r) => ({
        id: r.id, code: r.code, status: r.status, date: dayOf(r.date), payBy: dayOf(r.payBy), payeeName: r.payeeName, currencyCode: r.currencyCode, amount: r.amount.toFixed(),
        codes: r.lines.map((l) => l.code), createdByName: r.createdByName,
      })),
      total,
    };
  }

  /** 每张单现在的应付也一起给,批准和付款的人看得到这笔钱该不该付 */
  async get(actor: Actor, id: string) {
    const r = await this.visible(actor, id);
    const ids = r.lines.map((l) => (l.purchaseOrderId ?? l.expenseId)!);
    const now = [...(await payableOrders(this.db, { ids })), ...(await payableExpenses(this.db, { ids }))];
    return {
      id: r.id, code: r.code, status: r.status, version: r.version, date: dayOf(r.date), payBy: dayOf(r.payBy), supplierId: r.supplierId, payeeName: r.payeeName, payeeAccount: r.payeeAccount,
      currencyCode: r.currencyCode, amount: r.amount.toFixed(), remark: r.remark, createdById: r.createdById, createdByName: r.createdByName, createdAt: r.createdAt, reviewedByName: r.reviewedByName, reviewedAt: r.reviewedAt, reason: r.reason,
      payment: r.payment && { id: r.payment.id, code: r.payment.code, date: dayOf(r.payment.date) },
      lines: r.lines.map((l) => {
        const p = now.find((x) => x.id === (l.purchaseOrderId ?? l.expenseId));
        return {
          id: (l.purchaseOrderId ?? l.expenseId)!, kind: l.expenseId ? 'EXPENSE' : 'PURCHASE', code: l.code, amount: l.amount.toFixed(), note: p?.note ?? '',
          total: p?.total.toFixed() ?? null, received: p?.received.toFixed() ?? null, paid: p?.paid.toFixed() ?? null, owed: p?.owed.toFixed() ?? null, most: p ? most(p).toFixed() : '0', dueDate: p?.dueDate ?? null,
        };
      }),
    };
  }

  async history(actor: Actor, id: string) {
    await this.visible(actor, id);
    const rows = await this.db.auditLog.findMany({ where: { entity: 'payment-requests', entityId: id }, orderBy: { id: 'desc' }, take: 100 });
    return rows.map(toAuditEntry);
  }

  /** 可以申请付款的单据:看得到的采购单和费用,还没付清、也没有全部申请过的。ids 给从别的页面带过来用 */
  async targets(actor: Actor, query: unknown) {
    const { q, ids, like } = parse(targetQuery, query);
    const wanted = ids?.split(',').filter((x) => idField().safeParse(x).success);
    const filter = wanted ? { ids: wanted } : { open: true };
    const all = [
      ...(can(actor.permissions, 'purchase.view') ? await payableOrders(this.db, filter) : []),
      ...(can(actor.permissions, 'expense.view') ? await payableExpenses(this.db, filter) : []),
    ];
    const word = q.toLowerCase();
    // 已经选了一张:只列出同一家、同一币种的
    const same = all.find((p) => p.id === like);
    const requested = await requestedFor(this.db, all.map((p) => p.id));
    const rows = all
      .map((p) => ({ p, left: most(p).minus(sum((requested.get(p.id) ?? []).map((r) => r.amount))) }))
      .filter(({ p, left }) => left.greaterThan(0) && (!same || (p.supplierId === same.supplierId && p.payeeName === same.payeeName && p.currencyCode === same.currencyCode)) && (!word || [p.code, p.payeeName, p.note].some((v) => v.toLowerCase().includes(word))))
      .sort((a, b) => (a.p.dueDate ?? '9999').localeCompare(b.p.dueDate ?? '9999') || b.p.date.localeCompare(a.p.date))
      .slice(0, 50);
    const suppliers = can(actor.permissions, 'supplier.view')
      ? await this.db.supplier.findMany({ where: { id: { in: rows.flatMap(({ p }) => p.supplierId ?? []) } }, select: { id: true, bankAccounts: true } })
      : [];
    return rows.map(({ p, left }) => {
      const requestedSum = sum((requested.get(p.id) ?? []).map((r) => r.amount));
      const owed = D.max(p.owed.minus(requestedSum), 0);
      return {
        id: p.id, active: true, kind: p.kind, code: p.code, supplierId: p.supplierId, payeeName: p.payeeName, currencyCode: p.currencyCode, note: p.note, dueDate: p.dueDate,
        total: p.total.toFixed(), paid: p.paid.toFixed(), owed: p.owed.toFixed(), requested: requestedSum.toFixed(), left: left.toFixed(),
        /** 默认申请多少:现在该付的;还没到期的就是剩下的全部 */
        suggested: (owed.isZero() ? left : D.min(owed, left)).toFixed(),
        accounts: (suppliers.find((s) => s.id === p.supplierId)?.bankAccounts ?? []) as Record<string, string>[],
      };
    });
  }

  async create(actor: Actor, body: unknown) {
    const { id } = parse(newIdInput, body);
    const input = parse(paymentRequestSchema, body);
    const existing = async () => {
      const row = await this.db.paymentRequest.findUnique({ where: { id } });
      if (row && row.createdById !== actor.id) throw conflict();
      return row !== null;
    };
    if (!(await existing())) {
      try {
        await this.db.$transaction(async (tx) => {
          const ids = input.lines.map((l) => l.targetId);
          // 同一张单同时申请两次时,一个一个来
          await tx.$queryRaw`SELECT id FROM "PurchaseOrder" WHERE id = ANY(${ids}::uuid[]) ORDER BY id FOR UPDATE`;
          await tx.$queryRaw`SELECT id FROM "Expense" WHERE id = ANY(${ids}::uuid[]) ORDER BY id FOR UPDATE`;
          const targets = [
            ...(can(actor.permissions, 'purchase.view') ? await payableOrders(tx, { ids }) : []),
            ...(can(actor.permissions, 'expense.view') ? await payableExpenses(tx, { ids }) : []),
          ];
          const requested = await requestedFor(tx, ids);
          const first = targets.find((t) => t.id === ids[0]);
          if (!first) throw fieldError('lines.0.targetId', 'reference');
          const currency = await tx.currency.findUniqueOrThrow({ where: { code: first.currencyCode } });
          const lines = input.lines.map((l, i) => {
            const t = targets.find((x) => x.id === l.targetId);
            if (!t) throw fieldError(`lines.${i}.targetId`, 'reference');
            if (t.currencyCode !== first.currencyCode || t.supplierId !== first.supplierId || t.payeeName !== first.payeeName) throw fieldError(`lines.${i}.targetId`, 'paymentTarget');
            if (!hasScale(l.amount, currency.decimals)) throw fieldError(`lines.${i}.amount`, 'scale');
            if (most(t).minus(sum((requested.get(t.id) ?? []).map((r) => r.amount))).lessThan(l.amount)) throw fieldError(`lines.${i}.amount`, 'overRequested');
            return { [t.kind === 'EXPENSE' ? 'expenseId' : 'purchaseOrderId']: t.id, code: t.code, amount: l.amount };
          });
          const amount = sum(lines.map((l) => l.amount as string));
          const code = await nextCode(tx, 'PA', input.date);
          const row = await tx.paymentRequest.create({
            data: {
              id, code, date: toDate(input.date), payBy: input.payBy && toDate(input.payBy), supplierId: first.supplierId, payeeName: first.payeeName, payeeAccount: input.payeeAccount, currencyCode: first.currencyCode,
              amount, remark: input.remark, createdById: actor.id, createdByName: actor.name, lines: { create: lines as never },
            },
          });
          await audit(tx, actor, row, 'CREATE', {
            items: [null, lines.map((l) => `${l.code}: ${l.amount}`)],
            amount: [null, `${amount.toFixed()} ${first.currencyCode}`],
            ...(input.payBy && { payBy: [null, input.payBy] }),
            ...(input.remark && { remark: [null, input.remark] }),
          });
        });
      } catch (e) {
        // 重复提交时,先到的那次已经占了金额
        if (!(isUniqueViolation(e) || e instanceof AppError) || !(await existing())) throw e;
      }
    }
    return this.get(actor, id);
  }

  /** 批准和退回要有批准的权限;撤回自己的申请不用 */
  async review(actor: Actor, id: string, body: unknown) {
    const { version } = parse(versionInput, body);
    const { action, reason } = parse(paymentReviewSchema, body);
    await this.visible(actor, id);
    await this.db.$transaction(async (tx) => {
      const row = await lock(tx, id, version);
      const approver = can(actor.permissions, 'payment.approve');
      if (!approver && !(action === 'VOID' && row.createdById === actor.id)) throw forbidden();
      if (!(action === 'VOID' ? ['PENDING', 'APPROVED'] : ['PENDING']).includes(row.status)) throw new AppError(422, 'salesStatus');
      const status = { APPROVE: 'APPROVED', REJECT: 'REJECTED', VOID: 'VOID' }[action];
      await tx.paymentRequest.update({ where: { id }, data: { status, reason, reviewedByName: actor.name, reviewedAt: new Date(), version: { increment: 1 } } });
      await audit(tx, actor, row, action, { ...(reason && { reason: [null, reason] }) });
    });
    return this.get(actor, id);
  }
}

@Controller('finance/requests')
export class PaymentRequestsController {
  constructor(private readonly requests: PaymentRequestsService) {}

  @Need('payment.request')
  @Get()
  list(@CurrentActor() actor: Actor, @Query() query: unknown) {
    return this.requests.list(actor, query);
  }
  @Need('payment.request')
  @Get('targets')
  targets(@CurrentActor() actor: Actor, @Query() query: unknown) {
    return this.requests.targets(actor, query);
  }
  @Need('payment.request')
  @Get(':id')
  get(@CurrentActor() actor: Actor, @Param('id') id: string) {
    return this.requests.get(actor, id);
  }
  @Need('payment.request')
  @Get(':id/history')
  history(@CurrentActor() actor: Actor, @Param('id') id: string) {
    return this.requests.history(actor, id);
  }
  @Need('payment.request')
  @Post()
  create(@CurrentActor() actor: Actor, @Body() body: unknown) {
    return this.requests.create(actor, body);
  }
  @Need('payment.request')
  @Post(':id/status')
  @HttpCode(200)
  review(@CurrentActor() actor: Actor, @Param('id') id: string, @Body() body: unknown) {
    return this.requests.review(actor, id, body);
  }
}
