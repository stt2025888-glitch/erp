import { Controller, Get, Injectable, Param, Query } from '@nestjs/common';
import { day, id as idField } from '@erp/shared';
import { z } from 'zod';
import { Need } from '../auth/auth.guard.js';
import { Db } from '../db.js';
import { notFound, parse } from '../errors.js';
import { Prisma } from '../generated/prisma/client.js';

// 供应商和产品资料里的采购情况:每家最近什么价、交货准不准时。只读,都从采购单和收货流水算。规则见 docs/purchase.md

const pricesQuery = z
  .object({
    page: z.coerce.number().int().min(1).max(1_000_000).default(1),
    pageSize: z.coerce.number().int().min(1).max(100).default(20),
    productId: idField().optional(),
    supplierId: idField().optional(),
  })
  .refine((v) => v.productId || v.supplierId, { path: ['productId'], error: 'required' });
/** 使用者那里的今天 */
const summaryQuery = z.object({ today: day().default(() => new Date().toISOString().slice(0, 10)) });

@Injectable()
export class PurchasePricesService {
  constructor(private readonly db: Db) {}

  /** 每个产品在每家供应商最近一次的价格和买过几次。看产品时便宜的排前面,看供应商时最近买的排前面 */
  async list(query: unknown) {
    const { page, pageSize, productId, supplierId } = parse(pricesQuery, query);
    const rows = Prisma.sql`
      SELECT DISTINCT ON (l."productId", o."supplierId") l."productId", o."supplierId", p.code AS "productCode", p."nameZh", p."nameEn", p.type, p."imageId",
             s.name AS "supplierName", s.active AS "supplierActive", o.id AS "orderId", o.code, o.date, o."currencyCode", o."baseCurrencyCode",
             l."unitPrice", l."unitPrice" * o.rate AS base, l.quantity, l."unitCode",
             count(*) OVER (PARTITION BY l."productId", o."supplierId")::int AS count
      FROM "PurchaseLine" l
      JOIN "PurchaseOrder" o ON o.id = l."orderId" AND o.status IN ('EFFECTIVE', 'DONE')
      JOIN "Product" p ON p.id = l."productId"
      JOIN "Supplier" s ON s.id = o."supplierId"
      WHERE ${productId ? Prisma.sql`l."productId" = ${productId}::uuid` : Prisma.sql`true`} AND ${supplierId ? Prisma.sql`o."supplierId" = ${supplierId}::uuid` : Prisma.sql`true`}
      ORDER BY l."productId", o."supplierId", o.date DESC, o.code DESC, l.position`;
    const [items, [count]] = await Promise.all([
      this.db.$queryRaw`
        SELECT "productId", "supplierId", "productCode", "nameZh", "nameEn", type, "imageId", "supplierName", "supplierActive", "orderId", code, date::text, "currencyCode",
               "baseCurrencyCode", "unitCode", count, trim_scale("unitPrice")::text AS "unitPrice", trim_scale(round(base, 4))::text AS base, trim_scale(quantity)::text AS quantity
        FROM (${rows}) r ORDER BY ${productId ? Prisma.sql`r.base, r.date DESC` : Prisma.sql`r.date DESC, r."productCode"`}
        LIMIT ${pageSize} OFFSET ${(page - 1) * pageSize}`,
      this.db.$queryRaw<{ total: number }[]>`SELECT count(*)::int AS total FROM (${rows}) r`,
    ]);
    return { items, total: count!.total };
  }

  /**
   * 近一年向这家买了多少、交货准不准时。准时:最后一次收货不晚于交货日期;
   * 没收齐而且已经过了交货日期的算不准时,还没到日期的不算。
   */
  async summary(supplierId: string, query: unknown) {
    if (!idField().safeParse(supplierId).success || !(await this.db.supplier.count({ where: { id: supplierId } }))) throw notFound();
    const { today } = parse(summaryQuery, query);
    const [row] = await this.db.$queryRaw<{ orders: number; amount: string; onTime: number; late: number; returns: number }[]>`
      WITH o AS (
        SELECT o.*, (
          SELECT max(d.date) FROM "PurchaseLine" l JOIN "StockMove" m ON m."refId" = l.id JOIN "StockDocument" d ON d.id = m."documentId"
          WHERE l."orderId" = o.id AND d.kind = 'PURCHASE' AND d."reversalOfId" IS NULL
            AND NOT EXISTS (SELECT 1 FROM "StockDocument" x WHERE x."reversalOfId" = d.id)
        ) AS last
        FROM "PurchaseOrder" o
        WHERE o."supplierId" = ${supplierId}::uuid AND o.status IN ('EFFECTIVE', 'DONE') AND o.date > ${today}::date - 365
      )
      SELECT count(*)::int AS orders, round(coalesce(sum("baseTotal"), 0), 0)::text AS amount,
             (count(*) FILTER (WHERE status = 'DONE' AND last <= "deliveryDate"))::int AS "onTime",
             (count(*) FILTER (WHERE (status = 'DONE' AND last > "deliveryDate") OR (status = 'EFFECTIVE' AND "deliveryDate" < ${today}::date)))::int AS late,
             (SELECT count(DISTINCT d.id) FROM o JOIN "PurchaseLine" l ON l."orderId" = o.id JOIN "StockMove" m ON m."refId" = l.id
              JOIN "StockDocument" d ON d.id = m."documentId" AND d.kind = 'PURCHASE_RETURN' AND d."reversalOfId" IS NULL
              WHERE NOT EXISTS (SELECT 1 FROM "StockDocument" x WHERE x."reversalOfId" = d.id))::int AS returns
      FROM o`;
    const { baseCurrencyCode } = await this.db.company.findUniqueOrThrow({ where: { id: 1 } });
    return { ...row!, baseCurrencyCode };
  }
}

@Controller('purchase')
export class PurchasePricesController {
  constructor(private readonly service: PurchasePricesService) {}

  @Need('purchase.view')
  @Get('prices')
  prices(@Query() query: unknown) {
    return this.service.list(query);
  }

  @Need('purchase.view')
  @Get('suppliers/:id/summary')
  summary(@Param('id') id: string, @Query() query: unknown) {
    return this.service.summary(id, query);
  }
}
