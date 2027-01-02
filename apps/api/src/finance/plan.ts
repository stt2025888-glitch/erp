import { Controller, Get, Injectable, Query } from '@nestjs/common';
import { can, CASH_PERMISSIONS } from '@erp/shared';
import { z } from 'zod';
import type { Actor } from '../audit.js';
import { CurrentActor, Need } from '../auth/auth.guard.js';
import { Db } from '../db.js';
import { addDays, D, sum } from '../decimal.js';
import { parse } from '../errors.js';
import { ReceiptsService, type PlannedMoney } from '../sales/receipts.js';
import { agingOf, ratesToday } from './aging.js';
import { BankService } from './bank.js';
import { payableExpenses, payableOrders } from './payables.js';

// 收付款计划:接下来每个星期要收多少、要付多少。规则见 docs/finance.md

const WEEKS = 8;
const listQuery = z.object({
  page: z.coerce.number().int().min(1).max(1_000_000).default(1),
  pageSize: z.coerce.number().int().min(1).max(100).default(20),
  q: z.string().trim().max(100).default(''),
  /** 看哪一段:LATE 过期的,0 到 8 是第几个星期,MORE 更晚的 */
  slot: z.string().regex(/^(LATE|MORE|[0-7])$/).optional(),
  status: z.enum(['IN', 'OUT']).optional(),
});
type Side = 'IN' | 'OUT';
type Row = PlannedMoney & { side: Side; slot: string };

@Injectable()
export class PlanService {
  constructor(
    private readonly db: Db,
    private readonly receipts: ReceiptsService,
    private readonly bank: BankService,
  ) {}

  /** 要付的:现在该付的和还没到货的。没有看费用的权限就不含费用 */
  async payable(actor: Actor): Promise<PlannedMoney[]> {
    const expenses = can(actor.permissions, 'expense.view') ? await payableExpenses(this.db, { open: true }) : [];
    return [...(await payableOrders(this.db, { open: true })), ...expenses].flatMap((p) => {
      const shared = { id: p.id, code: p.code, partyId: p.supplierId, party: p.payeeName, currencyCode: p.currencyCode };
      const list: PlannedMoney[] = [];
      if (!p.owed.isZero()) list.push({ ...shared, kind: p.received.isZero() && !p.deposit.isZero() ? 'DEPOSIT' : 'DUE', date: p.dueDate!, amount: p.owed });
      if (p.later) list.push({ ...shared, kind: 'EXPECTED', ...p.later });
      return list;
    });
  }

  async plan(actor: Actor, query: unknown) {
    const { page, pageSize, q, slot, status } = parse(listQuery, query);
    const today = new Date().toISOString().slice(0, 10);
    // 一个星期从星期一开始
    const monday = addDays(today, -((new Date(`${today}T00:00:00Z`).getUTCDay() + 6) % 7));
    const place = (r: PlannedMoney) => {
      // 定金下单就该付,没付的放在这个星期
      if (r.date < today) return r.kind === 'DEPOSIT' ? '0' : 'LATE';
      const week = Math.floor((Date.parse(r.date) - Date.parse(monday)) / (7 * 86_400_000));
      return week < WEEKS ? String(week) : 'MORE';
    };
    const [receivable, payable, cash] = await Promise.all([this.receipts.planned(actor, today), this.payable(actor), this.bank.accounts()]);
    const all: Row[] = [
      ...receivable.map((r) => ({ ...r, side: 'IN' as const, slot: place(r) })),
      ...payable.map((r) => ({ ...r, side: 'OUT' as const, slot: place(r) })),
    ];
    const { baseCurrencyCode, rates } = await ratesToday(this.db, all.map((r) => r.currencyCode), today);
    const base = (r: PlannedMoney) => r.amount.times(rates.get(r.currencyCode) ?? 0);
    const byCurrency = (rows: Row[]) => {
      const codes = [...new Set(rows.map((r) => r.currencyCode))].sort();
      return codes.map((currencyCode) => ({ currencyCode, amount: sum(rows.filter((r) => r.currencyCode === currencyCode).map((r) => r.amount)).toFixed() }));
    };
    // 录了期初余额的账户,从现在有的钱开始算
    let running = new D(cash.total);
    const slots = ['LATE', ...Array.from({ length: WEEKS }, (_, i) => String(i)), 'MORE'].map((key) => {
      const rows = all.filter((r) => r.slot === key);
      const [income, spend] = (['IN', 'OUT'] as const).map((side) => rows.filter((r) => r.side === side)) as [Row[], Row[]];
      const [inBase, outBase] = [sum(income.map(base)), sum(spend.map(base))];
      running = running.plus(inBase).minus(outBase);
      const week = Number(key);
      return {
        key,
        from: key === 'LATE' || key === 'MORE' ? null : week === 0 ? today : addDays(monday, week * 7),
        to: key === 'LATE' || key === 'MORE' ? null : addDays(monday, week * 7 + 6),
        income: byCurrency(income),
        spend: byCurrency(spend),
        /** 其中是估计的,折成本位币 */
        incomeExpected: sum(income.filter((r) => r.kind === 'EXPECTED').map(base)).toFixed(2),
        spendExpected: sum(spend.filter((r) => r.kind === 'EXPECTED').map(base)).toFixed(2),
        incomeBase: inBase.toFixed(2),
        spendBase: outBase.toFixed(2),
        net: inBase.minus(outBase).toFixed(2),
        running: running.toFixed(2),
      };
    });
    const word = q.toLowerCase();
    const matched = all
      .filter((r) => (!slot || r.slot === slot) && (!status || r.side === status) && (!word || [r.code, r.party].some((v) => v.toLowerCase().includes(word))))
      .sort((a, b) => a.date.localeCompare(b.date) || a.code.localeCompare(b.code) || a.kind.localeCompare(b.kind));
    return {
      baseCurrencyCode,
      noRate: [...rates].filter(([, r]) => r === null).map(([c]) => c),
      /** 现在账上有多少,折成本位币。没有一个账户录过期初余额时是空的 */
      cash: cash.opened ? cash.total : null,
      slots,
      items: matched.slice((page - 1) * pageSize, page * pageSize).map(({ amount, ...r }) => ({ ...r, key: `${r.id}|${r.kind}|${r.date}`, amount: amount.toFixed() })),
      total: matched.length,
    };
  }

  async aging(actor: Actor) {
    return agingOf(this.db, await this.payable(actor), new Date().toISOString().slice(0, 10));
  }
}

@Controller('finance')
export class PlanController {
  constructor(private readonly service: PlanService) {}

  @Need(...CASH_PERMISSIONS)
  @Get('plan')
  plan(@CurrentActor() actor: Actor, @Query() query: unknown) {
    return this.service.plan(actor, query);
  }

  @Need('payment.view')
  @Get('aging')
  aging(@CurrentActor() actor: Actor) {
    return this.service.aging(actor);
  }
}
