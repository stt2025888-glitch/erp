import { Controller, Get, Injectable, Query } from '@nestjs/common';
import { can, day } from '@erp/shared';
import { z } from 'zod';
import type { Actor } from '../audit.js';
import { CurrentActor, Need } from '../auth/auth.guard.js';
import { ownerScopeSql } from '../auth/scope.js';
import { Db } from '../db.js';
import { D, toDate } from '../decimal.js';
import { fieldError, parse } from '../errors.js';
import { Prisma } from '../generated/prisma/client.js';
import { seesQuotes } from './bookings.js';

// 出口汇总:按出口日期看已放行的报关单,和这些货的退税;按开船日期看货代。规则见 docs/customs.md

const statsQuery = z.object({ from: day(), to: day() });
const TOP = 10;
type Num = Prisma.Decimal;
const text = (v: Num | null) => new D(v ?? 0).toFixed();

@Injectable()
export class CustomsStatsService {
  constructor(private readonly db: Db) {}

  async stats(actor: Actor, query: unknown) {
    const { from, to } = parse(statsQuery, query);
    if (to < from) throw fieldError('to', 'beforeDate');
    const range = (column: Prisma.Sql) => Prisma.sql`${column} BETWEEN ${toDate(from)} AND ${toDate(to)}`;
    const mine = ownerScopeSql(actor, 'customer', Prisma.sql`u`);
    const released = Prisma.sql`
      SELECT d.id, d."exportedOn", d."destinationCountry", d."fobBase", d.refundable FROM "CustomsDeclaration" d
      JOIN "Shipment" s ON s.id = d."shipmentId" JOIN "Customer" c ON c.id = s."customerId" LEFT JOIN "User" u ON u.id = c."ownerId"
      WHERE d.status = 'RELEASED' AND ${range(Prisma.sql`d."exportedOn"`)} AND ${mine}`;
    const [company, groups, goods, refunds, forwarders] = await Promise.all([
      this.db.company.findUniqueOrThrow({ where: { id: 1 }, select: { baseCurrencyCode: true } }),
      this.db.$queryRaw<{ month: string | null; country: string | null; count: number; amount: Num | null }[]>`
        WITH d AS (${released})
        SELECT to_char(d."exportedOn", 'YYYY-MM') AS month, d."destinationCountry" AS country, count(*)::int AS count, sum(d."fobBase") AS amount
        FROM d GROUP BY GROUPING SETS ((to_char(d."exportedOn", 'YYYY-MM')), (d."destinationCountry"), ()) ORDER BY 1, 4 DESC`,
      this.db.$queryRaw<{ id: string; name: string; count: number; amount: Num }[]>`
        WITH d AS (${released})
        SELECT l."hsCode" AS id, max(l."nameZh") AS name, count(DISTINCT d.id)::int AS count, sum(l."fobBase") AS amount
        FROM d JOIN "DeclarationLine" l ON l."declarationId" = d.id GROUP BY 1 ORDER BY 4 DESC, 1 LIMIT ${TOP}`,
      // 退税金额只有能看退税的人看得到
      can(actor.permissions, 'refund.view')
        ? this.db.$queryRaw<{ month: string; claimed: Num; refunded: Num }[]>`
            WITH d AS (${released})
            SELECT to_char(d."exportedOn", 'YYYY-MM') AS month, sum(l.amount) AS claimed, COALESCE(sum(l.amount) FILTER (WHERE r.status = 'REFUNDED'), 0) AS refunded
            FROM d JOIN "RefundClaimLine" l ON l."declarationId" = d.id JOIN "RefundClaim" r ON r.id = l."claimId" AND r.status IN ('SUBMITTED', 'APPROVED', 'REFUNDED') GROUP BY 1`
        : null,
      // 报价只有能订舱或看费用的人看得到,货代的账单也一样
      seesQuotes(actor)
        ? this.db.$queryRaw<{ id: string; registered: boolean; name: string; asked: number; won: number; shipments: number; days: Num | null; billed: Num | null }[]>`
            WITH b AS (
              SELECT b.id, b."supplierId", b."shipmentId", b.status, b.quotes, s.etd, s.eta, s.forwarder, COALESCE(b."supplierId"::text, s.forwarder) AS key FROM "Booking" b
              JOIN "Shipment" s ON s.id = b."shipmentId" JOIN "Customer" c ON c.id = s."customerId" LEFT JOIN "User" u ON u.id = c."ownerId"
              WHERE b.status <> 'VOID' AND s.status <> 'VOID' AND ${range(Prisma.sql`s.etd`)} AND ${mine}
            ), asked AS (
              SELECT COALESCE(q->>'supplierId', q->>'name') AS key, count(*)::int AS asked, count(*) FILTER (WHERE (q->>'chosen')::boolean)::int AS won
              FROM b, jsonb_array_elements(b.quotes) q GROUP BY 1
            ), used AS (
              SELECT b.key, count(*)::int AS shipments, avg(b.eta - b.etd) AS days,
                sum((SELECT sum(e."baseAmount") FROM "Expense" e WHERE e."shipmentId" = b."shipmentId" AND e.status = 'VALID'
                  AND CASE WHEN b."supplierId" IS NULL THEN e."supplierId" IS NULL AND e."payeeName" = b.forwarder ELSE e."supplierId" = b."supplierId" END)) AS billed
              FROM b WHERE b.status = 'BOOKED' AND b.key <> '' GROUP BY 1
            )
            SELECT key AS id, p.id IS NOT NULL AS registered, COALESCE(p.name, key) AS name, COALESCE(asked.asked, 0) AS asked, COALESCE(asked.won, 0) AS won, COALESCE(used.shipments, 0) AS shipments, round(used.days, 1) AS days, used.billed
            FROM asked FULL JOIN used USING (key) LEFT JOIN "Supplier" p ON p.id::text = key
            WHERE key <> '' ORDER BY shipments DESC, asked DESC, name LIMIT 20`
        : null,
    ]);
    const all = groups.find((g) => g.month === null && g.country === null);
    return {
      baseCurrencyCode: company.baseCurrencyCode,
      count: all?.count ?? 0,
      amount: text(all?.amount ?? null),
      months: groups
        .filter((g) => g.month !== null)
        .map((g) => {
          const r = refunds?.find((x) => x.month === g.month);
          return { month: g.month!, count: g.count, amount: text(g.amount), ...(refunds && { claimed: text(r?.claimed ?? null), refunded: text(r?.refunded ?? null) }) };
        }),
      countries: groups.filter((g) => g.country !== null).slice(0, TOP).map((g) => ({ id: g.country!, name: '', count: g.count, amount: text(g.amount) })),
      goods: goods.map((g) => ({ ...g, amount: text(g.amount) })),
      ...(refunds && { claimed: refunds.reduce((n, r) => n.plus(r.claimed), new D(0)).toFixed(), refunded: refunds.reduce((n, r) => n.plus(r.refunded), new D(0)).toFixed() }),
      ...(forwarders && { forwarders: forwarders.map((f) => ({ ...f, days: f.days === null ? null : new D(f.days).toFixed(), billed: f.billed === null ? null : new D(f.billed).toFixed() })) }),
    };
  }
}

@Controller('customs-stats')
export class CustomsStatsController {
  constructor(private readonly service: CustomsStatsService) {}

  @Need('customs.view')
  @Get()
  stats(@CurrentActor() actor: Actor, @Query() query: unknown) {
    return this.service.stats(actor, query);
  }
}
