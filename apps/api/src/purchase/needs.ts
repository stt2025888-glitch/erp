import { Injectable } from '@nestjs/common';
import { requiredQuantity } from '@erp/shared';
import { Db } from '../db.js';
import { D, dayOf } from '../decimal.js';
import { shippedByLine } from '../sales/follow.js';
import { makingByProduct, openMaterials } from '../production/progress.js';
import { stockTotals } from '../stock/ledger.js';
import { incomingByProduct, lastPrices } from './progress.js';

// 缺料:还没出货的订单、已经下达的生产单和安全库存要多少,减去库存、在途和在做的,还差多少。规则见 docs/purchase.md

interface Need {
  gross: D;
  /** 其中为了保持安全库存的 */
  minimum: D;
  date: string | null;
  orders: Set<string>;
}

@Injectable()
export class NeedsService {
  constructor(private readonly db: Db) {}

  async list() {
    const [lines, boms, totals, pendingRows, incoming, making, materials, minimums] = await Promise.all([
      this.db.salesLine.findMany({
        where: { document: { kind: 'ORDER', status: 'EFFECTIVE' } },
        select: { id: true, productId: true, quantity: true, deliveryDate: true, document: { select: { code: true, deliveryDate: true } } },
      }),
      this.db.bom.findMany({ where: { status: 'ACTIVE' }, include: { lines: { orderBy: { position: 'asc' } } } }),
      stockTotals(this.db),
      // 待检的货多半会合格,先当作有
      this.db.$queryRaw<{ productId: string; quantity: D }[]>`
        SELECT b."productId", sum(b.quantity) AS quantity
        FROM "StockBalance" b
        JOIN "StockBatch" t ON t."productId" = b."productId" AND t."batchNo" = b."batchNo" AND t.status = 'PENDING'
        JOIN "Location" l ON l.id = b."locationId" JOIN "Warehouse" w ON w.id = l."warehouseId" AND w.type = 'OWN'
        WHERE b.quantity > 0 GROUP BY 1`,
      incomingByProduct(this.db),
      makingByProduct(this.db),
      openMaterials(this.db),
      this.db.product.findMany({ where: { active: true, minStock: { gt: 0 } }, select: { id: true, minStock: true } }),
    ]);
    const shipped = await shippedByLine(this.db, lines.map((l) => l.id));
    const bomOf = new Map(boms.map((b) => [b.productId, b]));
    const pending = new Map(pendingRows.map((r) => [r.productId, new D(r.quantity)]));

    const needs = new Map<string, Need>();
    const add = (productId: string, quantity: D, date: string | null, orders: Iterable<string>) => {
      const need = needs.get(productId) ?? { gross: new D(0), minimum: new D(0), date: null, orders: new Set<string>() };
      need.gross = need.gross.plus(quantity);
      if (date && (!need.date || date < need.date)) need.date = date;
      for (const o of orders) need.orders.add(o);
      needs.set(productId, need);
      return need;
    };
    for (const l of lines) {
      const left = new D(l.quantity).minus(shipped.get(l.id) ?? 0);
      if (left.greaterThan(0)) add(l.productId, left, dayOf(l.deliveryDate ?? l.document.deliveryDate), [l.document.code]);
    }
    // 已经下达的生产单还没领的料。这些产品算“在做”,不再按 BOM 往下重复算
    for (const m of materials) add(m.productId, m.quantity, dayOf(m.dueDate), [m.salesOrderCode || m.code]);
    // 出完这些单以后,仓库里还要留下安全库存
    for (const p of minimums) add(p.id, p.minStock!, null, []).minimum = p.minStock!;

    const productIds = new Set([...needs.keys(), ...boms.flatMap((b) => [b.productId, ...b.lines.map((l) => l.productId)])]);
    const products = new Map(
      (
        await this.db.product.findMany({
          where: { id: { in: [...productIds] } },
          select: { id: true, code: true, nameZh: true, nameEn: true, spec: true, type: true, unitCode: true, active: true, unit: { select: { decimals: true } } },
        })
      ).map((p) => [p.id, p]),
    );

    // 上层先算完再算下层:同一种原料可能在好几层用到,要把全部需求加起来才减库存
    const order: string[] = [];
    const seen = new Set<string>();
    const visit = (id: string) => {
      if (seen.has(id)) return;
      seen.add(id);
      for (const l of bomOf.get(id)?.lines ?? []) visit(l.productId);
      order.unshift(id);
    };
    [...needs.keys()].forEach(visit);

    const items = [];
    for (const id of order) {
      const need = needs.get(id);
      if (!need) continue;
      const p = products.get(id)!;
      const stock = new D(totals.get(id)?.usable ?? 0);
      const waiting = pending.get(id) ?? new D(0);
      const onOrder = incoming.get(id) ?? new D(0);
      const inWork = making.get(id) ?? new D(0);
      const shortage = D.max(need.gross.minus(stock).minus(waiting).minus(onOrder).minus(inWork), 0);
      const bom = bomOf.get(id);
      if (!shortage.isZero() && bom) {
        for (const l of bom.lines) {
          const child = products.get(l.productId)!;
          const required = requiredQuantity({
            make: shortage.toFixed(),
            outputQty: bom.outputQty.toFixed(),
            quantity: l.quantity.toFixed(),
            scrapPercent: l.scrapPercent.toFixed(),
            decimals: child.unit.decimals,
          });
          add(l.productId, new D(required), need.date, need.orders);
        }
      }
      const { unit: _, ...product } = p;
      items.push({
        ...product,
        needed: need.gross.toFixed(),
        minimum: need.minimum.toFixed(),
        stock: stock.toFixed(),
        pending: waiting.toFixed(),
        incoming: onOrder.toFixed(),
        making: inWork.toFixed(),
        shortage: shortage.toFixed(),
        /** 有生效 BOM 的自己做,其他的要买 */
        make: Boolean(bom),
        date: need.date,
        orders: [...need.orders].sort(),
      });
    }
    const last = await lastPrices(this.db, items.map((i) => i.id));
    return items
      .map((i) => ({ ...i, last: last.get(i.id) ?? null }))
      .sort((a, b) => ((a.date ?? '9') === (b.date ?? '9') ? (a.code < b.code ? -1 : 1) : (a.date ?? '9') < (b.date ?? '9') ? -1 : 1));
  }
}
