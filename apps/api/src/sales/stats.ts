import { Controller, Get, Injectable, Query } from '@nestjs/common';
import { can, COMPARE_BY, COMPARE_FILTERS, day, id as idField, type Permission } from '@erp/shared';
import { z } from 'zod';
import type { Actor } from '../audit.js';
import { CurrentActor, Need } from '../auth/auth.guard.js';
import { ownerScopeSql } from '../auth/scope.js';
import { Db } from '../db.js';
import { addDays, toDate } from '../decimal.js';
import { parse } from '../errors.js';
import { Prisma } from '../generated/prisma/client.js';
import { nextDeliverySql } from './follow.js';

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
const compareQuery = z
  .object({
    by: z.enum(COMPARE_BY).default('customer'),
    status: z.enum(COMPARE_FILTERS).default('ALL'),
    from: day(),
    to: day(),
    q: z.string().trim().max(100).default(''),
    page: z.coerce.number().int().min(1).max(1_000_000).default(1),
    pageSize: z.coerce.number().int().min(1).max(100).default(20),
  })
  .refine((v) => v.to >= v.from, { path: ['to'], error: 'beforeDate' });
const boughtQuery = z
  .object({ customerId: idField().optional(), productId: idField().optional(), today: day().default(() => new Date().toISOString().slice(0, 10)) })
  .refine((v) => Boolean(v.customerId) !== Boolean(v.productId), { path: ['customerId'], error: 'required' });
/** from 是那一周的第一天 */
const weekQuery = z.object({ from: day(), today: day().default(() => new Date().toISOString().slice(0, 10)) });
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
    const [[total], months, customers, owners, countries, sources, products, categories, quotations, inquiries, margin, delivery, shipped, company] = await Promise.all([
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
      // 按产品现在的分类
      this.db.$queryRaw<Group[]>`
        WITH o AS (${orders})
        SELECT coalesce(c.id::text, '') AS id, coalesce(c."nameZh", '') AS "nameZh", coalesce(nullif(c."nameEn", ''), c."nameZh", '') AS "nameEn", count(DISTINCT o.id)::int AS count,
               round(sum(CASE WHEN o."goodsAmount" = 0 THEN 0 ELSE l.amount * o.rate * (o."goodsAmount" - o.discount) / o."goodsAmount" END), 0)::text AS amount
        FROM o JOIN "SalesLine" l ON l."documentId" = o.id JOIN "Product" p ON p.id = l."productId" LEFT JOIN "ProductCategory" c ON c.id = p."categoryId"
        GROUP BY c.id ORDER BY sum(CASE WHEN o."goodsAmount" = 0 THEN 0 ELSE l.amount * o.rate * (o."goodsAmount" - o.discount) / o."goodsAmount" END) DESC, 1 LIMIT 10`,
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
      categories,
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

  /** 每个客户、产品或业务员这段时间和去年同一段时间的订单金额。变化大的排前面 */
  async compare(actor: Actor, query: unknown, take?: number) {
    const { by, status, from, to, q, page, pageSize } = parse(compareQuery, query);
    const [year] = await this.db.$queryRaw<{ from: string; to: string }[]>`
      SELECT (${from}::date - interval '1 year')::date::text AS from, (${to}::date - interval '1 year')::date::text AS to`;
    // 先在每行标好金额,now 和 before 可以重叠(选的时间超过一年时)
    const now = Prisma.sql`r.date BETWEEN ${from}::date AND ${to}::date`;
    const before = Prisma.sql`r.date BETWEEN ${year!.from}::date AND ${year!.to}::date`;
    const orders = this.documents(actor, 'ORDER', { from: year!.from, to, today: to });
    const plain = Prisma.sql`'' AS "nameEn", NULL::text AS "unitCode", NULL::numeric AS quantity, o."baseTotal" AS amount`;
    const source = {
      customer: Prisma.sql`SELECT o.id AS doc, o.date, o.code AS "docCode", o."customerId"::text AS id, o."customerCode" AS code, o."customerName" AS "nameZh", ${plain} FROM (${orders}) o`,
      owner: Prisma.sql`SELECT o.id AS doc, o.date, o.code AS "docCode", o."ownerName" AS id, '' AS code, o."ownerName" AS "nameZh", ${plain} FROM (${orders}) o`,
      // 产品的金额和汇总页一样,把整单折扣分摊进去
      product: Prisma.sql`SELECT o.id AS doc, o.date, o.code AS "docCode", l."productId"::text AS id, l."productCode" AS code, l."nameZh", l."nameEn", l."unitCode", l.quantity,
        CASE WHEN o."goodsAmount" = 0 THEN 0 ELSE l.amount * o.rate * (o."goodsAmount" - o.discount) / o."goodsAmount" END AS amount
        FROM (${orders}) o JOIN "SalesLine" l ON l."documentId" = o.id`,
      category: Prisma.sql`SELECT o.id AS doc, o.date, o.code AS "docCode", coalesce(c.id::text, '') AS id, coalesce(c.code, '') AS code, coalesce(c."nameZh", '') AS "nameZh", coalesce(c."nameEn", '') AS "nameEn", NULL::text AS "unitCode", NULL::numeric AS quantity,
        CASE WHEN o."goodsAmount" = 0 THEN 0 ELSE l.amount * o.rate * (o."goodsAmount" - o.discount) / o."goodsAmount" END AS amount
        FROM (${orders}) o JOIN "SalesLine" l ON l."documentId" = o.id JOIN "Product" p ON p.id = l."productId" LEFT JOIN "ProductCategory" c ON c.id = p."categoryId"`,
    }[by];
    const filter = {
      ALL: Prisma.sql`true`,
      DOWN: Prisma.sql`g.amount < g.previous AND g.count > 0`,
      UP: Prisma.sql`g.amount > g.previous AND g."previousCount" > 0`,
      LOST: Prisma.sql`g.count = 0`,
      NEW: Prisma.sql`g."previousCount" = 0`,
    }[status];
    const like = `%${q.replace(/[\\%_]/g, '\\$&')}%`;
    // 名称用最近一张单据上的
    const latest = (column: string) => Prisma.raw(`(array_agg(r."${column}" ORDER BY r.date DESC, r."docCode" DESC))[1] AS "${column}"`);
    const rows = Prisma.sql`
      SELECT * FROM (
        SELECT r.id, ${latest('code')}, ${latest('nameZh')}, ${latest('nameEn')}, ${latest('unitCode')},
          sum(r.quantity) FILTER (WHERE ${now}) AS quantity, sum(r.quantity) FILTER (WHERE ${before}) AS "previousQuantity",
          coalesce(sum(r.amount) FILTER (WHERE ${now}), 0) AS amount, coalesce(sum(r.amount) FILTER (WHERE ${before}), 0) AS previous,
          (count(DISTINCT r.doc) FILTER (WHERE ${now}))::int AS count, (count(DISTINCT r.doc) FILTER (WHERE ${before}))::int AS "previousCount", max(r.date) AS last
        FROM (${source}) r GROUP BY r.id
      ) g WHERE g.count + g."previousCount" > 0 AND ${filter} AND (g.code ILIKE ${like} OR g."nameZh" ILIKE ${like} OR g."nameEn" ILIKE ${like})`;
    const [items, [sum], company] = await Promise.all([
      this.db.$queryRaw<Record<string, unknown>[]>`
        SELECT id, code, "nameZh", "nameEn", "unitCode", count, "previousCount", last::text,
          CASE WHEN "unitCode" IS NOT NULL THEN trim_scale(coalesce(quantity, 0))::text END AS quantity,
          CASE WHEN "unitCode" IS NOT NULL THEN trim_scale(coalesce("previousQuantity", 0))::text END AS "previousQuantity",
          round(amount, 0)::text AS amount, round(previous, 0)::text AS previous, round(amount - previous, 0)::text AS change,
          round((amount - previous) / nullif(previous, 0) * 100, 0)::text AS percent
        FROM (${rows}) x ORDER BY abs(amount - previous) DESC, code, id LIMIT ${take ?? pageSize} OFFSET ${take ? 0 : (page - 1) * pageSize}`,
      this.db.$queryRaw<{ total: number; amount: string; previous: string }[]>`
        SELECT count(*)::int AS total, round(coalesce(sum(amount), 0), 0)::text AS amount, round(coalesce(sum(previous), 0), 0)::text AS previous FROM (${rows}) x`,
      this.db.company.findUniqueOrThrow({ where: { id: 1 }, select: { baseCurrencyCode: true } }),
    ]);
    return { items, ...sum!, ...company, previousFrom: year!.from, previousTo: year!.to };
  }

  /**
   * 该返单了却没下单的客户。下过 3 天以上单的按他自己的习惯:超过平均间隔的 1.5 倍(最少 30 天,最多 180 天);
   * 下得少的按 90 天。已经约好下次联系的不列,那边会提醒
   */
  async quiet(actor: Actor, query: unknown) {
    const { today } = parse(quietQuery, query);
    const usual = Prisma.sql`CASE WHEN count(DISTINCT d.date) >= 3 THEN round((max(d.date) - min(d.date))::numeric / (count(DISTINCT d.date) - 1))::int END`;
    const rows = Prisma.sql`
      SELECT c.id, c.code, c.name, u.name AS "ownerName", max(d.date) AS last, count(*)::int AS count, sum(d."baseTotal") AS amount, ${usual} AS usual
      FROM "Customer" c
      JOIN "User" u ON u.id = c."ownerId"
      JOIN "SalesDocument" d ON d."customerId" = c.id AND d.kind = 'ORDER' AND d.status IN ('EFFECTIVE', 'DONE')
      WHERE c.active AND ${ownerScopeSql(actor, 'customer', Prisma.sql`u`)}
        AND NOT EXISTS (SELECT 1 FROM "CustomerFollowUp" f WHERE f."customerId" = c.id AND f.status = 'VALID' AND f."nextDate" >= ${today}::date)
      GROUP BY c.id, u.name
      HAVING ${today}::date - max(d.date) > CASE WHEN count(DISTINCT d.date) >= 3 THEN greatest(30, least(180, ${usual} * 1.5)) ELSE ${QUIET_DAYS}::int END`;
    const [items, [count]] = await Promise.all([
      this.db.$queryRaw`
        SELECT id, code, name, "ownerName", last::text, (${today}::date - last)::int AS days, usual, count, round(amount, 0)::text AS amount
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
        SELECT o.id, o.status,
               bool_and(coalesce(out.quantity, 0) >= l.quantity * (100 - o."tolerancePercent") / 100) AS complete,
               bool_or(out.last > coalesce(l."deliveryDate", o."deliveryDate")) AS "lateLine",
               bool_or(coalesce(out.quantity, 0) < l.quantity * (100 - o."tolerancePercent") / 100 AND coalesce(l."deliveryDate", o."deliveryDate") < ${today}::date) AS "lateOpen"
        FROM o JOIN "SalesLine" l ON l."documentId" = o.id LEFT JOIN out ON out."salesLineId" = l.id
        WHERE o."deliveryDate" IS NOT NULL GROUP BY o.id, o.status
      )
      SELECT (count(*) FILTER (WHERE (complete OR status = 'DONE') AND NOT "lateLine"))::int AS "onTime",
             (count(*) FILTER (WHERE ((complete OR status = 'DONE') AND "lateLine")
               OR (NOT complete AND status = 'EFFECTIVE' AND "lateOpen")))::int AS late
      FROM each`;
    return row!;
  }

  /** 一周小结:做了什么、和上一周比、每个业务员各做了多少,以及接下来七天要交的货。客户的事都算在现在的负责人头上 */
  async week(actor: Actor, query: unknown) {
    const { from, today } = parse(weekQuery, query);
    const see = (p: Permission) => can(actor.permissions, p);
    const document = (kind: string, name: string) => Prisma.sql`SELECT ${name} AS kind, "customerId", NULL::uuid AS "ownerId", date, "baseTotal" AS amount FROM "SalesDocument" WHERE kind = ${kind} AND status IN ('EFFECTIVE', 'DONE')`;
    const parts = [
      see('inquiry.view') && Prisma.sql`SELECT 'inquiry' AS kind, "customerId", "ownerId", date, 0 AS amount FROM "Inquiry" WHERE status <> 'VOID' AND "closeReason" IS DISTINCT FROM 'SPAM'`,
      see('customer.view') && Prisma.sql`SELECT 'followUp', "customerId", NULL::uuid, date, 0 FROM "CustomerFollowUp" WHERE status = 'VALID'`,
      see('sample.view') && Prisma.sql`SELECT 'sample', "customerId", NULL::uuid, "sentDate", 0 FROM "Sample" WHERE status <> 'VOID' AND "sentDate" IS NOT NULL`,
      see('quotation.view') && document('QUOTATION', 'quotation'),
      document('ORDER', 'order'),
      see('shipment.view') && Prisma.sql`SELECT 'shipment', "customerId", NULL::uuid, "shippedOn", "baseTotal" FROM "Shipment" WHERE status = 'SHIPPED'`,
      Prisma.sql`SELECT 'receipt', d."customerId", NULL::uuid, r.date, r."baseAmount" FROM "SalesReceipt" r JOIN "SalesDocument" d ON d.id = r."documentId" WHERE r.status = 'VALID'`,
    ].filter((x): x is Prisma.Sql => Boolean(x));
    const scoped = Prisma.sql`${ownerScopeSql(actor, 'customer', Prisma.sql`u`)}`;
    const [rows, orders, due, company] = await Promise.all([
      this.db.$queryRaw<{ kind: string; ownerId: string; ownerName: string; count: number; amount: string; beforeCount: number; beforeAmount: string }[]>`
        SELECT e.kind, u.id AS "ownerId", u.name AS "ownerName",
          (count(*) FILTER (WHERE e.date >= ${from}::date))::int AS count, round(coalesce(sum(e.amount) FILTER (WHERE e.date >= ${from}::date), 0), 0)::text AS amount,
          (count(*) FILTER (WHERE e.date < ${from}::date))::int AS "beforeCount", round(coalesce(sum(e.amount) FILTER (WHERE e.date < ${from}::date), 0), 0)::text AS "beforeAmount"
        FROM (${Prisma.join(parts, ' UNION ALL ')}) e
        LEFT JOIN "Customer" c ON c.id = e."customerId" JOIN "User" u ON u.id = coalesce(c."ownerId", e."ownerId")
        WHERE e.date BETWEEN ${from}::date - 7 AND ${from}::date + 6 AND ${scoped}
        GROUP BY e.kind, u.id`,
      this.db.$queryRaw<Record<string, unknown>[]>`
        WITH o AS (${this.documents(actor, 'ORDER', { from, to: addDays(from, 6), today })})
        SELECT id, code, date::text AS date, "customerName", "ownerName", "currencyCode", trim_scale(total)::text AS total FROM o ORDER BY "baseTotal" DESC, code LIMIT 8`,
      this.db.$queryRaw<{ id: string; code: string; customerName: string; date: string; total: number }[]>`
        SELECT d.id, d.code, d."customerName", x.date, (count(*) OVER ())::int AS total
        FROM (${nextDeliverySql({ until: toDate(addDays(today, 7)) })}) x
        JOIN "SalesDocument" d ON d.id = x.id JOIN "Customer" c ON c.id = d."customerId" JOIN "User" u ON u.id = c."ownerId"
        WHERE ${scoped} ORDER BY x.date, d.code LIMIT 8`,
      this.db.company.findUniqueOrThrow({ where: { id: 1 }, select: { baseCurrencyCode: true } }),
    ]);
    const kinds = ['inquiry', 'followUp', 'sample', 'quotation', 'order', 'shipment', 'receipt'] as const;
    const allowed = { inquiry: see('inquiry.view'), followUp: see('customer.view'), sample: see('sample.view'), quotation: see('quotation.view'), order: true, shipment: see('shipment.view'), receipt: true };
    const add = (list: string[]) => list.reduce((a, b) => a.plus(b), new Prisma.Decimal(0)).toFixed();
    const owners = [...new Map(rows.filter((r) => r.count > 0).map((r) => [r.ownerId, r.ownerName]))].map(([id, name]) => ({
      id,
      name,
      ...Object.fromEntries(rows.filter((r) => r.ownerId === id).map((r) => [r.kind, { count: r.count, amount: r.amount }])),
    }));
    return {
      ...company,
      from,
      to: addDays(from, 6),
      totals: kinds.filter((k) => allowed[k]).map((kind) => {
        const mine = rows.filter((r) => r.kind === kind);
        return { kind, count: mine.reduce((n, r) => n + r.count, 0), amount: add(mine.map((r) => r.amount)), beforeCount: mine.reduce((n, r) => n + r.beforeCount, 0), beforeAmount: add(mine.map((r) => r.beforeAmount)) };
      }),
      owners: owners.sort((a, b) => a.name.localeCompare(b.name, 'zh')),
      orders,
      due: { total: due[0]?.total ?? 0, items: due.map(({ total: _, ...r }) => r) },
    };
  }

  /** 一个客户买过哪些产品,或者一个产品有哪些客户买过:一共多少、近一年和再前一年多少、最近一次的价格 */
  async bought(actor: Actor, query: unknown) {
    const { customerId, productId, today } = parse(boughtQuery, query);
    const other = customerId ? Prisma.sql`l."productId"` : Prisma.sql`d."customerId"`;
    const rows = await this.db.$queryRaw<Record<string, unknown>[]>`
      SELECT x.key, x."unitCode", x.times, trim_scale(x.quantity)::text AS quantity,
        trim_scale(x.year)::text AS year, trim_scale(x.before)::text AS before,
        d.id AS "orderId", d.code, d.date::text AS date, d."currencyCode", trim_scale(l."unitPrice")::text AS "unitPrice", l."customerItemNo",
        json_build_object('id', p.id, 'code', p.code, 'nameZh', p."nameZh", 'nameEn', p."nameEn", 'spec', p.spec, 'type', p.type, 'unitCode', p."unitCode", 'imageId', p."imageId", 'active', p.active) AS product,
        json_build_object('id', c.id, 'code', c.code, 'name', c.name) AS customer
      FROM (
        SELECT ${other} || ':' || l."unitCode" AS key, l."unitCode", count(DISTINCT d.id)::int AS times, sum(l.quantity) AS quantity,
          coalesce(sum(l.quantity) FILTER (WHERE d.date > ${today}::date - 365), 0) AS year,
          coalesce(sum(l.quantity) FILTER (WHERE d.date <= ${today}::date - 365 AND d.date > ${today}::date - 730), 0) AS before,
          (array_agg(l.id ORDER BY d.date DESC, d.code DESC, l.position))[1] AS last
        FROM "SalesLine" l JOIN "SalesDocument" d ON d.id = l."documentId"
        JOIN "Customer" c ON c.id = d."customerId" JOIN "User" u ON u.id = c."ownerId"
        WHERE d.kind = 'ORDER' AND d.status IN ('EFFECTIVE', 'DONE') AND ${ownerScopeSql(actor, 'customer', Prisma.sql`u`)}
          AND ${customerId ? Prisma.sql`d."customerId" = ${customerId}::uuid` : Prisma.sql`l."productId" = ${productId}::uuid`}
        GROUP BY ${other}, l."unitCode"
      ) x
      JOIN "SalesLine" l ON l.id = x.last JOIN "SalesDocument" d ON d.id = l."documentId"
      JOIN "Product" p ON p.id = l."productId" JOIN "Customer" c ON c.id = d."customerId"
      ORDER BY d.date DESC, d.code DESC, l.position LIMIT 500`;
    return rows;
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
    return this.db.$queryRaw<{ source: string; count: number; quoted: number; ordered: number; days: string | null }[]>`
      SELECT coalesce(i.source, '') AS source, count(*)::int AS count, (count(*) FILTER (WHERE i.status = 'QUOTED'))::int AS quoted,
             (count(*) FILTER (WHERE EXISTS (
               SELECT 1 FROM "SalesDocument" s WHERE s."sourceId" = i."quotationId" AND s.status <> 'VOID')))::int AS ordered,
             trim_scale(round(avg(greatest(q.date - i.date, 0)) FILTER (WHERE i.status = 'QUOTED'), 1))::text AS days
      FROM "Inquiry" i LEFT JOIN "SalesDocument" q ON q.id = i."quotationId" LEFT JOIN "Customer" c ON c.id = i."customerId"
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

  @Need('order.view')
  @Get('compare')
  compare(@CurrentActor() actor: Actor, @Query() query: unknown) {
    return this.stats.compare(actor, query);
  }

  @Need('order.view', 'customer.view')
  @Get('quiet')
  quiet(@CurrentActor() actor: Actor, @Query() query: unknown) {
    return this.stats.quiet(actor, query);
  }

  @Need('order.view')
  @Get('week')
  week(@CurrentActor() actor: Actor, @Query() query: unknown) {
    return this.stats.week(actor, query);
  }

  @Need('order.view')
  @Get('bought')
  bought(@CurrentActor() actor: Actor, @Query() query: unknown) {
    return this.stats.bought(actor, query);
  }

  @Need('order.view')
  @Get()
  get(@CurrentActor() actor: Actor, @Query() query: unknown) {
    return this.stats.get(actor, query);
  }
}
