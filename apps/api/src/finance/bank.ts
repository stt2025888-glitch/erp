import { Body, Controller, Get, HttpCode, Injectable, Param, Post, Query } from '@nestjs/common';
import { BANK_ENTRY_KINDS, CASH_PERMISSIONS, day, id as idField, optionalRef, voidSchema } from '@erp/shared';
import { z } from 'zod';
import { toAuditEntry, writeAudit, type Actor } from '../audit.js';
import { CurrentActor, Need } from '../auth/auth.guard.js';
import { Db, type Tx } from '../db.js';
import { D, dayOf, toDate } from '../decimal.js';
import { AppError, conflict, isUniqueViolation, notFound, parse } from '../errors.js';
import type { BankEntry, Prisma } from '../generated/prisma/client.js';
import { checkOpenDate } from '../stock/ledger.js';
import { ratesToday } from './aging.js';
import { addEntry } from './bank-entry.js';
import { MOVES } from './cash.js';
import { ReconcileService } from './reconcile.js';

// 银行账户余额、转账和结汇、其他收支。规则见 docs/bank.md

const newIdInput = z.object({
  id: idField(),
  /** 从银行流水的一行来登记:登记好就对上它 */
  lineId: optionalRef(),
});
const listQuery = z.object({
  page: z.coerce.number().int().min(1).max(1_000_000).default(1),
  pageSize: z.coerce.number().int().min(1).max(100).default(20),
  q: z.string().trim().max(100).default(''),
  status: z.enum([...BANK_ENTRY_KINDS, 'VOID']).optional(),
  accountId: idField().optional(),
  from: day().optional(),
  to: day().optional(),
});

const serialize = (e: BankEntry) => ({
  ...e,
  date: dayOf(e.date),
  amount: e.amount.toFixed(),
  bankFee: e.bankFee.toFixed(),
  toAmount: e.toAmount?.toFixed() ?? null,
  rate: e.rate?.toFixed() ?? null,
  baseAmount: e.baseAmount?.toFixed() ?? null,
});

@Injectable()
export class BankService {
  constructor(
    private readonly db: Db,
    private readonly reconcile: ReconcileService,
  ) {}

  /** 每个账户现在有多少钱。没有录期初余额的只有从头到现在的净额,不能当余额 */
  async accounts() {
    const today = new Date().toISOString().slice(0, 10);
    const recent = new Date(Date.parse(today) - 29 * 86_400_000).toISOString().slice(0, 10);
    const rows = await this.db.$queryRaw<
      {
        id: string; code: string; bankName: string; accountName: string; accountNo: string; currencyCode: string; active: boolean;
        openingId: string | null; openedOn: Date | null; opening: D | null; moved: D; income: D; spent: D; lastOn: Date | null; foreign: number;
      }[]
    >`
      SELECT a.id, a.code, a."bankName", a."accountName", a."accountNo", a."currencyCode", a.active, o.id AS "openingId", o.date AS "openedOn", o.amount AS opening,
        COALESCE(sum(m.amount) FILTER (WHERE same AND (o.date IS NULL OR m.date > o.date)), 0) AS moved,
        COALESCE(sum(m.amount) FILTER (WHERE same AND m.amount > 0 AND m.date >= ${recent}::date), 0) AS income,
        COALESCE(-sum(m.amount) FILTER (WHERE same AND m.amount < 0 AND m.date >= ${recent}::date), 0) AS spent,
        max(m.date) AS "lastOn", count(*) FILTER (WHERE NOT same)::int AS foreign
      FROM "CompanyBankAccount" a
      LEFT JOIN "BankEntry" o ON o."accountId" = a.id AND o.kind = 'OPENING' AND o.status = 'VALID'
      LEFT JOIN (${MOVES}) m ON m."bankAccountId" = a.id
      CROSS JOIN LATERAL (SELECT m."currencyCode" = a."currencyCode" AS same) s
      GROUP BY a.id, o.id ORDER BY a.active DESC, a.code`;
    const [{ baseCurrencyCode, rates }, states] = await Promise.all([ratesToday(this.db, rows.map((r) => r.currencyCode), today), this.reconcile.states()]);
    let total = new D(0);
    const noRate = new Set<string>();
    const accounts = rows.map(({ opening, moved, ...r }) => {
      const balance = opening === null ? null : new D(opening).plus(moved);
      const rate = rates.get(r.currencyCode);
      if (balance && rate) total = total.plus(balance.times(rate));
      else if (balance && !balance.isZero()) noRate.add(r.currencyCode);
      const state = states.get(r.id);
      return {
        ...r,
        openedOn: dayOf(r.openedOn),
        lastOn: dayOf(r.lastOn),
        opening: opening === null ? null : new D(opening).toFixed(),
        moved: new D(moved).toFixed(),
        balance: balance?.toFixed() ?? null,
        baseBalance: balance && rate ? balance.times(rate).toDecimalPlaces(2).toFixed() : null,
        income: new D(r.income).toFixed(),
        spent: new D(r.spent).toFixed(),
        statement: state ?? null,
      };
    });
    return { baseCurrencyCode, accounts, total: total.toDecimalPlaces(2).toFixed(), noRate: [...noRate], opened: accounts.some((a) => a.balance !== null) };
  }

  async list(query: unknown) {
    const { page, pageSize, q, status, accountId, from, to } = parse(listQuery, query);
    const contains = { contains: q, mode: 'insensitive' as const };
    const where: Prisma.BankEntryWhereInput = {
      ...(status === 'VOID' ? { status } : { status: 'VALID', kind: status }),
      AND: [
        accountId ? { OR: [{ accountId }, { toAccountId: accountId }] } : {},
        q ? { OR: [{ code: contains }, { party: contains }, { reference: contains }, { remark: contains }, { bank: contains }, { toBank: contains }] } : {},
      ],
      ...((from || to) && { date: { ...(from && { gte: toDate(from) }), ...(to && { lte: toDate(to) }) } }),
    };
    const [rows, total] = await Promise.all([
      this.db.bankEntry.findMany({ where, orderBy: [{ date: 'desc' }, { code: 'desc' }], skip: (page - 1) * pageSize, take: pageSize }),
      this.db.bankEntry.count({ where }),
    ]);
    return { items: rows.map(serialize), total };
  }

  async get(id: string) {
    return serialize(await this.find(this.db, id));
  }

  async history(id: string) {
    await this.find(this.db, id);
    const rows = await this.db.auditLog.findMany({ where: { entity: 'bank-entries', entityId: id }, orderBy: { id: 'desc' }, take: 50 });
    return rows.map(toAuditEntry);
  }

  async create(actor: Actor, body: unknown) {
    const { id, lineId } = parse(newIdInput, body);
    const existing = async () => {
      const row = await this.db.bankEntry.findUnique({ where: { id } });
      if (row && row.createdById !== actor.id) throw conflict();
      return row && serialize(row);
    };
    const created = await existing();
    if (created) return created;
    try {
      return await this.db.$transaction(async (tx) => {
        const entry = await addEntry(tx, actor, id, body);
        if (lineId) await this.reconcile.matchOne(tx, actor, lineId, entry);
        return serialize(entry);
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
      if (before.kind !== 'OPENING') await checkOpenDate(tx, dayOf(before.date)!, 'reason');
      const { count } = await tx.bankEntry.updateMany({
        where: { id, version, status: 'VALID' },
        data: { status: 'VOID', version: { increment: 1 }, voidReason: reason, voidedByName: actor.name, voidedAt: new Date() },
      });
      if (count === 0) throw conflict();
      await writeAudit(tx, actor, { entity: 'bank-entries', entityId: id, label: `${before.code} ${before.bank}`, action: 'VOID', changes: { reason: [null, reason] } });
      return serialize(await this.find(tx, id));
    });
  }

  private async find(client: Db | Tx, id: string) {
    if (!idField().safeParse(id).success) throw notFound();
    const row = await client.bankEntry.findUnique({ where: { id } });
    if (!row) throw notFound();
    return row;
  }
}

@Controller('finance/bank')
export class BankController {
  constructor(
    private readonly bank: BankService,
    private readonly reconcile: ReconcileService,
  ) {}

  @Need(...CASH_PERMISSIONS)
  @Get('accounts')
  accounts() {
    return this.bank.accounts();
  }

  @Need(...CASH_PERMISSIONS)
  @Get('entries')
  list(@Query() query: unknown) {
    return this.bank.list(query);
  }

  @Need(...CASH_PERMISSIONS)
  @Get('entries/:id')
  get(@Param('id') id: string) {
    return this.bank.get(id);
  }

  @Need(...CASH_PERMISSIONS)
  @Get('entries/:id/history')
  history(@Param('id') id: string) {
    return this.bank.history(id);
  }

  @Need(...CASH_PERMISSIONS, 'payment.edit')
  @Post('entries')
  create(@CurrentActor() actor: Actor, @Body() body: unknown) {
    return this.bank.create(actor, body);
  }

  @Need(...CASH_PERMISSIONS, 'payment.edit')
  @Post('entries/:id/void')
  @HttpCode(200)
  void(@CurrentActor() actor: Actor, @Param('id') id: string, @Body() body: unknown) {
    return this.bank.void(actor, id, body);
  }

  @Need(...CASH_PERMISSIONS)
  @Get('lines')
  lines(@Query() query: unknown) {
    return this.reconcile.lines(query);
  }

  @Need(...CASH_PERMISSIONS)
  @Get('moves')
  moves(@Query() query: unknown) {
    return this.reconcile.openMoves(query);
  }

  @Need(...CASH_PERMISSIONS)
  @Get('imports')
  imports(@Query() query: unknown) {
    return this.reconcile.imports(query);
  }

  @Need(...CASH_PERMISSIONS, 'payment.edit')
  @Post('imports')
  import(@CurrentActor() actor: Actor, @Body() body: unknown) {
    return this.reconcile.import(actor, body);
  }

  @Need(...CASH_PERMISSIONS, 'payment.edit')
  @Post('imports/:id/void')
  @HttpCode(200)
  voidImport(@CurrentActor() actor: Actor, @Param('id') id: string) {
    return this.reconcile.voidImport(actor, id);
  }

  @Need(...CASH_PERMISSIONS, 'payment.edit')
  @Post('accounts/:id/auto')
  @HttpCode(200)
  auto(@CurrentActor() actor: Actor, @Param('id') id: string) {
    return this.reconcile.auto(actor, id);
  }

  @Need(...CASH_PERMISSIONS, 'payment.edit')
  @Post('lines/:id/match')
  @HttpCode(200)
  match(@CurrentActor() actor: Actor, @Param('id') id: string, @Body() body: unknown) {
    return this.reconcile.match(actor, id, body);
  }

  @Need(...CASH_PERMISSIONS, 'payment.edit')
  @Post('lines/:id/unmatch')
  @HttpCode(200)
  unmatch(@CurrentActor() actor: Actor, @Param('id') id: string) {
    return this.reconcile.unmatch(actor, id);
  }

  @Need(...CASH_PERMISSIONS, 'payment.edit')
  @Post('lines/:id/ignore')
  @HttpCode(200)
  ignore(@CurrentActor() actor: Actor, @Param('id') id: string, @Body() body: unknown) {
    return this.reconcile.ignore(actor, id, body);
  }

  @Need(...CASH_PERMISSIONS, 'payment.edit')
  @Post('lines/:id/restore')
  @HttpCode(200)
  restore(@CurrentActor() actor: Actor, @Param('id') id: string) {
    return this.reconcile.restore(actor, id);
  }
}
