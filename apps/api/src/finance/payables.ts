import type { Db, Tx } from '../db.js';
import { addDays, D, dayOf } from '../decimal.js';
import { Prisma } from '../generated/prisma/client.js';

// 每张采购单和费用应付多少、付了多少。都是从收货流水和付款明细加总出来的,不另外存。规则见 docs/finance.md

export interface Payable {
  kind: 'PURCHASE' | 'EXPENSE';
  id: string;
  code: string;
  supplierId: string | null;
  payeeName: string;
  currencyCode: string;
  date: string;
  /** 单据总额 */
  total: D;
  /** 已经收到的货值多少;费用就是全额 */
  received: D;
  deposit: D;
  paid: D;
  /** 现在该付的 */
  owed: D;
  /** 付得比收到的货多:定金,或付款后退了货 */
  prepaid: D;
  dueDate: string | null;
  note: string;
  /** 采购单还没到的货:金额和估计的付款日。已经结束的单没有 */
  later: { amount: D; date: string } | null;
}

interface OrderRow {
  id: string;
  code: string;
  status: string;
  supplierId: string;
  supplierName: string;
  currencyCode: string;
  currencyDecimals: number;
  date: Date;
  deliveryDate: Date | null;
  paymentTerm: { nameZh: string; depositPercent: string; balanceTrigger: string; balanceDays: number } | null;
  total: D;
  received: D;
  lastReceipt: Date | null;
  paid: D;
}

/** open:只要还没付清的,数据多的时候快很多 */
export async function payableOrders(client: Db | Tx, { ids, open }: { ids?: string[]; open?: boolean } = {}): Promise<Payable[]> {
  const rows = await client.$queryRaw<OrderRow[]>`
    SELECT o.id, o.code, o.status, o."supplierId", o."supplierName", o."currencyCode", o."currencyDecimals", o.date, o."deliveryDate",
      o."paymentTerm", o.total, COALESCE(r.amount, 0) AS received, r.last AS "lastReceipt", COALESCE(p.paid, 0) AS paid
    FROM "PurchaseOrder" o
    LEFT JOIN LATERAL (
      SELECT sum(round(m.quantity * l."unitPrice", o."currencyDecimals")) AS amount, max(m.last) AS last
      FROM "PurchaseLine" l
      JOIN LATERAL (
        SELECT sum(s.quantity) AS quantity, max(d.date) FILTER (WHERE d.kind = 'PURCHASE') AS last
        FROM "StockMove" s JOIN "StockDocument" d ON d.id = s."documentId"
        WHERE s."refId" = l.id AND d.kind IN ('PURCHASE', 'PURCHASE_RETURN')
      ) m ON true
      WHERE l."orderId" = o.id
    ) r ON true
    LEFT JOIN LATERAL (
      SELECT sum(x.amount) AS paid FROM "PaymentLine" x JOIN "Payment" y ON y.id = x."paymentId" AND y.status = 'VALID'
      WHERE x."purchaseOrderId" = o.id
    ) p ON true
    WHERE o.status IN ('EFFECTIVE', 'DONE') ${ids ? Prisma.sql`AND o.id = ANY(${ids}::uuid[])` : Prisma.empty}
      ${open ? Prisma.sql`AND COALESCE(p.paid, 0) < greatest(COALESCE(r.amount, 0), CASE WHEN o.status = 'EFFECTIVE' THEN o.total ELSE 0 END)` : Prisma.empty}`;
  const today = new Date().toISOString().slice(0, 10);
  return rows.map((o) => {
    const [total, received, paid] = [new D(o.total), D.max(new D(o.received), 0), new D(o.paid)];
    const open = o.status === 'EFFECTIVE';
    const term = o.paymentTerm;
    const deposit = open && term ? total.times(term.depositPercent).div(100).toDecimalPlaces(o.currencyDecimals) : new D(0);
    const delivery = dayOf(o.deliveryDate);
    // 发货前付清的条件:交货日前 7 天起要付全款
    const upfront = open && term?.balanceTrigger === 'BEFORE_SHIPMENT' && delivery !== null && delivery <= addDays(today, 7);
    const should = D.max(received, deposit, upfront ? total : 0);
    const owed = D.max(should.minus(paid), 0);
    const byReceipt = received.greaterThan(paid) && o.lastReceipt;
    const dueDate = owed.isZero()
      ? null
      : byReceipt
        ? addDays(dayOf(o.lastReceipt)!, term?.balanceDays ?? 0)
        : deposit.greaterThan(paid)
          ? dayOf(o.date)
          : delivery;
    const rest = open ? total.minus(D.max(should, paid)) : new D(0);
    return {
      kind: 'PURCHASE',
      id: o.id,
      code: o.code,
      supplierId: o.supplierId,
      payeeName: o.supplierName,
      currencyCode: o.currencyCode,
      date: dayOf(o.date)!,
      total,
      received,
      deposit,
      paid,
      owed,
      prepaid: D.max(paid.minus(received), 0),
      dueDate,
      note: term?.nameZh ?? '',
      // 交货日已经过了还没到的,按今天收货估计
      later: rest.greaterThan(0) ? { amount: rest, date: addDays(delivery && delivery > today ? delivery : today, term?.balanceDays ?? 0) } : null,
    };
  });
}

export async function payableExpenses(client: Db | Tx, { ids, open }: { ids?: string[]; open?: boolean } = {}): Promise<Payable[]> {
  if (open) {
    const unpaid = await client.$queryRaw<{ id: string }[]>`
      SELECT e.id FROM "Expense" e
      LEFT JOIN "PaymentLine" x ON x."expenseId" = e.id AND EXISTS (SELECT 1 FROM "Payment" y WHERE y.id = x."paymentId" AND y.status = 'VALID')
      WHERE e.status = 'VALID' GROUP BY e.id HAVING COALESCE(sum(x.amount), 0) < e.amount`;
    ids = unpaid.map((r) => r.id);
  }
  const rows = await client.expense.findMany({
    where: { status: 'VALID', ...(ids && { id: { in: ids } }) },
    include: { payments: { where: { payment: { status: 'VALID' } }, select: { amount: true } } },
  });
  return rows.map((e) => {
    const total = new D(e.amount);
    const paid = e.payments.reduce((s, p) => s.plus(p.amount), new D(0));
    const owed = D.max(total.minus(paid), 0);
    return {
      kind: 'EXPENSE',
      id: e.id,
      code: e.code,
      supplierId: e.supplierId,
      payeeName: e.payeeName,
      currencyCode: e.currencyCode,
      date: dayOf(e.date)!,
      total,
      received: total,
      deposit: new D(0),
      paid,
      owed,
      prepaid: new D(0),
      dueDate: owed.isZero() ? null : (dayOf(e.dueDate) ?? dayOf(e.date)),
      note: [e.type, e.targetCode, e.reference].filter(Boolean).join(' · '),
      later: null,
    };
  });
}

/** 付过款的采购单不能作废 */
export const hasPayments = async (tx: Tx, purchaseOrderId: string) =>
  (await tx.paymentLine.count({ where: { purchaseOrderId, payment: { status: 'VALID' } } })) > 0;
