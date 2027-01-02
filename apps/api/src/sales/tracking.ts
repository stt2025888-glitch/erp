import { Controller, Get, Injectable, Query } from '@nestjs/common';
import { day, id as idField, TRACKING_FILTERS } from '@erp/shared';
import { z } from 'zod';
import type { Actor } from '../audit.js';
import { CurrentActor, Need } from '../auth/auth.guard.js';
import { ownerScopeSql } from '../auth/scope.js';
import { Db } from '../db.js';
import { D, dayOf } from '../decimal.js';
import { parse } from '../errors.js';
import { Prisma } from '../generated/prisma/client.js';
import { stockTotals } from '../stock/ledger.js';
import { receivableRows } from './receivable.js';

// 跟单:货还没出够的订单走到哪一步了。没有价格和供应商。规则见 docs/sales.md

const listQuery = z.object({
  page: z.coerce.number().int().min(1).max(1_000_000).default(1),
  pageSize: z.coerce.number().int().min(1).max(100).default(20),
  q: z.string().trim().max(100).default(''),
  status: z.enum(TRACKING_FILTERS).default('OPEN'),
  customerId: idField().optional(),
  today: day().default(() => dayOf(new Date())!),
});

const WHERE: Record<(typeof TRACKING_FILTERS)[number], Prisma.Sql> = {
  OPEN: Prisma.sql`true`,
  LATE: Prisma.sql`x.risk = 'LATE'`,
  RISK: Prisma.sql`x.risk <> 'LATE'`,
  NONE: Prisma.sql`x.none > 0`,
  READY: Prisma.sql`x.none + x.arranged = 0`,
  DEPOSIT: Prisma.sql`x."depositDue"`,
};

@Injectable()
export class TrackingService {
  constructor(private readonly db: Db) {}

  async list(actor: Actor, query: unknown) {
    const { page, pageSize, q, status, customerId, today } = parse(listQuery, query);
    const scope = ownerScopeSql(actor, 'customer', Prisma.sql`u`);
    const stock = [...(await stockTotals(this.db)).values()].map((s) => ({ id: s.productId, free: new D(s.usable).minus(s.reserved) })).filter((s) => s.free.greaterThan(0));
    /*
     * 每行明细算到哪一步:出够了 SHIPPED;留好的货够出 READY;加上还能用的库存够出 FREE;
     * 加上专门为它买的、做的够出 ARRANGED;都不够就是 NONE。够不够按溢短装允许的最少数量算。
     */
    const rows = await this.db.$queryRaw<(Record<string, unknown> & { total: number })[]>`
      WITH free AS (
        SELECT * FROM unnest(${stock.map((s) => s.id)}::uuid[], ${stock.map((s) => s.free.toFixed())}::text[]::numeric[]) AS f("productId", quantity)
      ), line AS (
        SELECT l."documentId",
          coalesce(l."deliveryDate", d."deliveryDate") AS due,
          l.quantity * (100 - d."tolerancePercent") / 100 - coalesce(o.quantity, 0) + coalesce(a.quantity, 0) AS need,
          coalesce(r.quantity, 0) AS reserved, coalesce(f.quantity, 0) AS free, coalesce(b.quantity, 0) + coalesce(m.quantity, 0) AS coming,
          greatest(b.date, m.date) AS "comingDate"
        FROM "SalesLine" l
        JOIN "SalesDocument" d ON d.id = l."documentId" AND d.kind = 'ORDER' AND d.status = 'EFFECTIVE'
        LEFT JOIN (
          SELECT x."salesLineId", sum(x.quantity) AS quantity FROM "ShipmentLine" x JOIN "Shipment" s ON s.id = x."shipmentId" AND s.status = 'SHIPPED' GROUP BY 1
        ) o ON o."salesLineId" = l.id
        LEFT JOIN (
          SELECT x."salesLineId", sum(x.quantity) AS quantity FROM "CustomerReturnLine" x JOIN "CustomerReturn" c ON c.id = x."returnId" AND c.replace AND c.status = 'DONE' GROUP BY 1
        ) a ON a."salesLineId" = l.id
        LEFT JOIN "StockReservation" r ON r."salesLineId" = l.id
        LEFT JOIN free f ON f."productId" = l."productId"
        LEFT JOIN (
          SELECT y."salesLineId", sum(y.quantity) AS quantity, max(y."deliveryDate") AS date FROM (
            SELECT p."salesLineId", po."deliveryDate", p.quantity - coalesce((
              SELECT sum(s.quantity) FROM "StockMove" s JOIN "StockDocument" k ON k.id = s."documentId" WHERE s."refId" = p.id AND k.kind IN ('PURCHASE', 'PURCHASE_RETURN')), 0) AS quantity
            FROM "PurchaseLine" p JOIN "PurchaseOrder" po ON po.id = p."orderId" AND po.status = 'EFFECTIVE' WHERE p."salesLineId" IS NOT NULL
          ) y WHERE y.quantity > 0 GROUP BY 1
        ) b ON b."salesLineId" = l.id
        LEFT JOIN (
          SELECT y."salesLineId", sum(y.quantity) AS quantity, max(y."dueDate") AS date FROM (
            SELECT p."salesLineId", p."dueDate", p.quantity - coalesce((
              SELECT sum(s.quantity) FROM "StockMove" s JOIN "StockDocument" k ON k.id = s."documentId" WHERE s."refId" = p.id AND k.kind = 'FINISH'), 0) AS quantity
            FROM "ProductionOrder" p WHERE p.status = 'EFFECTIVE' AND p."salesLineId" IS NOT NULL
          ) y WHERE y.quantity > 0 GROUP BY 1
        ) m ON m."salesLineId" = l.id
      ), step AS (
        SELECT "documentId", "comingDate", due, CASE
            WHEN need <= 0 THEN 'SHIPPED' WHEN reserved >= need THEN 'READY' WHEN reserved + free >= need THEN 'FREE'
            WHEN reserved + free + coming >= need THEN 'ARRANGED' ELSE 'NONE' END AS step
        FROM line
      ), sums AS (
        SELECT "documentId", count(*)::int AS lines,
          count(*) FILTER (WHERE step = 'SHIPPED')::int AS shipped, count(*) FILTER (WHERE step = 'READY')::int AS ready,
          count(*) FILTER (WHERE step = 'FREE')::int AS free, count(*) FILTER (WHERE step = 'ARRANGED')::int AS arranged,
          count(*) FILTER (WHERE step = 'NONE')::int AS none, max("comingDate") FILTER (WHERE step = 'ARRANGED') AS "comingDate",
          min(due) FILTER (WHERE step <> 'SHIPPED') AS due, min(due) FILTER (WHERE step = 'NONE') AS "noneDue",
          bool_or("comingDate" > due) FILTER (WHERE step = 'ARRANGED') AS "comingLate"
        FROM step GROUP BY 1
      ), x AS (
        SELECT p.id, p.code, p."customerId", p."customerName", p."customerRef", p."ownerName", s.due::text AS "deliveryDate", s.lines, s.shipped, s.ready, s.free, s.arranged, s.none,
          s."comingDate"::text, p.deposit > 0 AS "needsDeposit", p.deposit > p.received AS "depositDue", p.overdue > 0 AS overdue,
          CASE WHEN s.due < ${today}::date THEN 'LATE' WHEN s."comingDate" < ${today}::date THEN 'OVERDUE_IN' WHEN s."comingLate" THEN 'COMING_LATE'
            WHEN s."noneDue" <= ${today}::date + 14 THEN 'NOT_ARRANGED' END AS risk,
          k.title AS "taskTitle", k."dueDate"::text AS "taskDue"
        FROM (${await receivableRows(this.db, scope, { customerId, q, open: true }, today)}) p
        JOIN sums s ON s."documentId" = p.id AND s.shipped < s.lines
        LEFT JOIN LATERAL (SELECT title, "dueDate" FROM "OrderTask" t WHERE t."documentId" = p.id AND t.status = 'TODO' ORDER BY "dueDate", "createdAt" LIMIT 1) k ON true
      )
      SELECT *, count(*) OVER ()::int AS total FROM x WHERE ${WHERE[status]}
      ORDER BY "deliveryDate" NULLS LAST, code LIMIT ${pageSize} OFFSET ${(page - 1) * pageSize}`;
    return { items: rows.map(({ total: _, ...r }) => r), total: rows[0]?.total ?? 0 };
  }
}

@Controller('sales-tracking')
export class TrackingController {
  constructor(private readonly tracking: TrackingService) {}

  @Need('order.view', 'stock.view')
  @Get()
  list(@CurrentActor() actor: Actor, @Query() query: unknown) {
    return this.tracking.list(actor, query);
  }
}
