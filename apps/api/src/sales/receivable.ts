import type { Db, Tx } from '../db.js';
import { Prisma } from '../generated/prisma/client.js';
import { shippedInFull } from './follow.js';

// 每张订单应收多少、收了多少、什么时候到期。收款、对账单和信用额度都用这一份算法。规则见 docs/sales.md

export interface Receivable {
  id: string;
  code: string;
  status: string;
  date: string;
  deliveryDate: string | null;
  customerName: string;
  ownerName: string;
  currencyCode: string;
  /** 订单金额 */
  total: string;
  /** 应收:货出够或订单完成以后按实际出货的发票算,之前按订单金额 */
  payable: string;
  deposit: string;
  received: string;
  refunded: string;
  /** 退货和扣款 */
  credited: string;
  outstanding: string;
  /** 按付款条件最早一笔还没付的到期日;还没出货就没有 */
  dueDate: string | null;
  /** 已经过期的金额 */
  overdue: string;
  lastDate: string | null;
}

export const RECEIVABLE_COLUMNS = Prisma.sql`
  id, code, status, date::text, "deliveryDate"::text, "customerName", "ownerName", "currencyCode", "lastDate"::text, "dueDate"::text,
  trim_scale(total)::text AS total, trim_scale(payable)::text AS payable, trim_scale(deposit)::text AS deposit,
  trim_scale(received)::text AS received, trim_scale(refunded)::text AS refunded, trim_scale(credited)::text AS credited,
  trim_scale(outstanding)::text AS outstanding, trim_scale(overdue)::text AS overdue`;

/** 一张订单每次出货的发票金额和到期日。费用和折扣按货款分摊到每一行;整张都是 0 元时按行数平分 */
export const shippedOf = (o: Prisma.Sql) => Prisma.sql`
  SELECT s.id, s."shippedOn",
    CASE ${o}.trigger WHEN 'BL_DATE' THEN coalesce(s.etd, s."shippedOn") WHEN 'DELIVERY' THEN coalesce(s.eta, s."shippedOn") ELSE s."shippedOn" END + ${o}.days AS due,
    round(sum(l.amount + (s.total - s."goodsAmount") * CASE WHEN s."goodsAmount" = 0
      THEN 1.0 / (SELECT count(*) FROM "ShipmentLine" z WHERE z."shipmentId" = s.id) ELSE l.amount / s."goodsAmount" END), ${o}.decimals) AS amount
  FROM "ShipmentLine" l JOIN "Shipment" s ON s.id = l."shipmentId" AND s.status = 'SHIPPED'
  WHERE l."orderId" = ${o}.id GROUP BY s.id`;

/**
 * 每张订单一行。到期日按付款条件从实际出货算起:先算每次出货后一共该付到多少(定金全额加上已出部分的余款),
 * 再看收到的钱(加上退货和扣款)付到了哪一次。scope 是客户的数据范围,负责人的别名是 u。
 */
export async function receivableRows(client: Db | Tx, scope: Prisma.Sql, filter: { customerId?: string; orderId?: string; q?: string; /** 只要还没完成的 */ open?: boolean }, today: string) {
  const like = `%${(filter.q ?? '').replace(/[\\%_]/g, '\\$&')}%`;
  const full = await shippedInFull(client);
  return Prisma.sql`
    SELECT p.*, p.payable - p.received - p.credited AS outstanding, t."dueDate", greatest(coalesce(t.overdue, 0), 0) AS overdue
    FROM (
      SELECT o.*, CASE
          WHEN b.billed IS NULL THEN o.total
          WHEN o.status = 'DONE' OR o.id = ANY(${full}::uuid[]) THEN b.billed - o.replaced
          ELSE greatest(o.total, b.billed - o.replaced) END AS payable, b."shippedOn"
      FROM (
        SELECT d.id, d.code, d.status, d.date, d."deliveryDate", d."customerId", d."customerRef", d."customerName", u.name AS "ownerName", d."currencyCode", d."currencyDecimals" AS decimals,
               d.total, d.rate, coalesce(r.received, 0) AS received, coalesce(r.refunded, 0) AS refunded, r."lastDate",
               coalesce(k.credited, 0) AS credited, coalesce(k.replaced, 0) AS replaced,
               coalesce((d."paymentTerm"->>'depositPercent')::numeric, 0) / 100 AS share,
               round(d.total * coalesce((d."paymentTerm"->>'depositPercent')::numeric, 0) / 100, d."currencyDecimals") AS deposit,
               d."paymentTerm"->>'balanceTrigger' AS trigger, coalesce((d."paymentTerm"->>'balanceDays')::int, 0) AS days
        FROM "SalesDocument" d
        JOIN "Customer" c ON c.id = d."customerId"
        JOIN "User" u ON u.id = c."ownerId"
        LEFT JOIN (
          SELECT "documentId", sum(amount) AS received, -coalesce(sum(amount) FILTER (WHERE amount < 0), 0) AS refunded, max(date) FILTER (WHERE amount > 0) AS "lastDate"
          FROM (
            SELECT "documentId", amount, date FROM "SalesReceipt" WHERE status = 'VALID'
            UNION ALL SELECT "documentId", -amount, date FROM "SalesRefund" WHERE status = 'VALID'
          ) m GROUP BY 1
        ) r ON r."documentId" = d.id
        LEFT JOIN (
          SELECT l."orderId", sum(l.credit) FILTER (WHERE NOT p.replace) AS credited, sum(l.credit) FILTER (WHERE p.replace) AS replaced
          FROM "CustomerReturnLine" l JOIN "CustomerReturn" p ON p.id = l."returnId" WHERE p.status = 'DONE' GROUP BY 1
        ) k ON k."orderId" = d.id
        WHERE d.kind = 'ORDER' AND d.status IN ('EFFECTIVE', 'DONE') AND ${scope}
          ${filter.open ? Prisma.sql`AND d.status = 'EFFECTIVE'` : Prisma.empty}
          ${filter.orderId ? Prisma.sql`AND d.id = ${filter.orderId}::uuid` : Prisma.empty}
          ${filter.customerId ? Prisma.sql`AND d."customerId" = ${filter.customerId}::uuid` : Prisma.empty}
          ${filter.q ? Prisma.sql`AND (d.code ILIKE ${like} OR d."customerName" ILIKE ${like} OR d."customerCode" ILIKE ${like} OR d."customerRef" ILIKE ${like})` : Prisma.empty}
      ) o LEFT JOIN LATERAL (SELECT sum(amount) AS billed, max("shippedOn") AS "shippedOn" FROM (${shippedOf(Prisma.sql`o`)}) z) b ON true
    ) p LEFT JOIN LATERAL (
      SELECT min(due) FILTER (WHERE reached > p.received + p.credited + p.replaced) AS "dueDate",
             max(reached) FILTER (WHERE due < ${today}::date) - p.received - p.credited - p.replaced AS overdue
      FROM (
        SELECT due, least(greatest(sum(amount) OVER w, round(p.deposit + (1 - p.share) * sum(amount) OVER w, p.decimals)), p.payable + p.replaced) AS reached
        FROM (${shippedOf(Prisma.sql`p`)}) z WINDOW w AS (ORDER BY due, id)
      ) y
    ) t ON true`;
}

/**
 * 客户付款准不准时:近一年到期的每一次出货,钱是哪一天收够的。没收够又过了期的,按晚到今天算。
 * 预付、退货已经抵掉的不算,因为没有“到期该付”的钱。
 */
export async function paymentHabit(client: Db | Tx, customerId: string, today: string) {
  const [row] = await client.$queryRaw<{ times: number; late: number; average: number | null; longest: number | null }[]>`
    SELECT count(*)::int AS times, (count(*) FILTER (WHERE days > 0))::int AS late,
      round(avg(days) FILTER (WHERE days > 0))::int AS average, max(days) FILTER (WHERE days > 0)::int AS longest
    FROM (
      SELECT coalesce(paid.on, ${today}::date) - m.due AS days
      FROM (${await receivableRows(client, Prisma.sql`true`, { customerId }, today)}) p
      JOIN LATERAL (
        SELECT due, before_due, reached - p.credited - p.replaced AS need FROM (
          SELECT due, lag(reached) OVER (ORDER BY due, reached) AS before_due, reached
          FROM (
            SELECT due, least(greatest(sum(amount) OVER w, round(p.deposit + (1 - p.share) * sum(amount) OVER w, p.decimals)), p.payable + p.replaced) AS reached
            FROM (${shippedOf(Prisma.sql`p`)}) z WINDOW w AS (ORDER BY due, id)
          ) y
        ) x
      ) m ON m.due < ${today}::date AND m.due >= ${today}::date - 365 AND m.need > 0 AND m.need > coalesce(m.before_due, 0) - p.credited - p.replaced
      LEFT JOIN LATERAL (
        SELECT min(date) AS on FROM (
          SELECT date, sum(sum(amount)) OVER (ORDER BY date) AS total FROM (
            SELECT date, amount FROM "SalesReceipt" WHERE status = 'VALID' AND "documentId" = p.id
            UNION ALL SELECT date, -amount FROM "SalesRefund" WHERE status = 'VALID' AND "documentId" = p.id
          ) moved GROUP BY date
        ) c WHERE c.total >= m.need
      ) paid ON true
      WHERE p.share < 1
    ) d`;
  return row!;
}
