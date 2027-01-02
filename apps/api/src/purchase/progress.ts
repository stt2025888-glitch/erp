import type { Db, Tx } from '../db.js';
import { D, dayOf } from '../decimal.js';
import { Prisma } from '../generated/prisma/client.js';
import { movedByRef } from '../stock/ledger.js';

/** 每行采购明细已经收了多少(退货和冲回的已经减掉) */
export async function receivedByLine(client: Db | Tx, lineIds: string[]) {
  const rows = await movedByRef(client, lineIds, ['PURCHASE', 'PURCHASE_RETURN']);
  return new Map([...rows].map(([id, r]) => [id, r.quantity]));
}

/** 采购在途:已生效的采购单里还没收到的数量,按产品 */
export async function incomingByProduct(client: Db | Tx, productIds?: string[]): Promise<Map<string, D>> {
  const rows = await client.$queryRaw<{ productId: string; quantity: D }[]>`
    SELECT l."productId", sum(GREATEST(l.quantity - COALESCE(m.received, 0), 0)) AS quantity
    FROM "PurchaseLine" l
    JOIN "PurchaseOrder" o ON o.id = l."orderId" AND o.status = 'EFFECTIVE'
    LEFT JOIN LATERAL (
      SELECT sum(s.quantity) AS received FROM "StockMove" s JOIN "StockDocument" d ON d.id = s."documentId"
      WHERE s."refId" = l.id AND d.kind IN ('PURCHASE', 'PURCHASE_RETURN')
    ) m ON true
    ${productIds ? Prisma.sql`WHERE l."productId" = ANY(${productIds}::uuid[])` : Prisma.empty}
    GROUP BY 1`;
  return new Map(rows.filter((r) => !new D(r.quantity).isZero()).map((r) => [r.productId, new D(r.quantity)]));
}

/** 专门为某些订单明细买的、已经生效还没到齐的:还差多少,最晚哪天到。没有价格和供应商 */
export async function incomingForLines(client: Db | Tx, salesLineIds: string[]): Promise<Map<string, { quantity: string; date: string | null }>> {
  const rows = await client.$queryRaw<{ salesLineId: string; quantity: D; date: Date | null }[]>`
    SELECT x."salesLineId", sum(x.quantity) AS quantity, max(x."deliveryDate") AS date FROM (
      SELECT l."salesLineId", o."deliveryDate", l.quantity - COALESCE((
        SELECT sum(s.quantity) FROM "StockMove" s JOIN "StockDocument" d ON d.id = s."documentId"
        WHERE s."refId" = l.id AND d.kind IN ('PURCHASE', 'PURCHASE_RETURN')), 0) AS quantity
      FROM "PurchaseLine" l JOIN "PurchaseOrder" o ON o.id = l."orderId" AND o.status = 'EFFECTIVE'
      WHERE l."salesLineId" = ANY(${salesLineIds}::uuid[])
    ) x WHERE x.quantity > 0 GROUP BY 1`;
  return new Map(rows.map((r) => [r.salesLineId, { quantity: new D(r.quantity).toFixed(), date: dayOf(r.date) }]));
}

/** 每个产品上一次生效的采购单价,折成本位币。except 是正在看的那张单 */
export async function lastBasePrices(client: Db | Tx, productIds: string[], except: string): Promise<Map<string, D>> {
  const rows = await client.$queryRaw<{ productId: string; price: D }[]>`
    SELECT DISTINCT ON (l."productId") l."productId", l."unitPrice" * o.rate AS price
    FROM "PurchaseLine" l JOIN "PurchaseOrder" o ON o.id = l."orderId"
    WHERE o.status IN ('EFFECTIVE', 'DONE') AND o.id <> ${except}::uuid AND l."productId" = ANY(${productIds}::uuid[]) AND l."unitPrice" > 0
    ORDER BY l."productId", o.date DESC, o.code DESC`;
  return new Map(rows.map((r) => [r.productId, new D(r.price)]));
}

/** 一个产品买过的价格和供应商报过的价格,新的在前 */
export async function priceHistory(client: Db, productId: string) {
  const rows = await client.$queryRaw<{ kind: 'ORDER' | 'QUOTE'; id: string; code: string; date: Date; supplierId: string; supplierName: string; quantity: D; unitPrice: D; currencyCode: string; price: D }[]>`
    SELECT 'ORDER' AS kind, o.id, o.code, o.date, o."supplierId", o."supplierName", l.quantity, l."unitPrice", o."currencyCode", l."unitPrice" * o.rate AS price
      FROM "PurchaseLine" l JOIN "PurchaseOrder" o ON o.id = l."orderId" WHERE o.status IN ('EFFECTIVE', 'DONE') AND l."productId" = ${productId}::uuid
    UNION ALL
    SELECT 'QUOTE', r.id, r.code, q.date, q."supplierId", q."supplierName", l.quantity, x."unitPrice", q."currencyCode", x."unitPrice" * q.rate
      FROM "SupplierQuoteLine" x JOIN "SupplierQuote" q ON q.id = x."quoteId" AND q.status = 'VALID' JOIN "PriceRequestLine" l ON l.id = x."lineId" JOIN "PriceRequest" r ON r.id = q."requestId" AND r.status <> 'VOID'
      WHERE l."productId" = ${productId}::uuid
    ORDER BY date DESC, code DESC LIMIT 100`;
  return rows.map((r) => ({ ...r, date: dayOf(r.date)!, quantity: new D(r.quantity).toFixed(), unitPrice: new D(r.unitPrice).toFixed(), price: new D(r.price).toDecimalPlaces(4).toFixed() }));
}

export interface LastPrice {
  supplierId: string;
  supplierName: string;
  unitPrice: string;
  currencyCode: string;
  date: string;
}
/** 每个产品最近一次采购的供应商和价格。传 supplierId 就只看这一家 */
export async function lastPrices(client: Db | Tx, productIds: string[], supplierId?: string): Promise<Map<string, LastPrice>> {
  if (productIds.length === 0) return new Map();
  const rows = await client.$queryRaw<{ productId: string; supplierId: string; supplierName: string; unitPrice: D; currencyCode: string; date: Date }[]>`
    SELECT DISTINCT ON (l."productId") l."productId", o."supplierId", o."supplierName", l."unitPrice", o."currencyCode", o.date
    FROM "PurchaseLine" l JOIN "PurchaseOrder" o ON o.id = l."orderId"
    WHERE o.status IN ('EFFECTIVE', 'DONE') AND l."productId" = ANY(${productIds}::uuid[])
      ${supplierId ? Prisma.sql`AND o."supplierId" = ${supplierId}::uuid` : Prisma.empty}
    ORDER BY l."productId", o.date DESC, o.code DESC`;
  return new Map(rows.map(({ productId, ...r }) => [productId, { ...r, unitPrice: r.unitPrice.toFixed(), date: dayOf(r.date)! }]));
}
