import type { Db } from '../db.js';
import { addDays, D, sum } from '../decimal.js';
import { findRate } from '../rates.js';
import type { PlannedMoney } from '../sales/receipts.js';

// 账龄:每个客户(或供应商)欠的钱过期多久了。规则见 docs/finance.md

/** 没到期、过期 1–30、31–60、61–90、90 天以上 */
const LIMITS = [30, 60, 90] as const;

/** 今天的汇率,用来把几种币种加在一起。没有汇率的是 null */
export async function ratesToday(db: Db, currencies: Iterable<string>, today: string) {
  const { baseCurrencyCode } = await db.company.findUniqueOrThrow({ where: { id: 1 } });
  const rates = new Map<string, D | null>();
  for (const code of new Set(currencies)) {
    const { rate } = await findRate(db, code, baseCurrencyCode, today);
    rates.set(code, rate === null ? null : new D(rate));
  }
  return { baseCurrencyCode, rates };
}

/** 只算已经该收(付)或有到期日的,不算还没出货的估计 */
export async function agingOf(db: Db, all: PlannedMoney[], today: string) {
  const list = all.filter((r) => r.kind !== 'EXPECTED');
  const { baseCurrencyCode, rates } = await ratesToday(db, list.map((r) => r.currencyCode), today);
  const starts = LIMITS.map((n) => addDays(today, -n));
  // 0 没到期,1 到 4 是过期的四段。定金从下单那天起就该付,不算过期
  const slot = (r: PlannedMoney) => (r.kind === 'DEPOSIT' || r.date >= today ? 0 : 1 + starts.filter((d) => r.date < d).length);
  const groups = new Map<string, { partyId: string | null; party: string; currencyCode: string; parts: D[]; oldest: string | null }>();
  for (const r of list) {
    const key = `${r.partyId ?? r.party}|${r.currencyCode}`;
    const g = groups.get(key) ?? { partyId: r.partyId, party: r.party, currencyCode: r.currencyCode, parts: Array.from({ length: LIMITS.length + 2 }, () => new D(0)), oldest: null };
    const i = slot(r);
    g.parts[i] = g.parts[i]!.plus(r.amount);
    if (i > 0 && (!g.oldest || r.date < g.oldest)) g.oldest = r.date;
    groups.set(key, g);
  }
  const base = (amount: D, currencyCode: string) => amount.times(rates.get(currencyCode) ?? 0);
  const late = (g: { parts: D[]; currencyCode: string }) => base(sum(g.parts.slice(1)), g.currencyCode);
  const rows = [...groups.values()].sort((a, b) => late(b).comparedTo(late(a)) || base(sum(b.parts), b.currencyCode).comparedTo(base(sum(a.parts), a.currencyCode)) || a.party.localeCompare(b.party));
  return {
    baseCurrencyCode,
    /** 没有汇率、没算进本位币合计的币种 */
    noRate: [...rates].filter(([, r]) => r === null).map(([c]) => c),
    items: rows.map((g) => ({ partyId: g.partyId, party: g.party, currencyCode: g.currencyCode, parts: g.parts.map((p) => p.toFixed()), total: sum(g.parts).toFixed(), overdue: sum(g.parts.slice(1)).toFixed(), oldest: g.oldest })),
    total: sum(rows.map((g) => base(sum(g.parts), g.currencyCode))).toDecimalPlaces(2).toFixed(),
    /** 各段折成本位币的合计 */
    totals: Array.from({ length: LIMITS.length + 2 }, (_, i) => sum(rows.map((g) => base(g.parts[i]!, g.currencyCode))).toDecimalPlaces(2).toFixed()),
  };
}
