import { Controller, Get, Injectable, Query } from '@nestjs/common';
import { can, parseScan, PRODUCT_TYPES } from '@erp/shared';
import { z } from 'zod';
import type { Actor } from '../audit.js';
import { CurrentActor, Need } from '../auth/auth.guard.js';
import { Db } from '../db.js';
import { addDays, D, dayOf, toDate } from '../decimal.js';
import { parse } from '../errors.js';
import { Prisma } from '../generated/prisma/client.js';

// 库龄:仓库里的货放了多久。规则见 docs/stock.md

/** 每一段到多少天为止,最后一段是更久的 */
export const AGE_LIMITS = [30, 90, 180, 365] as const;
/** 多少天没有进出算没动。和经营概况一样 */
export const SLOW_DAYS = 90;
const agingQuery = z.object({
  page: z.coerce.number().int().min(1).max(1_000_000).default(1),
  pageSize: z.coerce.number().int().min(1).max(100).default(20),
  q: z.string().trim().max(100).default(''),
  type: z.enum(PRODUCT_TYPES).optional(),
  /** slow 很久没有进出的;old 有放了半年以上的 */
  show: z.enum(['all', 'slow', 'old']).default('all'),
});

@Injectable()
export class StockAgingService {
  constructor(private readonly db: Db) {}

  /** 先进先出:剩下的货算是最近几次进来的。进货记录不够的(例如盘盈),算在最久的一段 */
  async list(actor: Actor, query: unknown, take?: number) {
    const { page, pageSize, q: typed, type, show } = parse(agingQuery, query);
    const scanned = parseScan(typed);
    const q = `%${(scanned.kind === 'PRODUCT' ? scanned.code : typed).replace(/[\\%_]/g, '\\$&')}%`;
    const showCost = can(actor.permissions, 'stock.cost');
    const today = new Date().toISOString().slice(0, 10);
    const starts = AGE_LIMITS.map((n) => toDate(addDays(today, -n)));
    const part = (i: number) => {
      const newer = i === 0 ? Prisma.sql`true` : Prisma.sql`date < ${starts[i - 1]!}`;
      return Prisma.sql`COALESCE(sum(rest) FILTER (WHERE ${newer} ${i < starts.length ? Prisma.sql`AND date >= ${starts[i]!}` : Prisma.empty}), 0)`;
    };
    const rows = await this.db.$queryRaw<
      {
        id: string; code: string; nameZh: string; nameEn: string; spec: string; type: string; unitCode: string; quantity: D; amount: D;
        p0: D; p1: D; p2: D; p3: D; p4: D; oldest: Date | null; lastOut: Date | null; used: D; total: number; sums: string[];
      }[]
    >`
      WITH arrivals AS (
        SELECT m."productId", d.date, sum(m.quantity) AS quantity,
          sum(sum(m.quantity)) OVER (PARTITION BY m."productId" ORDER BY d.date DESC) AS upto
        FROM "StockMove" m JOIN "StockDocument" d ON d.id = m."documentId"
        WHERE d.kind IN ('IN', 'PURCHASE', 'FINISH') AND m.quantity > 0 AND d."reversalOfId" IS NULL
          AND NOT EXISTS (SELECT 1 FROM "StockDocument" r WHERE r."reversalOfId" = d.id)
        GROUP BY 1, 2
      ), layers AS (
        SELECT v."productId", a.date, LEAST(a.quantity, v.quantity - a.upto + a.quantity) AS rest
        FROM "StockValue" v JOIN arrivals a ON a."productId" = v."productId" WHERE v.quantity > a.upto - a.quantity
      ), ages AS (
        SELECT "productId", min(date) AS oldest, sum(rest) AS known, ${part(0)} AS p0, ${part(1)} AS p1, ${part(2)} AS p2, ${part(3)} AS p3, ${part(4)} AS p4
        FROM layers GROUP BY 1
      ), used AS (
        SELECT m."productId", max(d.date) FILTER (WHERE m.quantity < 0 AND d.kind IN ('SHIPMENT', 'ISSUE', 'OUT')) AS "lastOut",
          max(d.date) FILTER (WHERE m.quantity <> 0 AND d.kind NOT IN ('TRANSFER', 'COUNT')) AS "lastMove",
          GREATEST(0, COALESCE(-sum(m.quantity) FILTER (WHERE d.kind IN ('SHIPMENT', 'ISSUE', 'OUT', 'MATERIAL_RETURN', 'CUSTOMER_RETURN') AND d.date > ${toDate(addDays(today, -SLOW_DAYS))}), 0)) AS used
        FROM "StockMove" m JOIN "StockDocument" d ON d.id = m."documentId" GROUP BY 1
      ), found AS (
        SELECT p.id, p.code, p."nameZh", p."nameEn", p.spec, p.type, p."unitCode", v.quantity, v.amount, a.oldest,
          COALESCE(a.p0, 0) AS p0, COALESCE(a.p1, 0) AS p1, COALESCE(a.p2, 0) AS p2, COALESCE(a.p3, 0) AS p3,
          COALESCE(a.p4, 0) + v.quantity - COALESCE(a.known, 0) AS p4, u."lastOut", u.used
        FROM "StockValue" v JOIN "Product" p ON p.id = v."productId" JOIN used u ON u."productId" = p.id LEFT JOIN ages a ON a."productId" = p.id
        WHERE v.quantity > 0 ${type ? Prisma.sql`AND p.type = ${type}` : Prisma.empty}
          ${typed ? Prisma.sql`AND (p.code ILIKE ${q} OR p."nameZh" ILIKE ${q} OR p."nameEn" ILIKE ${q} OR p.spec ILIKE ${q} OR p.barcode ILIKE ${q})` : Prisma.empty}
          ${show === 'slow' ? Prisma.sql`AND u."lastMove" < ${toDate(addDays(today, -SLOW_DAYS))}` : Prisma.empty}
      ), kept AS (SELECT * FROM found ${show === 'old' ? Prisma.sql`WHERE p3 + p4 > 0` : Prisma.empty})
      SELECT k.*, count(*) OVER ()::int AS total,
        ARRAY[sum(amount * p0 / quantity) OVER (), sum(amount * p1 / quantity) OVER (), sum(amount * p2 / quantity) OVER (), sum(amount * p3 / quantity) OVER (), sum(amount * p4 / quantity) OVER ()]::text[] AS sums
      FROM kept k
      ORDER BY ${showCost ? Prisma.sql`amount * (p3 + p4) / quantity DESC, amount DESC` : Prisma.sql`(p3 + p4) / quantity DESC`}, oldest NULLS FIRST, code
      LIMIT ${take ?? pageSize} OFFSET ${take ? 0 : (page - 1) * pageSize}`;
    return {
      items: rows.map((r) => {
        const used = new D(r.used);
        return {
          id: r.id, code: r.code, nameZh: r.nameZh, nameEn: r.nameEn, spec: r.spec, type: r.type, unitCode: r.unitCode,
          quantity: new D(r.quantity).toFixed(),
          parts: [r.p0, r.p1, r.p2, r.p3, r.p4].map((p) => new D(p).toFixed()),
          oldest: dayOf(r.oldest),
          lastOut: dayOf(r.lastOut),
          used: used.toFixed(),
          // 按最近 90 天的用量,还够用多少天
          enough: used.isZero() ? null : new D(r.quantity).times(SLOW_DAYS).div(used).toDecimalPlaces(0, D.ROUND_FLOOR).toNumber(),
          ...(showCost && { value: new D(r.amount).toDecimalPlaces(2).toFixed() }),
        };
      }),
      total: rows[0]?.total ?? 0,
      ...(showCost && { values: (rows[0]?.sums ?? AGE_LIMITS.map(() => '0').concat('0')).map((v) => new D(v).toDecimalPlaces(2).toFixed()) }),
    };
  }
}

@Controller('stock/aging')
export class StockAgingController {
  constructor(private readonly aging: StockAgingService) {}

  @Need('stock.view')
  @Get()
  list(@CurrentActor() actor: Actor, @Query() query: unknown) {
    return this.aging.list(actor, query);
  }
}
