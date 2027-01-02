import type { Db, Tx } from './db.js';
import { dayOf, toDate } from './decimal.js';
import { Prisma } from './generated/prisma/client.js';

/** 还有效、没下单的报价,汇率比报价时低了这么多(%)就提醒:同样的外币单价,换回来的本位币变少了 */
export const RATE_DROP = 2;

/** 单据日期当天或之前最近的汇率;没有就是 null。本位币永远是 1 */
export async function findRate(client: Db | Tx, currencyCode: string, baseCurrencyCode: string, date: string) {
  if (currencyCode === baseCurrencyCode) return { rate: '1', rateDate: null };
  const row = await client.exchangeRate.findFirst({
    where: { currencyCode, baseCurrencyCode, active: true, date: { lte: toDate(date) } },
    orderBy: { date: 'desc' },
  });
  return { rate: row?.rate.toFixed() ?? null, rateDate: dayOf(row?.date ?? null) };
}

/** 汇率变差的报价:现在的汇率、哪天的、低了百分之几、整单少换多少本位币 */
export const rateDrops = (client: Db | Tx, today: string, id?: string) =>
  client.$queryRaw<{ id: string; rate: string; date: string; percent: string; less: string }[]>`
    SELECT d.id, trim_scale(r.rate)::text AS rate, r.date::text AS date, round((d.rate - r.rate) / d.rate * 100, 1)::text AS percent, round(d.total * (d.rate - r.rate), 0)::text AS less
    FROM "SalesDocument" d
    JOIN LATERAL (
      SELECT e.rate, e.date FROM "ExchangeRate" e
      WHERE e."currencyCode" = d."currencyCode" AND e."baseCurrencyCode" = d."baseCurrencyCode" AND e.active AND e.date <= ${today}::date
      ORDER BY e.date DESC LIMIT 1
    ) r ON r.date > d."rateDate"
    WHERE d.kind = 'QUOTATION' AND d.status = 'EFFECTIVE' AND d."validUntil" >= ${today}::date AND d."currencyCode" <> d."baseCurrencyCode"
      AND r.rate <= d.rate * (100 - ${RATE_DROP}::int) / 100 ${id ? Prisma.sql`AND d.id = ${id}::uuid` : Prisma.empty}
      AND NOT EXISTS (SELECT 1 FROM "SalesDocument" o WHERE o."sourceId" = d.id AND o.status <> 'VOID')
      AND NOT EXISTS (SELECT 1 FROM "QuotationLoss" l WHERE l."documentId" = d.id AND l.status = 'VALID')`;
