import type { Db, Tx } from './db.js';
import { dayOf, toDate } from './decimal.js';

/** 单据日期当天或之前最近的汇率;没有就是 null。本位币永远是 1 */
export async function findRate(client: Db | Tx, currencyCode: string, baseCurrencyCode: string, date: string) {
  if (currencyCode === baseCurrencyCode) return { rate: '1', rateDate: null };
  const row = await client.exchangeRate.findFirst({
    where: { currencyCode, baseCurrencyCode, active: true, date: { lte: toDate(date) } },
    orderBy: { date: 'desc' },
  });
  return { rate: row?.rate.toFixed() ?? null, rateDate: dayOf(row?.date ?? null) };
}
