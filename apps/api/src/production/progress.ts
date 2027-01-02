import type { Db, Tx } from '../db.js';
import { D, sum } from '../decimal.js';
import { Prisma } from '../generated/prisma/client.js';
import { movedByRef } from '../stock/ledger.js';

// 生产进度的算法:每道工序做了多少、还能做多少、完工多少。规则见 docs/production.md

export interface OperationCount {
  /** 发给加工厂的(只有外加工) */
  sent: D;
  good: D;
  scrap: D;
  /** 这道工序现在最多还能报多少(外加工是还能发出多少) */
  open: D;
}

interface CountedReport {
  operationId: string;
  kind: string;
  quantity: D | Prisma.Decimal;
  scrap: D | Prisma.Decimal;
  status: string;
}

/**
 * 每道工序的数量。后一道最多做前一道的合格数;第一道最多做生产单的数量,加上各道工序报废后要补做的。
 */
export function countOperations(quantity: D | Prisma.Decimal, operations: { id: string; type: string }[], reports: CountedReport[]): Map<string, OperationCount> {
  const valid = reports.filter((r) => r.status === 'VALID');
  const of = (id: string, kinds: string[], field: 'quantity' | 'scrap') =>
    sum(valid.filter((r) => r.operationId === id && kinds.includes(r.kind)).map((r) => new D(r[field])));
  const counts = operations.map((o) => ({
    id: o.id,
    outsourced: o.type === 'OUTSOURCED',
    sent: of(o.id, ['SEND'], 'quantity'),
    good: of(o.id, ['REPORT', 'RECEIVE'], 'quantity'),
    scrap: of(o.id, ['REPORT', 'RECEIVE'], 'scrap'),
  }));
  const allScrap = sum(counts.map((c) => c.scrap));
  return new Map(
    counts.map((c, i) => {
      const input = i === 0 ? new D(quantity).plus(allScrap) : counts[i - 1]!.good;
      const used = c.outsourced ? c.sent : c.good.plus(c.scrap);
      return [c.id, { sent: c.sent, good: c.good, scrap: c.scrap, open: input.minus(used) }];
    }),
  );
}

/** 已经完工入库多少,按生产单 */
export async function finishedByOrder(client: Db | Tx, orderIds: string[]) {
  const rows = await movedByRef(client, orderIds, ['FINISH']);
  return new Map([...rows].map(([id, r]) => [id, r.quantity]));
}

/** 每种用料净领了多少(退料已经减掉) */
export async function issuedByMaterial(client: Db | Tx, materialIds: string[]) {
  const rows = await movedByRef(client, materialIds, ['ISSUE', 'MATERIAL_RETURN']);
  // 用 0 减,不用 negated:-0 会被当成负数
  const zero = new D(0);
  return new Map([...rows].map(([id, r]) => [id, { quantity: zero.minus(r.quantity), amount: zero.minus(r.amount) }]));
}

/** 在做的:已经下达的生产单里还没完工入库的数量,按产品 */
export async function makingByProduct(client: Db | Tx, productIds?: string[]): Promise<Map<string, D>> {
  const rows = await client.$queryRaw<{ productId: string; quantity: D }[]>`
    SELECT o."productId", sum(GREATEST(o.quantity - COALESCE(m.done, 0), 0)) AS quantity
    FROM "ProductionOrder" o
    LEFT JOIN LATERAL (
      SELECT sum(s.quantity) AS done FROM "StockMove" s JOIN "StockDocument" d ON d.id = s."documentId"
      WHERE s."refId" = o.id AND d.kind = 'FINISH'
    ) m ON true
    WHERE o.status = 'EFFECTIVE' ${productIds ? Prisma.sql`AND o."productId" = ANY(${productIds}::uuid[])` : Prisma.empty}
    GROUP BY 1`;
  return new Map(rows.filter((r) => !new D(r.quantity).isZero()).map((r) => [r.productId, new D(r.quantity)]));
}

export interface OpenMaterial {
  productId: string;
  quantity: D;
  dueDate: Date | null;
  code: string;
  salesOrderCode: string;
}
/** 已经下达的生产单还要领的料 */
export async function openMaterials(client: Db | Tx): Promise<OpenMaterial[]> {
  const rows = await client.$queryRaw<OpenMaterial[]>`
    SELECT p."productId", p.required + COALESCE(m.moved, 0) AS quantity, o."dueDate", o.code, o."salesOrderCode"
    FROM "ProductionMaterial" p
    JOIN "ProductionOrder" o ON o.id = p."orderId" AND o.status = 'EFFECTIVE'
    LEFT JOIN LATERAL (
      SELECT sum(s.quantity) AS moved FROM "StockMove" s JOIN "StockDocument" d ON d.id = s."documentId"
      WHERE s."refId" = p.id AND d.kind IN ('ISSUE', 'MATERIAL_RETURN')
    ) m ON true`;
  return rows.map((r) => ({ ...r, quantity: new D(r.quantity) })).filter((r) => r.quantity.greaterThan(0));
}
