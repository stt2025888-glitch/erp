import { Controller, Get, Injectable } from '@nestjs/common';
import { PROFIT_TYPES } from '@erp/shared';
import type { Actor } from '../audit.js';
import { CurrentActor, Need } from '../auth/auth.guard.js';
import { Db } from '../db.js';
import { D, dayOf, sum, toDate } from '../decimal.js';
import { ReceiptsService } from '../sales/receipts.js';
import { SLOW_DAYS } from '../stock/aging.js';
import { payableExpenses, payableOrders } from './payables.js';
import { MONEY, PAID_EXCHANGE } from './profit.js';

// 经营概况:最近 12 个月出货赚了多少,钱在哪里。规则见 docs/finance.md

/** 这么多天没进没出的库存算呆滞 */
type Part = 'revenue' | 'cost' | 'direct' | 'exchange';
interface PartRow {
  month: string;
  /** 没有算到哪张订单上的汇兑,没有客户 */
  customerId: string | null;
  part: Part;
  amount: D;
}
interface SlowRow {
  id: string;
  code: string;
  nameZh: string;
  nameEn: string;
  type: string;
  unitCode: string;
  quantity: D;
  amount: D;
  last: Date;
}

const money = (v: D) => v.toDecimalPlaces(2).toFixed();
const percent = (profit: D, revenue: D) => (revenue.isZero() ? null : profit.times(100).div(revenue).toDecimalPlaces(1).toFixed());

@Injectable()
export class OverviewService {
  constructor(
    private readonly db: Db,
    private readonly receipts: ReceiptsService,
  ) {}

  async overview(actor: Actor) {
    const today = new Date().toISOString().slice(0, 10);
    const months = Array.from({ length: 12 }, (_, i) => new Date(Date.UTC(Number(today.slice(0, 4)), Number(today.slice(5, 7)) - 12 + i, 1)).toISOString().slice(0, 7));
    const from = toDate(`${months[0]}-01`);
    const [{ baseCurrencyCode }, parts, general, other, received, paid, receivables, orders, expenses, stock, slow] = await Promise.all([
      this.db.company.findUniqueOrThrow({ where: { id: 1 }, select: { baseCurrencyCode: true } }),
      this.parts(from),
      this.db.$queryRaw<{ month: string; amount: D }[]>`
        SELECT to_char(date, 'YYYY-MM') AS month, sum(amount) AS amount FROM (
          SELECT date, "baseAmount" AS amount FROM "Expense"
            WHERE status = 'VALID' AND "shipmentId" IS NULL AND "orderId" IS NULL AND "operationId" IS NULL AND date >= ${from}
          UNION ALL SELECT date, "bankFee" * rate FROM "Payment" WHERE status = 'VALID' AND "bankFee" > 0 AND date >= ${from}
          UNION ALL SELECT date, "bankFee" * rate FROM "BankEntry" WHERE status = 'VALID' AND "bankFee" > 0 AND date >= ${from}
        ) e GROUP BY 1`,
      this.db.$queryRaw<{ month: string; amount: D }[]>`
        SELECT to_char(date, 'YYYY-MM') AS month, sum(CASE kind WHEN 'IN' THEN "baseAmount" ELSE -"baseAmount" END) AS amount
        FROM "BankEntry" WHERE status = 'VALID' AND type = ANY(${PROFIT_TYPES}) AND date >= ${from} GROUP BY 1`,
      this.db.$queryRaw<{ month: string; amount: D }[]>`
        SELECT to_char(date, 'YYYY-MM') AS month, sum("baseAmount") AS amount FROM "SalesReceipt" WHERE status = 'VALID' AND date >= ${from} GROUP BY 1`,
      this.db.$queryRaw<{ month: string; amount: D }[]>`
        SELECT to_char(date, 'YYYY-MM') AS month, sum("baseAmount") AS amount FROM (
          SELECT date, "baseAmount" FROM "Payment" WHERE status = 'VALID' AND date >= ${from}
          UNION ALL SELECT date, "baseAmount" FROM "SalesRefund" WHERE status = 'VALID' AND date >= ${from}
        ) p GROUP BY 1`,
      this.receipts.receivables(actor, { status: 'OPEN', pageSize: 1 }),
      payableOrders(this.db, { open: true }),
      payableExpenses(this.db, { open: true }),
      this.db.stockValue.aggregate({ _sum: { amount: true } }),
      this.slow(today),
    ]);
    const total = (list: PartRow[], part: Part) => sum(list.filter((r) => r.part === part).map((r) => r.amount));
    const summary = (list: PartRow[], general: D, other: D) => {
      const [revenue, cost, direct, exchange] = [total(list, 'revenue'), total(list, 'cost'), total(list, 'direct'), total(list, 'exchange')];
      const profit = revenue.minus(cost).minus(direct).minus(general).plus(exchange).plus(other);
      return { revenue: money(revenue), cost: money(cost), direct: money(direct), general: money(general), exchange: money(exchange), other: money(other), profit: money(profit), percent: percent(profit, revenue) };
    };
    const at = (rows: { month: string; amount: D }[], month: string) => new D(rows.find((r) => r.month === month)?.amount ?? 0);
    const ids = [...new Set(parts.flatMap((p) => p.customerId ?? []))];
    const names = new Map((await this.db.customer.findMany({ where: { id: { in: ids } }, select: { id: true, name: true } })).map((c) => [c.id, c.name]));
    const owed = new Map<string, { amount: D; overdue: D }>();
    for (const p of [...orders, ...expenses]) {
      if (p.owed.isZero()) continue;
      const o = owed.get(p.currencyCode) ?? { amount: new D(0), overdue: new D(0) };
      const late = p.dueDate !== null && p.dueDate < today;
      owed.set(p.currencyCode, { amount: o.amount.plus(p.owed), overdue: late ? o.overdue.plus(p.owed) : o.overdue });
    }
    return {
      baseCurrencyCode,
      months: months.map((month) => ({
        month,
        ...summary(parts.filter((p) => p.month === month), at(general, month), at(other, month)),
        received: money(at(received, month)),
        paid: money(at(paid, month)),
      })),
      total: { ...summary(parts, sum(general.map((g) => g.amount)), sum(other.map((g) => g.amount))), received: money(sum(received.map((r) => r.amount))), paid: money(sum(paid.map((r) => r.amount))) },
      customers: ids
        .map((id) => ({ id, name: names.get(id)!, ...summary(parts.filter((p) => p.customerId === id), new D(0), new D(0)) }))
        .sort((a, b) => new D(b.profit).comparedTo(a.profit) || a.name.localeCompare(b.name))
        .map(({ id, name, revenue, profit, percent }) => ({ id, name, revenue, profit, percent })),
      receivables: receivables.totals.filter((r) => r.outstanding !== '0').map((r) => ({ currencyCode: r.currencyCode, amount: r.outstanding, overdue: r.overdue })),
      payables: [...owed].sort(([a], [b]) => a.localeCompare(b)).map(([currencyCode, o]) => ({ currencyCode, amount: o.amount.toFixed(), overdue: o.overdue.toFixed() })),
      stock: {
        value: money(new D(stock._sum.amount ?? 0)),
        slowDays: SLOW_DAYS,
        slowValue: money(sum(slow.map((s) => s.amount))),
        slowCount: slow.length,
        slow: slow.slice(0, 8).map((s) => ({ ...s, quantity: s.quantity.toFixed(), amount: money(new D(s.amount)), last: dayOf(s.last) })),
      },
    };
  }

  /** 每个客户每个月的收入、成本和直接费用。跟订单利润同一套算法,只是按出货(或退货完成)的月份归集 */
  private parts(from: Date) {
    return this.db.$queryRaw<PartRow[]>`
      SELECT to_char(day, 'YYYY-MM') AS month, "customerId", part, sum(amount) AS amount FROM (
        SELECT "shippedOn" AS day, "customerId", 'revenue' AS part, "baseTotal" AS amount FROM "Shipment" WHERE status = 'SHIPPED'
        UNION ALL
        SELECT s."shippedOn", s."customerId", 'cost', -m.amount
          FROM "Shipment" s JOIN "ShipmentLine" l ON l."shipmentId" = s.id JOIN "StockMove" m ON m."refId" = l.id
          JOIN "StockDocument" d ON d.id = m."documentId" AND d.kind = 'SHIPMENT' WHERE s.status = 'SHIPPED'
        UNION ALL
        SELECT "doneOn", "customerId", 'revenue', -"baseTotal" FROM "CustomerReturn" WHERE status = 'DONE'
        UNION ALL
        SELECT r."doneOn", r."customerId", 'cost', -m.amount
          FROM "CustomerReturn" r JOIN "StockDocument" d ON d."sourceId" = r.id AND d.kind = 'CUSTOMER_RETURN'
          JOIN "StockMove" m ON m."documentId" = d.id WHERE r.status = 'DONE'
        UNION ALL
        SELECT e.date, COALESCE(s."customerId", o."customerId"), 'direct', e."baseAmount"
          FROM "Expense" e LEFT JOIN "Shipment" s ON s.id = e."shipmentId" LEFT JOIN "SalesDocument" o ON o.id = e."orderId"
          WHERE e.status = 'VALID' AND (e."shipmentId" IS NOT NULL OR e."orderId" IS NOT NULL)
        UNION ALL
        SELECT date, "customerId", 'direct', fee FROM (${MONEY}) m
        UNION ALL
        SELECT date, "customerId", 'exchange', exchange FROM (${MONEY}) m
        UNION ALL
        SELECT p.date, o."customerId", 'exchange', p.exchange FROM (${PAID_EXCHANGE}) p LEFT JOIN "SalesDocument" o ON o.id = p."orderId"
      ) x WHERE day >= ${from} GROUP BY 1, 2, 3`;
  }

  /** 移仓和盘点不算进出 */
  private slow(today: string) {
    const before = new Date(toDate(today).getTime() - SLOW_DAYS * 86_400_000);
    return this.db.$queryRaw<SlowRow[]>`
      SELECT p.id, p.code, p."nameZh", p."nameEn", p.type, p."unitCode", v.quantity, v.amount, k.last
      FROM "StockValue" v JOIN "Product" p ON p.id = v."productId"
      JOIN LATERAL (
        SELECT max(d.date) AS last FROM "StockMove" m JOIN "StockDocument" d ON d.id = m."documentId"
        WHERE m."productId" = p.id AND m.quantity <> 0 AND d.kind NOT IN ('TRANSFER', 'COUNT')
      ) k ON true
      WHERE v.quantity > 0 AND k.last < ${before}
      ORDER BY v.amount DESC, p.code`;
  }
}

@Controller('finance/overview')
export class OverviewController {
  constructor(private readonly service: OverviewService) {}

  @Need('sales.margin', 'customer.viewAll', 'payment.view', 'stock.cost')
  @Get()
  get(@CurrentActor() actor: Actor) {
    return this.service.overview(actor);
  }
}
