import { Controller, Get, Injectable, Query } from '@nestjs/common';
import { can, day, id as idField } from '@erp/shared';
import { z } from 'zod';
import type { Actor } from '../audit.js';
import { CurrentActor, Need } from '../auth/auth.guard.js';
import { ownerScopeSql } from '../auth/scope.js';
import { Db } from '../db.js';
import { parse } from '../errors.js';
import { Prisma } from '../generated/prisma/client.js';

// 销售汇总。只算已生效和已完成的订单,金额一律用单据上抄下的汇率换成本位币。规则见 docs/sales.md

const statsQuery = z.object({
  from: day().optional(),
  to: day().optional(),
  customerId: idField().optional(),
  /** 使用者那里的今天,用来判断过了交期没有 */
  today: day().default(() => new Date().toISOString().slice(0, 10)),
});
/** 使用者那里的今天 */
const quietQuery = z.object({ today: day().default(() => new Date().toISOString().slice(0, 10)) });
const QUIET_DAYS = 90;
type Filter = z.output<typeof statsQuery>;

interface Group {
  id: string;
  nameZh: string;
  nameEn: string;
  count: number;
  amount: string;
}

@Injectable()
export class SalesStatsService {
  constructor(private readonly db: Db) {}

  async get(actor: Actor, query: unknown) {
    const filter = parse(statsQuery, query);
    const orders = this.documents(actor, 'ORDER', filter);
    const group = (id: Prisma.Sql, name: Prisma.Sql) => this.db.$queryRaw<Group[]>`
      WITH o AS (${orders})
      SELECT ${id} AS id, ${name} AS "nameZh", ${name} AS "nameEn", count(*)::int AS count, round(sum("baseTotal"), 0)::text AS amount
      FROM o GROUP BY 1 ORDER BY sum("baseTotal") DESC, 1 LIMIT 10`;
    const [[total], months, customers, owners, countries, sources, products, quotations, inquiries, margin, delivery, shipped, company] = await Promise.all([
      this.db.$queryRaw<{ count: number; amount: string; customerCount: number; open: number; openAmount: string }[]>`
        WITH o AS (${orders})
        SELECT count(*)::int AS count, round(coalesce(sum("baseTotal"), 0), 0)::text AS amount,
               count(DISTINCT "customerId")::int AS "customerCount",
               (count(*) FILTER (WHERE status = 'EFFECTIVE'))::int AS open,
               round(coalesce(sum("baseTotal") FILTER (WHERE status = 'EFFECTIVE'), 0), 0)::text AS "openAmount"
        FROM o`,
      this.db.$queryRaw<{ month: string; count: number; amount: string }[]>`
        WITH o AS (${orders})
        SELECT to_char(date, 'YYYY-MM') AS month, count(*)::int AS count, round(sum("baseTotal"), 0)::text AS amount
        FROM o GROUP BY 1 ORDER BY 1`,
      // 名称用最近一张单据上的
      group(Prisma.sql`"customerId"::text`, Prisma.sql`(array_agg("customerName" ORDER BY date DESC, code DESC))[1]`),
      group(Prisma.sql`"ownerName"`, Prisma.sql`"ownerName"`),
      group(Prisma.sql`"customerCountry"`, Prisma.sql`"customerCountry"`),
      // 客户资料上现在的来源,没填的是空字串
      group(Prisma.sql`"customerSource"`, Prisma.sql`"customerSource"`),
      // 整单折扣按金额分摊到每一行,其他费用不算进产品
      this.db.$queryRaw<Group[]>`
        WITH o AS (${orders})
        SELECT l."productId"::text AS id,
               (array_agg(l."productCode" || ' ' || l."nameZh" ORDER BY o.date DESC, o.code DESC))[1] AS "nameZh",
               (array_agg(l."productCode" || ' ' || coalesce(nullif(l."nameEn", ''), l."nameZh") ORDER BY o.date DESC, o.code DESC))[1] AS "nameEn",
               count(DISTINCT o.id)::int AS count,
               round(sum(CASE WHEN o."goodsAmount" = 0 THEN 0 ELSE l.amount * o.rate * (o."goodsAmount" - o.discount) / o."goodsAmount" END), 0)::text AS amount
        FROM o JOIN "SalesLine" l ON l."documentId" = o.id
        GROUP BY 1 ORDER BY sum(CASE WHEN o."goodsAmount" = 0 THEN 0 ELSE l.amount * o.rate * (o."goodsAmount" - o.discount) / o."goodsAmount" END) DESC, 1
        LIMIT 10`,
      can(actor.permissions, 'quotation.view') ? this.quotations(actor, filter) : null,
      can(actor.permissions, 'inquiry.view') ? this.inquiries(actor, filter) : null,
      can(actor.permissions, 'sales.margin') ? this.margin(orders) : null,
      this.delivery(orders, filter.today),
      can(actor.permissions, 'shipment.view') ? this.shipped(actor, filter) : null,
      this.db.company.findUniqueOrThrow({ where: { id: 1 }, select: { baseCurrencyCode: true } }),
    ]);
    return {
      ...company,
      ...total!,
      ...(filter.from && filter.to && { previous: await this.previous(actor, filter) }),
      months,
      customers,
      owners,
      countries,
      sources,
      products,
      ...(quotations && { quotations }),
      ...(inquiries?.length && { inquiries }),
      ...(margin && { margin }),
      delivery,
      ...(shipped && { shipped }),
    };
  }

  /** 去年同一段时间的订单金额,用来比较 */
  private async previous(actor: Actor, filter: Filter) {
    const [year] = await this.db.$queryRaw<{ from: string; to: string }[]>`
      SELECT (${filter.from}::date - interval '1 year')::date::text AS from, (${filter.to}::date - interval '1 year')::date::text AS to`;
    const [row] = await this.db.$queryRaw<{ count: number; amount: string }[]>`
      WITH o AS (${this.documents(actor, 'ORDER', { ...filter, ...year! })})
      SELECT count(*)::int AS count, round(coalesce(sum("baseTotal"), 0), 0)::text AS amount FROM o`;
    return { ...year!, ...row! };
  }

  /** 下过单、但 90 天以上没再下单的客户。已经约好下次联系的不列,那边会提醒 */
  async quiet(actor: Actor, query: unknown) {
    const { today } = parse(quietQuery, query);
    const rows = Prisma.sql`
      SELECT c.id, c.code, c.name, u.name AS "ownerName", max(d.date) AS last, count(*)::int AS count, sum(d."baseTotal") AS amount
      FROM "Customer" c
      JOIN "User" u ON u.id = c."ownerId"
      JOIN "SalesDocument" d ON d."customerId" = c.id AND d.kind = 'ORDER' AND d.status IN ('EFFECTIVE', 'DONE')
      WHERE c.active AND ${ownerScopeSql(actor, 'customer', Prisma.sql`u`)}
        AND NOT EXISTS (SELECT 1 FROM "CustomerFollowUp" f WHERE f."customerId" = c.id AND f.status = 'VALID' AND f."nextDate" >= ${today}::date)
      GROUP BY c.id, u.name
      HAVING max(d.date) < ${today}::date - ${QUIET_DAYS}::int`;
    const [items, [count]] = await Promise.all([
      this.db.$queryRaw`
        SELECT id, code, name, "ownerName", last::text, (${today}::date - last)::int AS days, count, round(amount, 0)::text AS amount
        FROM (${rows}) q ORDER BY q.amount DESC, code LIMIT 10`,
      this.db.$queryRaw<{ total: number }[]>`SELECT count(*)::int AS total FROM (${rows}) q`,
    ]);
    return { items, total: count!.total };
  }

  /** 查询条件里总是带上数据范围 */
  private documents(actor: Actor, kind: 'ORDER' | 'QUOTATION', { from, to, customerId }: Filter) {
    const and = [
      from && Prisma.sql`d.date >= ${from}::date`,
      to && Prisma.sql`d.date <= ${to}::date`,
      customerId && Prisma.sql`d."customerId" = ${customerId}::uuid`,
      ownerScopeSql(actor, 'customer', Prisma.sql`u`),
    ].filter((s): s is Prisma.Sql => Boolean(s));
    return Prisma.sql`
      SELECT d.*, coalesce(c.source, '') AS "customerSource" FROM "SalesDocument" d
      JOIN "Customer" c ON c.id = d."customerId"
      JOIN "User" u ON u.id = c."ownerId"
      WHERE d.kind = ${kind} AND d.status IN ('EFFECTIVE', 'DONE') AND ${Prisma.join(and, ' AND ')}`;
  }

  /** 这段时间的订单按时出完货没有:全部出完的看最后一次出货,没出完的看过了交期没有。还没到交期的不算 */
  private async delivery(orders: Prisma.Sql, today: string) {
    const [row] = await this.db.$queryRaw<{ onTime: number; late: number }[]>`
      WITH o AS (${orders}), out AS (
        SELECT l."orderId", l."salesLineId", sum(l.quantity) AS quantity, max(s."shippedOn") AS last
        FROM "ShipmentLine" l JOIN "Shipment" s ON s.id = l."shipmentId" AND s.status = 'SHIPPED'
        WHERE l."orderId" IN (SELECT id FROM o) GROUP BY 1, 2
      ), each AS (
        SELECT o.id, o.status, o."deliveryDate", max(out.last) AS last,
               bool_and(coalesce(out.quantity, 0) >= l.quantity * (100 - o."tolerancePercent") / 100) AS complete
        FROM o JOIN "SalesLine" l ON l."documentId" = o.id LEFT JOIN out ON out."salesLineId" = l.id
        WHERE o."deliveryDate" IS NOT NULL GROUP BY o.id, o.status, o."deliveryDate"
      )
      SELECT (count(*) FILTER (WHERE (complete OR status = 'DONE') AND last <= "deliveryDate"))::int AS "onTime",
             (count(*) FILTER (WHERE ((complete OR status = 'DONE') AND last > "deliveryDate")
               OR (NOT complete AND status = 'EFFECTIVE' AND "deliveryDate" < ${today}::date)))::int AS late
      FROM each`;
    return row!;
  }

  /** 这段时间实际出了多少货,按发货单的发票金额和汇率。和上面的订单金额是两回事:上个月的订单可以这个月出 */
  private async shipped(actor: Actor, { from, to, customerId }: Filter) {
    const and = [
      Prisma.sql`s.status = 'SHIPPED'`,
      from && Prisma.sql`s."shippedOn" >= ${from}::date`,
      to && Prisma.sql`s."shippedOn" <= ${to}::date`,
      customerId && Prisma.sql`s."customerId" = ${customerId}::uuid`,
      ownerScopeSql(actor, 'customer', Prisma.sql`u`),
    ].filter((x): x is Prisma.Sql => Boolean(x));
    const [row] = await this.db.$queryRaw<{ count: number; amount: string }[]>`
      SELECT count(*)::int AS count, round(coalesce(sum(s."baseTotal"), 0), 0)::text AS amount
      FROM "Shipment" s JOIN "Customer" c ON c.id = s."customerId" JOIN "User" u ON u.id = c."ownerId"
      WHERE ${Prisma.join(and, ' AND ')}`;
    return row!;
  }

  /** 这段时间生效的报价,有多少张转成了订单(不算作废的) */
  private async quotations(actor: Actor, filter: Filter) {
    const [row] = await this.db.$queryRaw<{ count: number; ordered: number }[]>`
      WITH q AS (${this.documents(actor, 'QUOTATION', filter)})
      SELECT count(*)::int AS count,
             (count(*) FILTER (WHERE EXISTS (
               SELECT 1 FROM "SalesDocument" s WHERE s."sourceId" = q.id AND s.status <> 'VOID')))::int AS ordered
      FROM q`;
    const losses = await this.db.$queryRaw<{ reason: string; count: number }[]>`
      WITH q AS (${this.documents(actor, 'QUOTATION', filter)})
      SELECT l.reason, count(*)::int AS count FROM q JOIN "QuotationLoss" l ON l."documentId" = q.id AND l.status = 'VALID'
      GROUP BY 1 ORDER BY 2 DESC, 1`;
    return { ...row!, losses };
  }

  /** 这段时间收到的询盘,按来源看有多少报了价、多少下了单。垃圾询盘不算 */
  private inquiries(actor: Actor, { from, to, customerId }: Filter) {
    const and = [
      Prisma.sql`i.status <> 'VOID' AND i."closeReason" IS DISTINCT FROM 'SPAM'`,
      from && Prisma.sql`i.date >= ${from}::date`,
      to && Prisma.sql`i.date <= ${to}::date`,
      customerId && Prisma.sql`i."customerId" = ${customerId}::uuid`,
      ownerScopeSql(actor, 'customer', Prisma.sql`u`),
    ].filter((s): s is Prisma.Sql => Boolean(s));
    return this.db.$queryRaw<{ source: string; count: number; quoted: number; ordered: number }[]>`
      SELECT coalesce(i.source, '') AS source, count(*)::int AS count, (count(*) FILTER (WHERE i.status = 'QUOTED'))::int AS quoted,
             (count(*) FILTER (WHERE EXISTS (
               SELECT 1 FROM "SalesDocument" s WHERE s."sourceId" = i."quotationId" AND s.status <> 'VOID')))::int AS ordered
      FROM "Inquiry" i LEFT JOIN "Customer" c ON c.id = i."customerId"
      JOIN "User" u ON u.id = coalesce(c."ownerId", i."ownerId")
      WHERE ${Prisma.join(and, ' AND ')}
      GROUP BY 1 ORDER BY 2 DESC, 1`;
  }

  /** 估计利润,只给能看成本的人。有的行没有成本的订单整张不算,免得利润看起来偏高 */
  private async margin(orders: Prisma.Sql) {
    const [row] = await this.db.$queryRaw<{ profit: string | null; percent: string | null; missing: number }[]>`
      WITH o AS (${orders}), m AS (
        SELECT (o."goodsAmount" - o.discount) * o.rate AS revenue, bool_or(l."unitCost" IS NULL) AS missing,
               sum(l."unitCost" * l.quantity) AS cost
        FROM o JOIN "SalesLine" l ON l."documentId" = o.id GROUP BY o.id, o."goodsAmount", o.discount, o.rate
      )
      SELECT round(sum(revenue - cost) FILTER (WHERE NOT missing), 0)::text AS profit,
             round(sum(revenue - cost) FILTER (WHERE NOT missing) / nullif(sum(revenue) FILTER (WHERE NOT missing), 0) * 100, 1)::text AS percent,
             (count(*) FILTER (WHERE missing))::int AS missing
      FROM m`;
    return row!;
  }
}

@Controller('sales-stats')
export class SalesStatsController {
  constructor(private readonly stats: SalesStatsService) {}

  @Need('order.view', 'customer.view')
  @Get('quiet')
  quiet(@CurrentActor() actor: Actor, @Query() query: unknown) {
    return this.stats.quiet(actor, query);
  }

  @Need('order.view')
  @Get()
  get(@CurrentActor() actor: Actor, @Query() query: unknown) {
    return this.stats.get(actor, query);
  }
}
