import { Controller, Get, Injectable, Query } from '@nestjs/common';
import { day } from '@erp/shared';
import { z } from 'zod';
import { Need } from '../auth/auth.guard.js';
import { Db } from '../db.js';
import { D, toDate } from '../decimal.js';
import { fieldError, parse } from '../errors.js';
import { Prisma } from '../generated/prisma/client.js';

// 供应商表现:准时、退货和来料检验。规则见 docs/purchase.md

const query = z.object({
  page: z.coerce.number().int().min(1).max(1_000_000).default(1),
  pageSize: z.coerce.number().int().min(1).max(100).default(20),
  q: z.string().trim().max(100).default(''),
  from: day(),
  to: day(),
  sort: z.enum(['amount', 'late', 'returned']).default('amount'),
});
const percent = (part: number | D, whole: number | D) => (new D(whole).isZero() ? null : new D(part).times(100).div(whole).toDecimalPlaces(1).toFixed());

interface PartnerRow {
  id: string;
  code: string;
  name: string;
  orders: number;
  amount: D;
  received: D;
  returned: D;
  onTime: number;
  late: number;
  lateDays: D | null;
  inspections: number;
  failed: number;
  total: number;
  sums: { amount: D; onTime: number; late: number; inspections: number; failed: number };
}

@Injectable()
export class SupplierPerformanceService {
  constructor(private readonly db: Db) {}

  /** 按下单日期。一行货在交货日以前收齐才算准时;还没到交货日也没收齐的不算 */
  async list(input: unknown, take?: number) {
    const { page, pageSize, q, from, to, sort } = parse(query, input);
    if (to < from) throw fieldError('to', 'beforeDate');
    const like = `%${q.replace(/[\\%_]/g, '\\$&')}%`;
    const order = { amount: Prisma.sql`amount DESC`, late: Prisma.sql`late::numeric / NULLIF("onTime" + late, 0) DESC NULLS LAST, late DESC`, returned: Prisma.sql`returned / NULLIF(received, 0) DESC NULLS LAST` }[sort];
    const rows = await this.db.$queryRaw<PartnerRow[]>`
      WITH line AS (
        SELECT o."supplierId", o.id AS "orderId", o."deliveryDate" AS due, l.quantity * l."unitPrice" * o.rate AS amount, l."unitPrice" * o.rate AS price,
          -- 少到一点在允许的溢短装以内就算收齐。已经结束的单按实际收到的算,没收齐就是双方说好不要了
          least(l.quantity * (1 - COALESCE(o."tolerancePercent", 0) / 100), CASE o.status WHEN 'DONE' THEN COALESCE(r.received, 0) END) AS need,
          COALESCE(r.received, 0) AS received, COALESCE(r.returned, 0) AS returned, COALESCE(r."inTime", 0) AS "inTime", r.last
        FROM "PurchaseOrder" o JOIN "PurchaseLine" l ON l."orderId" = o.id
        LEFT JOIN LATERAL (
          SELECT sum(s.quantity) FILTER (WHERE d.kind = 'PURCHASE') AS received, -sum(s.quantity) FILTER (WHERE d.kind = 'PURCHASE_RETURN') AS returned,
            sum(s.quantity) FILTER (WHERE d.kind = 'PURCHASE' AND d.date <= o."deliveryDate") AS "inTime", max(d.date) FILTER (WHERE d.kind = 'PURCHASE') AS last
          FROM "StockMove" s JOIN "StockDocument" d ON d.id = s."documentId"
          WHERE s."refId" = l.id AND d.kind IN ('PURCHASE', 'PURCHASE_RETURN')
        ) r ON true
        WHERE o.status IN ('EFFECTIVE', 'DONE') AND o.date BETWEEN ${toDate(from)} AND ${toDate(to)}
      ), judged AS (
        SELECT *, CASE WHEN need <= 0 OR due IS NULL THEN NULL WHEN "inTime" >= need THEN 'onTime' WHEN received >= need OR due < current_date THEN 'late' END AS result FROM line
      ), bought AS (
        SELECT "supplierId", count(DISTINCT "orderId")::int AS orders, sum(amount) AS amount, sum(received * price) AS received, sum(returned * price) AS returned,
          count(*) FILTER (WHERE result = 'onTime')::int AS "onTime", count(*) FILTER (WHERE result = 'late')::int AS late,
          avg((CASE WHEN received >= need THEN last ELSE current_date END) - due) FILTER (WHERE result = 'late') AS "lateDays"
        FROM judged GROUP BY 1
      ), checked AS (
        SELECT o."supplierId", count(*)::int AS inspections, count(*) FILTER (WHERE i.result <> 'PASS')::int AS failed
        FROM "Inspection" i JOIN "PurchaseOrder" o ON o.id = i."purchaseOrderId"
        WHERE i.status = 'DONE' AND i.date BETWEEN ${toDate(from)} AND ${toDate(to)} GROUP BY 1
      ), found AS (
        SELECT s.id, s.code, s.name, COALESCE(b.orders, 0) AS orders, COALESCE(b.amount, 0) AS amount, COALESCE(b.received, 0) AS received, COALESCE(b.returned, 0) AS returned,
          COALESCE(b."onTime", 0) AS "onTime", COALESCE(b.late, 0) AS late, b."lateDays", COALESCE(c.inspections, 0) AS inspections, COALESCE(c.failed, 0) AS failed
        FROM "Supplier" s LEFT JOIN bought b ON b."supplierId" = s.id LEFT JOIN checked c ON c."supplierId" = s.id
        WHERE (b."supplierId" IS NOT NULL OR c."supplierId" IS NOT NULL) AND (${q} = '' OR s.code ILIKE ${like} OR s.name ILIKE ${like} OR s."shortName" ILIKE ${like})
      )
      SELECT f.*, count(*) OVER ()::int AS total,
        jsonb_build_object('amount', (sum(amount) OVER ())::text, 'onTime', sum("onTime") OVER (), 'late', sum(late) OVER (), 'inspections', sum(inspections) OVER (), 'failed', sum(failed) OVER ()) AS sums
      FROM found f ORDER BY ${order}, code LIMIT ${take ?? pageSize} OFFSET ${take ? 0 : (page - 1) * pageSize}`;
    const { baseCurrencyCode } = await this.db.company.findUniqueOrThrow({ where: { id: 1 }, select: { baseCurrencyCode: true } });
    const all = rows[0]?.sums;
    return {
      from,
      to,
      baseCurrencyCode,
      items: rows.map((r) => ({
        id: r.id, code: r.code, name: r.name, orders: r.orders, amount: new D(r.amount).toDecimalPlaces(2).toFixed(),
        onTime: r.onTime, late: r.late, onTimePercent: percent(r.onTime, r.onTime + r.late), lateDays: r.lateDays === null ? null : new D(r.lateDays).toDecimalPlaces(0).toFixed(),
        returnPercent: percent(r.returned, r.received), inspections: r.inspections, failed: r.failed,
      })),
      total: rows[0]?.total ?? 0,
      ...(all && {
        totals: { amount: new D(all.amount).toDecimalPlaces(2).toFixed(), onTimePercent: percent(Number(all.onTime), Number(all.onTime) + Number(all.late)), inspections: Number(all.inspections), failed: Number(all.failed) },
      }),
    };
  }
}

@Controller('purchase/performance')
export class SupplierPerformanceController {
  constructor(private readonly performance: SupplierPerformanceService) {}

  @Need('purchase.view')
  @Get()
  list(@Query() query: unknown) {
    return this.performance.list(query);
  }
}
