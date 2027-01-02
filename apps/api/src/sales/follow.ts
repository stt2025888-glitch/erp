import { Prisma } from '../generated/prisma/client.js';
import type { Db, Tx } from '../db.js';
import { D } from '../decimal.js';
import { AppError, fieldError } from '../errors.js';
import { stockTotals } from '../stock/ledger.js';

// 销售订单后面的执行情况:出了多少、留了多少。订单变更、作废和完成时也在这里检查和收尾。

export interface OrderDemand {
  salesLineId: string;
  position: number;
  productId: string;
  productCode: string;
  nameZh: string;
  nameEn: string;
  spec: string;
  unitCode: string;
  ordered: string;
  shipped: string;
  /** 还要出的,不会是负数 */
  remaining: string;
  /** 算上溢短装,最多还能出的 */
  maxShip: string;
  reserved: string;
}

/** 已经出货的数量,按订单明细。客户退回来要补发的不算出过,要再出一次 */
export async function shippedByLine(client: Db | Tx, lineIds: string[]): Promise<Map<string, D>> {
  const rows = await client.shipmentLine.groupBy({
    by: ['salesLineId'],
    where: { salesLineId: { in: lineIds }, shipment: { status: 'SHIPPED' } },
    _sum: { quantity: true },
  });
  const again = await client.customerReturnLine.groupBy({
    by: ['salesLineId'],
    where: { salesLineId: { in: lineIds }, return: { status: 'DONE', replace: true } },
    _sum: { quantity: true },
  });
  const replaced = new Map(again.map((r) => [r.salesLineId, r._sum.quantity ?? 0]));
  return new Map(rows.map((r) => [r.salesLineId, new D(r._sum.quantity ?? 0).minus(replaced.get(r.salesLineId) ?? 0)]));
}

/** 每张订单实际收到的钱:有效的收款减掉退给客户的 */
export async function receivedByOrder(client: Db | Tx, orderIds: string[]): Promise<Map<string, D>> {
  const where = { status: 'VALID', documentId: { in: orderIds } };
  const receipts = await client.salesReceipt.groupBy({ by: ['documentId'], where, _sum: { amount: true } });
  const refunds = await client.salesRefund.groupBy({ by: ['documentId'], where, _sum: { amount: true } });
  const net = new Map(receipts.map((r) => [r.documentId, new D(r._sum.amount ?? 0)]));
  for (const r of refunds) net.set(r.documentId, (net.get(r.documentId) ?? new D(0)).minus(r._sum.amount ?? 0));
  return net;
}

/** 生效中、货已经出够的订单:每一行都达到了合同允许的最少数量(溢短装),只等标为完成 */
export async function shippedInFull(client: Db | Tx, ids?: string[]): Promise<string[]> {
  const rows = await client.$queryRaw<{ id: string }[]>`
    SELECT d.id
    FROM "SalesDocument" d
    JOIN "SalesLine" l ON l."documentId" = d.id
    LEFT JOIN (
      SELECT x."salesLineId", sum(x.quantity) AS quantity
      FROM "ShipmentLine" x JOIN "Shipment" s ON s.id = x."shipmentId" AND s.status = 'SHIPPED'
      GROUP BY 1
    ) out ON out."salesLineId" = l.id
    LEFT JOIN (
      SELECT r."salesLineId", sum(r.quantity) AS quantity
      FROM "CustomerReturnLine" r JOIN "CustomerReturn" c ON c.id = r."returnId" AND c.replace AND c.status = 'DONE'
      GROUP BY 1
    ) again ON again."salesLineId" = l.id
    WHERE d.kind = 'ORDER' AND d.status = 'EFFECTIVE' ${ids ? Prisma.sql`AND d.id = ANY(${ids}::uuid[])` : Prisma.empty}
    GROUP BY d.id
    HAVING bool_and(coalesce(out.quantity, 0) - coalesce(again.quantity, 0) >= l.quantity * (100 - d."tolerancePercent") / 100)`;
  return rows.map((r) => r.id);
}

/** 生效中的订单里,还没出够的明细最早哪天要交。分批交货的明细有自己的交期 */
export const nextDeliverySql = (filter: { ids?: string[]; until?: Date }) => Prisma.sql`
    SELECT d.id, min(coalesce(l."deliveryDate", d."deliveryDate"))::text AS date
    FROM "SalesDocument" d
    JOIN "SalesLine" l ON l."documentId" = d.id
    LEFT JOIN (
      SELECT x."salesLineId", sum(x.quantity) AS quantity
      FROM "ShipmentLine" x JOIN "Shipment" s ON s.id = x."shipmentId" AND s.status = 'SHIPPED'
      GROUP BY 1
    ) out ON out."salesLineId" = l.id
    LEFT JOIN (
      SELECT r."salesLineId", sum(r.quantity) AS quantity
      FROM "CustomerReturnLine" r JOIN "CustomerReturn" c ON c.id = r."returnId" AND c.replace AND c.status = 'DONE'
      GROUP BY 1
    ) again ON again."salesLineId" = l.id
    WHERE d.kind = 'ORDER' AND d.status = 'EFFECTIVE' ${filter.ids ? Prisma.sql`AND d.id = ANY(${filter.ids}::uuid[])` : Prisma.empty}
      ${filter.until ? Prisma.sql`AND coalesce(l."deliveryDate", d."deliveryDate") <= ${filter.until}::date` : Prisma.empty}
      AND coalesce(out.quantity, 0) - coalesce(again.quantity, 0) < l.quantity * (100 - d."tolerancePercent") / 100
    GROUP BY d.id HAVING min(coalesce(l."deliveryDate", d."deliveryDate")) IS NOT NULL`;

export async function nextDelivery(client: Db | Tx, filter: { ids?: string[]; until?: Date }): Promise<Map<string, string>> {
  const rows = await client.$queryRaw<{ id: string; date: string }[]>(nextDeliverySql(filter));
  return new Map(rows.map((r) => [r.id, r.date]));
}

/** 为这些订单明细开的、还没做完的采购单、生产单和发货单。只有单号,没有价格和供应商 */
export async function openWorkOf(client: Db | Tx, lineIds: string[]) {
  const codes = { select: { code: true }, orderBy: { code: 'asc' as const } };
  const salesLineId = { in: lineIds };
  const [purchases, production, shipments] = await Promise.all([
    client.purchaseOrder.findMany({ where: { status: { in: ['DRAFT', 'PENDING', 'EFFECTIVE'] }, lines: { some: { salesLineId } } }, ...codes }),
    client.productionOrder.findMany({ where: { status: { in: ['DRAFT', 'EFFECTIVE'] }, salesLineId }, ...codes }),
    client.shipment.findMany({ where: { status: { in: ['DRAFT', 'READY'] }, lines: { some: { salesLineId } } }, ...codes }),
  ]);
  const list = (rows: { code: string }[]) => rows.map((r) => r.code);
  return { purchases: list(purchases), production: list(production), shipments: list(shipments) };
}

/** 已经出货,或者已经通知仓库准备出货的订单不能作废 */
export async function checkNotShipped(tx: Tx, orderId: string) {
  const line = await tx.shipmentLine.findFirst({ where: { orderId, shipment: { status: { in: ['READY', 'SHIPPED'] } } } });
  if (line) throw new AppError(422, 'orderShipped');
}

export async function orderDemand(client: Db | Tx, orderId: string, lineIds?: string[]): Promise<OrderDemand[]> {
  const lines = await client.salesLine.findMany({
    where: { documentId: orderId, ...(lineIds && { id: { in: lineIds } }) },
    include: { reservation: true, document: { select: { tolerancePercent: true } }, unit: { select: { decimals: true } } },
    orderBy: { position: 'asc' },
  });
  const shipped = await shippedByLine(client, lines.map((l) => l.id));
  return lines.map((l) => {
    const done = shipped.get(l.id) ?? new D(0);
    const most = new D(l.quantity).times(new D(100).plus(l.document.tolerancePercent)).div(100);
    return {
      salesLineId: l.id,
      position: l.position,
      productId: l.productId,
      productCode: l.productCode,
      nameZh: l.nameZh,
      nameEn: l.nameEn,
      spec: l.spec,
      unitCode: l.unitCode,
      ordered: l.quantity.toFixed(),
      shipped: done.toFixed(),
      remaining: D.max(new D(l.quantity).minus(done), 0).toFixed(),
      maxShip: D.max(most.toDecimalPlaces(l.unit.decimals, D.ROUND_DOWN).minus(done), 0).toFixed(),
      reserved: l.reservation?.quantity.toFixed() ?? '0',
    };
  });
}

/**
 * 订单变更生效前调用:已经出货的行不能去掉、换产品或改得比出货数量还少;
 * 已经在出货的行不能改价格(发票是按原来的价格开的);预留跟着变少,换了产品的行预留清掉。
 */
export async function beforeOrderChange(
  tx: Tx,
  orderId: string,
  next: { id: string; productId: string; quantity: string; unitPrice: string }[],
) {
  const billed = await tx.salesLine.findMany({
    where: { documentId: orderId, shipmentLines: { some: { shipment: { status: { in: ['READY', 'SHIPPED'] } } } } },
    select: { id: true, unitPrice: true },
  });
  // 发货草稿和生产单引用着这一行。作废了的也引用着,所以行不能去掉,但可以换产品
  const used = await tx.salesLine.findMany({
    where: { documentId: orderId, OR: [{ shipmentLines: { some: {} } }, { productionOrders: { some: {} } }] },
    select: {
      id: true,
      _count: { select: { shipmentLines: { where: { shipment: { status: 'DRAFT' } } }, productionOrders: { where: { status: { in: ['DRAFT', 'EFFECTIVE'] } } } } },
    },
  });
  for (const old of await orderDemand(tx, orderId)) {
    const at = next.findIndex((l) => l.id === old.salesLineId);
    const line = next[at];
    const same = line?.productId === old.productId;
    const price = billed.find((l) => l.id === old.salesLineId)?.unitPrice;
    if (same ? new D(old.shipped).greaterThan(line!.quantity) : price) {
      throw fieldError(at < 0 ? 'lines' : `lines.${at}.${same ? 'quantity' : 'productId'}`, 'lineShipped');
    }
    if (same && price && !price.equals(line!.unitPrice)) throw fieldError(`lines.${at}.unitPrice`, 'lineShipped');
    const use = used.find((l) => l.id === old.salesLineId);
    if (use && at < 0) throw fieldError('lines', 'lineInUse');
    if (use && !same && use._count.shipmentLines + use._count.productionOrders > 0) throw fieldError(`lines.${at}.productId`, 'lineInUse');
    const left = new D(same ? line!.quantity : 0).minus(old.shipped);
    if (!same) await tx.stockReservation.deleteMany({ where: { salesLineId: old.salesLineId } });
    else if (new D(old.reserved).greaterThan(left)) {
      await tx.stockReservation.update({ where: { salesLineId: old.salesLineId }, data: { quantity: left } });
    }
  }
}

/** 订单作废或完成:放开还留着的货 */
export async function releaseReservations(tx: Tx, orderId: string) {
  await tx.stockReservation.updateMany({
    where: { salesLine: { documentId: orderId }, quantity: { gt: 0 } },
    data: { quantity: 0 },
  });
}

/** 收到专门为订单买(或做)的货,自动留给那张订单:不超过订单还要的,也不超过还能用的。调用前要先锁住产品 */
export async function autoReserve(tx: Tx, items: { salesLineId: string; quantity: D }[]) {
  for (const item of items) {
    const line = await tx.salesLine.findFirst({
      where: { id: item.salesLineId, document: { kind: 'ORDER', status: 'EFFECTIVE' } },
      select: { documentId: true, productId: true },
    });
    if (!line) continue; // 订单已经取消或完成,就当普通库存
    const [demand] = await orderDemand(tx, line.documentId, [item.salesLineId]);
    const total = (await stockTotals(tx, [line.productId])).get(line.productId);
    if (!demand || !total) continue;
    const free = new D(total.usable).minus(total.reserved);
    const more = D.min(item.quantity, new D(demand.remaining).minus(demand.reserved), free);
    if (more.lessThanOrEqualTo(0)) continue;
    await tx.stockReservation.upsert({
      where: { salesLineId: item.salesLineId },
      create: { salesLineId: item.salesLineId, productId: line.productId, quantity: more },
      update: { quantity: { increment: more } },
    });
  }
}

/** 退回或冲回专门为订单买的货时,没留给别人的先用,不够的部分要放开多少预留 */
export async function releaseForOut(tx: Tx, items: { salesLineId: string; quantity: D }[]) {
  const release = new Map<string, D>();
  for (const item of items) {
    const r = await tx.stockReservation.findUnique({ where: { salesLineId: item.salesLineId } });
    if (!r) continue;
    const total = (await stockTotals(tx, [r.productId])).get(r.productId);
    const free = total ? D.max(new D(total.usable).minus(total.reserved), 0) : new D(0);
    const need = D.min(item.quantity.minus(free), r.quantity);
    if (need.greaterThan(0)) release.set(item.salesLineId, need);
  }
  return release;
}
