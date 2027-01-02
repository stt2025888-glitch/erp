import { Controller, Get, Injectable, Query } from '@nestjs/common';
import { CASH_PERMISSIONS, day, id as idField, type MoveKind } from '@erp/shared';
import { z } from 'zod';
import { Need } from '../auth/auth.guard.js';
import { Db } from '../db.js';
import { D, dayOf } from '../decimal.js';
import { parse } from '../errors.js';
import { Prisma } from '../generated/prisma/client.js';

// 资金流水:收款、退款和付款放在一起,按账户和银行对账。规则见 docs/finance.md

const listQuery = z.object({
  page: z.coerce.number().int().min(1).max(1_000_000).default(1),
  pageSize: z.coerce.number().int().min(1).max(100).default(20),
  q: z.string().trim().max(100).default(''),
  /** NONE 是没有填账户的 */
  accountId: z.union([z.literal('NONE'), idField()]).optional(),
  status: z.enum(['IN', 'OUT']).optional(),
  from: day().optional(),
  to: day().optional(),
});

export interface Move {
  id: string;
  kind: MoveKind;
  /** 其他收支的类型;转账是 TRANSFER;收款付款是空的 */
  type: string;
  date: Date;
  code: string;
  targetId: string;
  party: string;
  bank: string;
  reference: string;
  currencyCode: string;
  amount: D;
  bankFee: D;
}

/** 每个账户实际进出的钱:收款、退款、付款、转账的两边和其他收支。收款减手续费,付款、退款和转出加手续费。期初余额不算进出 */
export const MOVES = Prisma.sql`
  SELECT r.id, 'RECEIPT' AS kind, '' AS type, r.date, r."createdAt", d.code, d.id AS "targetId", d."customerName" AS party, r."bankAccountId", r.bank, r.reference,
    r."currencyCode", r.amount - r."bankFee" AS amount, r."bankFee"
  FROM "SalesReceipt" r JOIN "SalesDocument" d ON d.id = r."documentId" WHERE r.status = 'VALID'
  UNION ALL
  SELECT r.id, 'REFUND', '', r.date, r."createdAt", d.code, d.id, d."customerName", r."bankAccountId", r.bank, r.reference, r."currencyCode", -(r.amount + r."bankFee"), r."bankFee"
  FROM "SalesRefund" r JOIN "SalesDocument" d ON d.id = r."documentId" WHERE r.status = 'VALID'
  UNION ALL
  SELECT p.id, 'PAYMENT', '', p.date, p."createdAt", p.code, p.id, p."payeeName", p."bankAccountId", p.bank, p.reference, p."currencyCode", -(p.amount + p."bankFee"), p."bankFee"
  FROM "Payment" p WHERE p.status = 'VALID'
  UNION ALL
  SELECT e.id, 'ENTRY', CASE WHEN e.kind = 'TRANSFER' THEN 'TRANSFER' ELSE e.type END, e.date, e."createdAt", e.code, e.id,
    CASE WHEN e.kind = 'TRANSFER' THEN e."toBank" ELSE e.party END, e."accountId", e.bank, e.reference, e."currencyCode",
    CASE WHEN e.kind = 'IN' THEN e.amount ELSE -(e.amount + e."bankFee") END, e."bankFee"
  FROM "BankEntry" e WHERE e.status = 'VALID' AND e.kind <> 'OPENING'
  UNION ALL
  SELECT e.id, 'TRANSFER_IN', 'TRANSFER', e.date, e."createdAt", e.code, e.id, e.bank, e."toAccountId", e."toBank", e.reference, e."toCurrencyCode", e."toAmount", 0
  FROM "BankEntry" e WHERE e.status = 'VALID' AND e.kind = 'TRANSFER'`;

@Injectable()
export class CashService {
  constructor(private readonly db: Db) {}

  /** 能看全部客户的人才能用,所以不用再限制客户。金额是银行账户里实际进出的数:收款减手续费,付款和退款加手续费。take 给导出用 */
  async list(query: unknown, take?: number) {
    const { page, pageSize, q, accountId, status, from, to } = parse(listQuery, query);
    const like = `%${q.replace(/[\\%_]/g, '\\$&')}%`;
    const moves = Prisma.sql`(${MOVES}) m WHERE true
      ${from ? Prisma.sql`AND m.date >= ${from}::date` : Prisma.empty}
      ${to ? Prisma.sql`AND m.date <= ${to}::date` : Prisma.empty}
      ${accountId === 'NONE' ? Prisma.sql`AND m."bankAccountId" IS NULL` : accountId ? Prisma.sql`AND m."bankAccountId" = ${accountId}::uuid` : Prisma.empty}
      ${status === 'IN' ? Prisma.sql`AND m.amount > 0` : status === 'OUT' ? Prisma.sql`AND m.amount < 0` : Prisma.empty}
      ${q ? Prisma.sql`AND (m.code ILIKE ${like} OR m.party ILIKE ${like} OR m.reference ILIKE ${like})` : Prisma.empty}`;
    const [rows, totals, accounts] = await Promise.all([
      this.db.$queryRaw<Move[]>`
        SELECT id, kind, type, date, code, "targetId", party, bank, reference, "currencyCode", amount, "bankFee" FROM ${moves}
        ORDER BY date DESC, "createdAt" DESC, id LIMIT ${take ?? pageSize} OFFSET ${take ? 0 : (page - 1) * pageSize}`,
      this.db.$queryRaw<{ currencyCode: string; count: number; income: D; spent: D }[]>`
        SELECT "currencyCode", count(*)::int AS count, COALESCE(sum(amount) FILTER (WHERE amount > 0), 0) AS income, COALESCE(-sum(amount) FILTER (WHERE amount < 0), 0) AS spent
        FROM ${moves} GROUP BY 1 ORDER BY 1`,
      this.db.companyBankAccount.findMany({ select: { id: true, code: true, bankName: true, currencyCode: true }, orderBy: { code: 'asc' } }),
    ]);
    return {
      items: rows.map((r) => ({ ...r, date: dayOf(r.date), amount: new D(r.amount).toFixed(), bankFee: new D(r.bankFee).toFixed() })),
      total: totals.reduce((s, x) => s + x.count, 0),
      totals: totals.map((x) => ({
        currencyCode: x.currencyCode,
        income: new D(x.income).toFixed(),
        spent: new D(x.spent).toFixed(),
        net: new D(x.income).minus(x.spent).toFixed(),
      })),
      accounts,
    };
  }
}

@Controller('finance/cash')
export class CashController {
  constructor(private readonly cash: CashService) {}

  @Need(...CASH_PERMISSIONS)
  @Get()
  list(@Query() query: unknown) {
    return this.cash.list(query);
  }
}
