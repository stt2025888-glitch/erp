import { Body, Controller, Get, Injectable, Patch, Query } from '@nestjs/common';
import { day, id as idField, periodSchema } from '@erp/shared';
import { z } from 'zod';
import { writeAudit, type Actor } from '../audit.js';
import { CurrentActor, Need } from '../auth/auth.guard.js';
import { ownerScope } from '../auth/scope.js';
import { Db } from '../db.js';
import { D, dayOf, sum, toDate } from '../decimal.js';
import { conflict, fieldError, parse } from '../errors.js';
import { Prisma } from '../generated/prisma/client.js';

// 订单利润和锁账。规则见 docs/finance.md

const listQuery = z.object({
  page: z.coerce.number().int().min(1).max(1_000_000).default(1),
  pageSize: z.coerce.number().int().min(1).max(100).default(20),
  q: z.string().trim().max(100).default(''),
  customerId: idField().optional(),
  from: day().optional(),
  to: day().optional(),
  /** LOSS 只看亏的 */
  status: z.enum(['LOSS']).optional(),
});
interface Sums {
  orderId: string;
  revenue: D;
  cost: D;
  expense: D;
  exchange: D;
}

/** 每笔收款和退款的手续费和汇兑差额,本位币。退款的差额方向相反 */
export const MONEY = Prisma.sql`
  SELECT r."documentId", d."customerId", r.date, r."bankFee" * r.rate AS fee, r."baseAmount" - r.amount * d.rate AS exchange
    FROM "SalesReceipt" r JOIN "SalesDocument" d ON d.id = r."documentId" WHERE r.status = 'VALID'
  UNION ALL
  SELECT r."documentId", d."customerId", r.date, r."bankFee" * r.rate, r.amount * d.rate - r."baseAmount"
    FROM "SalesRefund" r JOIN "SalesDocument" d ON d.id = r."documentId" WHERE r.status = 'VALID'`;

/**
 * 付外币时,付款的汇率和货物、费用入账时的汇率不一样,差的那部分,本位币。付少了是赚。
 * 采购单专门为某张销售订单买的那几行,按金额比例算给那张订单;费用跟着它挂的订单或发货单;其余的 orderId 是空的,只进经营概况。
 */
export const PAID_EXCHANGE = Prisma.sql`
  SELECT p.date, COALESCE(bought."documentId", e."orderId", sent."orderId") AS "orderId",
    l.amount * (COALESCE(o.rate, e.rate) - p.rate) * COALESCE(bought.share, sent.share, 1) AS exchange
  FROM "Payment" p JOIN "PaymentLine" l ON l."paymentId" = p.id
  LEFT JOIN "PurchaseOrder" o ON o.id = l."purchaseOrderId"
  LEFT JOIN "Expense" e ON e.id = l."expenseId"
  LEFT JOIN LATERAL (
    SELECT s."documentId", COALESCE(x.amount / NULLIF(sum(x.amount) OVER (), 0), 1.0 / count(*) OVER ()) AS share
    FROM "PurchaseLine" x LEFT JOIN "SalesLine" s ON s.id = x."salesLineId" WHERE x."orderId" = o.id
  ) bought ON true
  LEFT JOIN LATERAL (
    SELECT x."orderId", COALESCE(x.amount * x.rate / NULLIF(sum(x.amount * x.rate) OVER (), 0), 1.0 / count(*) OVER ()) AS share
    FROM "ShipmentLine" x WHERE x."shipmentId" = e."shipmentId"
  ) sent ON true
  WHERE p.status = 'VALID' AND COALESCE(o.rate, e.rate) <> p.rate`;

@Injectable()
export class ProfitService {
  constructor(private readonly db: Db) {}

  /**
   * 按订单算利润,只算已经出货的部分,全部是本位币:
   * 收入是发货单金额减去退货和扣款,成本是出库时的库存成本减去退回来的,费用是直接挂在订单上的,加上发货单费用按货款分摊的,
   * 再加收款和退款的银行手续费。汇兑是收到的钱按收款当天的汇率和按订单汇率折算的差额,可以是负数;
   * 专门为这张订单付给供应商的外币,付款汇率和入账汇率的差额也算在汇兑里。
   * take 给导出用:不分页,从头取这么多条。
   */
  async orders(actor: Actor, query: unknown, take?: number) {
    const { page, pageSize, q, customerId, from, to, status } = parse(listQuery, query);
    const contains = { contains: q, mode: 'insensitive' as const };
    const where: Prisma.SalesDocumentWhereInput = {
      kind: 'ORDER',
      status: { in: ['EFFECTIVE', 'DONE'] },
      customerId,
      customer: ownerScope(actor, 'customer'),
      AND: [
        { OR: [{ lines: { some: { shipmentLines: { some: { shipment: { status: 'SHIPPED' } } } } } }, { expenses: { some: { status: 'VALID' } } }] },
        q ? { OR: [{ code: contains }, { customerName: contains }, { customerCode: contains }, { customerRef: contains }] } : {},
      ],
      ...((from || to) && { date: { ...(from && { gte: toDate(from) }), ...(to && { lte: toDate(to) }) } }),
    };
    const orders = await this.db.salesDocument.findMany({
      where,
      select: {
        id: true, code: true, status: true, date: true, customerCode: true, customerName: true, ownerName: true,
        currencyCode: true, total: true, baseTotal: true, baseCurrencyCode: true,
      },
      orderBy: [{ date: 'desc' }, { code: 'desc' }],
    });
    const sums = new Map((await this.sums(orders.map((o) => o.id))).map((s) => [s.orderId, s]));
    const rows = orders
      .map((o) => {
        const s = sums.get(o.id);
        const [revenue, cost, expense, exchange] = [s?.revenue, s?.cost, s?.expense, s?.exchange].map((v) => new D(v ?? 0).toDecimalPlaces(2)) as [D, D, D, D];
        const profit = revenue.minus(cost).minus(expense).plus(exchange);
        return { o, revenue, cost, expense, exchange, profit };
      })
      .filter((r) => status !== 'LOSS' || r.profit.isNegative());
    const percent = (profit: D, revenue: D) => (revenue.isZero() ? null : profit.times(100).div(revenue).toDecimalPlaces(1).toFixed());
    const total = { revenue: sum(rows.map((r) => r.revenue)), cost: sum(rows.map((r) => r.cost)), expense: sum(rows.map((r) => r.expense)), exchange: sum(rows.map((r) => r.exchange)) };
    const profit = total.revenue.minus(total.cost).minus(total.expense).plus(total.exchange);
    return {
      items: (take ? rows.slice(0, take) : rows.slice((page - 1) * pageSize, page * pageSize)).map(({ o, ...r }) => ({
        id: o.id,
        code: o.code,
        status: o.status,
        date: dayOf(o.date),
        customerCode: o.customerCode,
        customerName: o.customerName,
        ownerName: o.ownerName,
        currencyCode: o.currencyCode,
        total: o.total.toFixed(),
        baseTotal: o.baseTotal!.toFixed(),
        revenue: r.revenue.toFixed(),
        cost: r.cost.toFixed(),
        expense: r.expense.toFixed(),
        exchange: r.exchange.toFixed(),
        profit: r.profit.toFixed(),
        percent: percent(r.profit, r.revenue),
      })),
      total: rows.length,
      totals: {
        revenue: total.revenue.toFixed(),
        cost: total.cost.toFixed(),
        expense: total.expense.toFixed(),
        exchange: total.exchange.toFixed(),
        profit: profit.toFixed(),
        percent: percent(profit, total.revenue),
      },
    };
  }

  private sums(ids: string[]) {
    // share 是这一行占整张发货单货款(本位币)的比例;整张都是 0 元时按行数平分
    return this.db.$queryRaw<Sums[]>`
      WITH line AS (
        SELECT l."orderId", l.id, s."baseTotal", s.id AS shipment,
          COALESCE(l.amount * l.rate / NULLIF(sum(l.amount * l.rate) OVER w, 0), 1.0 / count(*) OVER w) AS share
        FROM "ShipmentLine" l JOIN "Shipment" s ON s.id = l."shipmentId" AND s.status = 'SHIPPED'
        WHERE s.id IN (SELECT "shipmentId" FROM "ShipmentLine" WHERE "orderId" = ANY(${ids}::uuid[]))
        WINDOW w AS (PARTITION BY l."shipmentId")
      ), shipped AS (
        SELECT line."orderId", sum(line."baseTotal" * line.share - COALESCE(r.credit, 0)) AS revenue, sum(COALESCE(c.cost, 0)) AS cost,
          sum(COALESCE(e.amount, 0) * line.share) AS expense
        FROM line
        LEFT JOIN LATERAL (
          SELECT -sum(m.amount) AS cost FROM "StockMove" m JOIN "StockDocument" d ON d.id = m."documentId"
          WHERE m."refId" = line.id AND d.kind IN ('SHIPMENT', 'CUSTOMER_RETURN')
        ) c ON true
        LEFT JOIN LATERAL (
          SELECT sum(x."baseCredit") AS credit FROM "CustomerReturnLine" x JOIN "CustomerReturn" p ON p.id = x."returnId"
          WHERE x."shipmentLineId" = line.id AND p.status = 'DONE'
        ) r ON true
        LEFT JOIN LATERAL (
          SELECT sum(x."baseAmount") AS amount FROM "Expense" x WHERE x."shipmentId" = line.shipment AND x.status = 'VALID'
        ) e ON true
        GROUP BY 1
      ), direct AS (
        SELECT "orderId", sum("baseAmount") AS expense FROM "Expense" WHERE "orderId" = ANY(${ids}::uuid[]) AND status = 'VALID' GROUP BY 1
      ), money AS (
        SELECT m."documentId", sum(m.fee) AS fee, sum(m.exchange) AS exchange FROM (${MONEY}) m WHERE m."documentId" = ANY(${ids}::uuid[]) GROUP BY 1
      ), paid AS (
        SELECT p."orderId", sum(p.exchange) AS exchange FROM (${PAID_EXCHANGE}) p WHERE p."orderId" = ANY(${ids}::uuid[]) GROUP BY 1
      )
      SELECT o.id AS "orderId", COALESCE(s.revenue, 0) AS revenue, COALESCE(s.cost, 0) AS cost,
        COALESCE(s.expense, 0) + COALESCE(d.expense, 0) + COALESCE(m.fee, 0) AS expense, COALESCE(m.exchange, 0) + COALESCE(p.exchange, 0) AS exchange
      FROM unnest(${ids}::uuid[]) o(id)
      LEFT JOIN shipped s ON s."orderId" = o.id LEFT JOIN direct d ON d."orderId" = o.id LEFT JOIN money m ON m."documentId" = o.id
      LEFT JOIN paid p ON p."orderId" = o.id`;
  }

  // ───────────── 锁账 ─────────────

  async period() {
    const p = await this.db.periodLock.findUniqueOrThrow({ where: { id: 1 } });
    return { lockedThrough: dayOf(p.lockedThrough), version: p.version };
  }

  /** 锁到某一天:这天和以前的出入库、付款和费用都不能再录、不能作废。往回改等于解锁,要写原因 */
  async lock(actor: Actor, body: unknown) {
    const { version, lockedThrough, reason } = parse(periodSchema, body);
    if (lockedThrough && lockedThrough > new Date(Date.now() + 86_400_000).toISOString().slice(0, 10)) throw fieldError('lockedThrough', 'futureDate');
    await this.db.$transaction(async (tx) => {
      const before = await tx.periodLock.findUniqueOrThrow({ where: { id: 1 } });
      const old = dayOf(before.lockedThrough);
      if (old && (!lockedThrough || lockedThrough < old) && !reason) throw fieldError('reason', 'required');
      const { count } = await tx.periodLock.updateMany({
        where: { id: 1, version },
        data: { lockedThrough: lockedThrough ? toDate(lockedThrough) : null, version: { increment: 1 } },
      });
      if (count === 0) throw conflict();
      if (old === lockedThrough) return;
      await writeAudit(tx, actor, {
        entity: 'period-lock',
        entityId: '1',
        label: '',
        action: 'UPDATE',
        changes: { lockedThrough: [old, lockedThrough], ...(reason && { reason: [null, reason] }) },
      });
    });
    return this.period();
  }
}

@Controller('finance')
export class ProfitController {
  constructor(private readonly profit: ProfitService) {}

  @Need('sales.margin')
  @Get('order-profit')
  orders(@CurrentActor() actor: Actor, @Query() query: unknown) {
    return this.profit.orders(actor, query);
  }

  @Need('period.lock')
  @Get('period')
  period() {
    return this.profit.period();
  }

  @Need('period.lock')
  @Patch('period')
  lock(@CurrentActor() actor: Actor, @Body() body: unknown) {
    return this.profit.lock(actor, body);
  }
}
