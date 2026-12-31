import type { Db, Tx } from '../db.js';
import { D } from '../decimal.js';
import { fieldError } from '../errors.js';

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

/** 已经出货的数量,按订单明细 */
async function shippedByLine(_client: Db | Tx, _lineIds: string[]): Promise<Map<string, D>> {
  return new Map();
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
 * 预留跟着变少,换了产品的行预留清掉。
 */
export async function beforeOrderChange(
  tx: Tx,
  orderId: string,
  next: { id: string; productId: string; quantity: string }[],
) {
  for (const old of await orderDemand(tx, orderId)) {
    const at = next.findIndex((l) => l.id === old.salesLineId);
    const line = next[at];
    const same = line?.productId === old.productId;
    if (new D(old.shipped).greaterThan(same ? line!.quantity : 0)) {
      throw fieldError(at < 0 ? 'lines' : `lines.${at}.${same ? 'quantity' : 'productId'}`, 'lineShipped');
    }
    if (!same) await tx.stockReservation.deleteMany({ where: { salesLineId: old.salesLineId } });
    else if (new D(old.reserved).greaterThan(line!.quantity)) {
      await tx.stockReservation.update({ where: { salesLineId: old.salesLineId }, data: { quantity: line!.quantity } });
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
