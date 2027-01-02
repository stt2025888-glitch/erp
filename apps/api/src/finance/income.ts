import { Controller, Get, Injectable, Query } from '@nestjs/common';
import { PROFIT_TYPES } from '@erp/shared';
import { z } from 'zod';
import { Need } from '../auth/auth.guard.js';
import { Db } from '../db.js';
import { D, sum, toDate } from '../decimal.js';
import { parse } from '../errors.js';
import { Prisma } from '../generated/prisma/client.js';
import { MONEY, PAID_EXCHANGE } from './profit.js';

// 利润表:一年 12 个月,每一类收入和费用一行。规则见 docs/finance.md

export const INCOME_PARTS = ['revenue', 'cost', 'direct', 'general', 'exchange', 'other'] as const;
export type IncomePart = (typeof INCOME_PARTS)[number];

/**
 * 每一笔收入、成本和费用:哪天、哪个客户、算在哪一部分、是哪一类、多少本位币。经营概况和利润表都从这里加总,两边才对得上。
 * 收入按出货日期,退货按完成日期,费用按费用日期。成本和费用是正数,从收入里减;汇兑和其他收支有正有负。
 */
export const INCOME = Prisma.sql`
  SELECT "shippedOn" AS day, "customerId", 'revenue' AS part, 'SHIPPED' AS item, "baseTotal" AS amount FROM "Shipment" WHERE status = 'SHIPPED'
  UNION ALL
  SELECT s."shippedOn", s."customerId", 'cost', 'SHIPPED', -m.amount
    FROM "Shipment" s JOIN "ShipmentLine" l ON l."shipmentId" = s.id JOIN "StockMove" m ON m."refId" = l.id
    JOIN "StockDocument" d ON d.id = m."documentId" AND d.kind = 'SHIPMENT' WHERE s.status = 'SHIPPED'
  UNION ALL
  SELECT "doneOn", "customerId", 'revenue', 'RETURNED', -"baseTotal" FROM "CustomerReturn" WHERE status = 'DONE'
  UNION ALL
  SELECT r."doneOn", r."customerId", 'cost', 'RETURNED', -m.amount
    FROM "CustomerReturn" r JOIN "StockDocument" d ON d."sourceId" = r.id AND d.kind = 'CUSTOMER_RETURN'
    JOIN "StockMove" m ON m."documentId" = d.id WHERE r.status = 'DONE'
  UNION ALL
  SELECT e.date, COALESCE(s."customerId", o."customerId"), 'direct', e.type, e."baseAmount"
    FROM "Expense" e LEFT JOIN "Shipment" s ON s.id = e."shipmentId" LEFT JOIN "SalesDocument" o ON o.id = e."orderId"
    WHERE e.status = 'VALID' AND (e."shipmentId" IS NOT NULL OR e."orderId" IS NOT NULL)
  UNION ALL
  SELECT date, "customerId", 'direct', 'BANK_FEE', fee FROM (${MONEY}) m
  UNION ALL
  SELECT date, "customerId", 'exchange', 'RECEIPT', exchange FROM (${MONEY}) m
  UNION ALL
  SELECT p.date, o."customerId", 'exchange', 'PAYMENT', p.exchange FROM (${PAID_EXCHANGE}) p LEFT JOIN "SalesDocument" o ON o.id = p."orderId"
  UNION ALL
  SELECT date, NULL, 'general', type, "baseAmount" FROM "Expense"
    WHERE status = 'VALID' AND "shipmentId" IS NULL AND "orderId" IS NULL AND "operationId" IS NULL
  UNION ALL
  SELECT date, NULL, 'general', 'BANK_FEE', "bankFee" * rate FROM "Payment" WHERE status = 'VALID' AND "bankFee" > 0
  UNION ALL
  SELECT date, NULL, 'general', 'BANK_FEE', "bankFee" * rate FROM "BankEntry" WHERE status = 'VALID' AND "bankFee" > 0
  UNION ALL
  SELECT date, NULL, 'other', type, CASE kind WHEN 'IN' THEN "baseAmount" ELSE -"baseAmount" END FROM "BankEntry" WHERE status = 'VALID' AND type = ANY(${PROFIT_TYPES})`;

const query = z.object({ year: z.coerce.number().int().min(2000).max(2999) });
const money = (v: D) => v.toDecimalPlaces(2).toFixed();
const percent = (part: D, whole: D) => (whole.isZero() ? null : part.times(100).div(whole).toDecimalPlaces(1).toFixed());

@Injectable()
export class IncomeService {
  constructor(private readonly db: Db) {}

  /** 连去年的合计一起给,好比较 */
  async statement(input: unknown) {
    const { year } = parse(query, input);
    const [{ baseCurrencyCode }, found] = await Promise.all([
      this.db.company.findUniqueOrThrow({ where: { id: 1 }, select: { baseCurrencyCode: true } }),
      this.db.$queryRaw<{ month: string; part: IncomePart; item: string; amount: D }[]>`
        SELECT to_char(day, 'YYYY-MM') AS month, part, item, sum(amount) AS amount FROM (${INCOME}) x
        WHERE day >= ${toDate(`${year - 1}-01-01`)} AND day < ${toDate(`${year + 1}-01-01`)} GROUP BY 1, 2, 3`,
    ]);
    const rows = found.map((r) => ({ ...r, amount: new D(r.amount) }));
    const months = Array.from({ length: 12 }, (_, i) => `${year}-${String(i + 1).padStart(2, '0')}`);
    /** 一行:12 个月、全年、去年 */
    const line = (list: typeof rows) => {
      const now = list.filter((r) => r.month >= `${year}`);
      return { months: months.map((m) => sum(now.filter((r) => r.month === m).map((r) => r.amount))), total: sum(now.map((r) => r.amount)), last: sum(list.filter((r) => r.month < `${year}`).map((r) => r.amount)) };
    };
    type Line = ReturnType<typeof line>;
    const show = (l: Line) => ({ months: l.months.map(money), total: money(l.total), last: money(l.last) });
    const parts = Object.fromEntries(INCOME_PARTS.map((part) => [part, line(rows.filter((r) => r.part === part))])) as Record<IncomePart, Line>;
    const less = (a: Line, b: Line): Line => ({ months: a.months.map((v, i) => v.minus(b.months[i]!)), total: a.total.minus(b.total), last: a.last.minus(b.last) });
    const plus = (a: Line, b: Line): Line => ({ months: a.months.map((v, i) => v.plus(b.months[i]!)), total: a.total.plus(b.total), last: a.last.plus(b.last) });
    const gross = less(parts.revenue, parts.cost);
    const profit = plus(plus(less(less(gross, parts.direct), parts.general), parts.exchange), parts.other);
    const rate = (l: Line) => ({ months: l.months.map((v, i) => percent(v, parts.revenue.months[i]!)), total: percent(l.total, parts.revenue.total), last: percent(l.last, parts.revenue.last) });
    return {
      year,
      baseCurrencyCode,
      months,
      parts: INCOME_PARTS.map((part) => {
        const items = [...new Set(rows.filter((r) => r.part === part).map((r) => r.item))].map((item) => ({ item, line: line(rows.filter((r) => r.part === part && r.item === item)) }));
        return { part, ...show(parts[part]), items: items.sort((a, b) => b.line.total.abs().comparedTo(a.line.total.abs()) || a.item.localeCompare(b.item)).map(({ item, line: l }) => ({ item, ...show(l) })) };
      }),
      gross: { ...show(gross), percent: rate(gross) },
      profit: { ...show(profit), percent: rate(profit) },
    };
  }

  /** 导出用:跟页面上从上到下的顺序一样,一行一项 */
  async rows(input: unknown) {
    const s = await this.statement(input);
    const at = (part: IncomePart) => {
      const { items, ...p } = s.parts.find((x) => x.part === part)!;
      return [{ ...p, item: null as string | null }, ...items.map((i) => ({ part, ...i }))];
    };
    const { percent: _, ...gross } = s.gross;
    const { percent: __, ...profit } = s.profit;
    const items = [...at('revenue'), ...at('cost'), { part: 'gross', item: null, ...gross }, ...at('direct'), ...at('general'), ...at('exchange'), ...at('other'), { part: 'profit', item: null, ...profit }];
    return { items };
  }
}

@Controller('finance/income')
export class IncomeController {
  constructor(private readonly income: IncomeService) {}

  @Need('sales.margin', 'customer.viewAll', 'payment.view', 'stock.cost')
  @Get()
  get(@Query() input: unknown) {
    return this.income.statement(input);
  }
}
