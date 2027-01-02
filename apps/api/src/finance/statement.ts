import { can, day, id as idField } from '@erp/shared';
import { z } from 'zod';
import type { Actor } from '../audit.js';
import type { Db } from '../db.js';
import { D, dayOf, sum, toDate } from '../decimal.js';
import { notFound, parse } from '../errors.js';

// 供应商对账单:收货、退货、费用和付款从期初余额接着算到期末。规则见 docs/finance.md

const query = z.object({ from: day(), to: day() }).refine((v) => v.to >= v.from, { path: ['to'], error: 'beforeDate' });

interface Entry {
  kind: 'GOODS' | 'RETURN' | 'CORRECTION' | 'EXPENSE' | 'PAYMENT';
  date: Date;
  code: string;
  reference: string;
  currencyCode: string;
  /** 正数是我们多欠,负数是少欠 */
  amount: D;
}
const ORDER: Entry['kind'][] = ['GOODS', 'CORRECTION', 'RETURN', 'EXPENSE', 'PAYMENT'];

export async function supplierStatement(db: Db, actor: Actor, supplierId: string, input: unknown) {
  if (!idField().safeParse(supplierId).success) throw notFound();
  const { from, to } = parse(query, input);
  const supplier = await db.supplier.findUnique({
    where: { id: supplierId },
    select: { code: true, name: true, nameEn: true, address: true, contacts: true },
  });
  if (!supplier) throw notFound();
  const { nameZh, nameEn, addressZh, addressEn, phone, email, logoId } = await db.company.findUniqueOrThrow({ where: { id: 1 } });
  const withExpenses = can(actor.permissions, 'expense.view');
  const until = { lte: toDate(to) };
  const [goods, expenses, payments, currencies] = await Promise.all([
    // 每次收货的金额 = 收到这次为止的货值 − 之前的货值,加起来和应付里的“已收货值”分毫不差。
    // 录错又在同一期(或都在期初以前)冲回的不列出来
    db.$queryRaw<Entry[]>`
      WITH moved AS (
        SELECT s.id, s.quantity, d.id AS doc, d.kind, d.date, d.code, d."reversalOfId", o.code AS "orderCode", o."currencyCode", o."currencyDecimals", l.id AS line, l."unitPrice"
        FROM "PurchaseOrder" o
        JOIN "PurchaseLine" l ON l."orderId" = o.id
        JOIN "StockMove" s ON s."refId" = l.id
        JOIN "StockDocument" d ON d.id = s."documentId" AND d.kind IN ('PURCHASE', 'PURCHASE_RETURN') AND d.date <= ${to}::date
        LEFT JOIN "StockDocument" x ON (x."reversalOfId" = d.id OR x.id = d."reversalOfId") AND x.date <= ${to}::date AND (x.date < ${from}::date) = (d.date < ${from}::date)
        WHERE o."supplierId" = ${supplierId}::uuid AND x.id IS NULL
      ), valued AS (
        SELECT *, sum(quantity) OVER (PARTITION BY line ORDER BY date, id) AS until FROM moved
      )
      SELECT CASE WHEN "reversalOfId" IS NOT NULL THEN 'CORRECTION' WHEN kind = 'PURCHASE' THEN 'GOODS' ELSE 'RETURN' END AS kind,
        date, code, "orderCode" AS reference, "currencyCode",
        sum(round(until * "unitPrice", "currencyDecimals") - round((until - quantity) * "unitPrice", "currencyDecimals")) AS amount
      FROM valued GROUP BY doc, kind, "reversalOfId", date, code, "orderCode", "currencyCode"`,
    withExpenses
      ? db.expense.findMany({ where: { supplierId, status: 'VALID', date: until }, select: { date: true, code: true, reference: true, currencyCode: true, amount: true } })
      : [],
    db.payment.findMany({
      where: { supplierId, status: 'VALID', date: until },
      select: { date: true, code: true, reference: true, currencyCode: true, lines: { select: { amount: true, purchaseOrderId: true } } },
    }),
    db.currency.findMany({ select: { code: true, decimals: true } }),
  ]);
  const entries: Entry[] = [
    ...goods.map((g) => ({ ...g, amount: new D(g.amount) })),
    ...expenses.map((e) => ({ ...e, kind: 'EXPENSE' as const })),
    // 看不到费用的人,付费用的那部分也不算进来,不然余额对不上
    ...payments.map(({ lines, ...p }) => ({
      ...p,
      kind: 'PAYMENT' as const,
      amount: sum(lines.filter((l) => withExpenses || l.purchaseOrderId).map((l) => l.amount)).negated(),
    })),
  ]
    .filter((e) => !e.amount.isZero())
    .sort((a, b) => a.date.getTime() - b.date.getTime() || ORDER.indexOf(a.kind) - ORDER.indexOf(b.kind) || a.code.localeCompare(b.code));
  return {
    supplier: { ...supplier, contacts: undefined, contact: (supplier.contacts as { name?: string }[])[0]?.name ?? '' },
    buyer: { nameZh, nameEn, addressZh, addressEn, phone, email, logoId: logoId ?? '' },
    withExpenses,
    accounts: [...new Set(entries.map((e) => e.currencyCode))].sort().map((currencyCode) => {
      const own = entries.filter((e) => e.currencyCode === currencyCode);
      const inside = own.filter((e) => dayOf(e.date)! >= from);
      const opening = sum(own.filter((e) => dayOf(e.date)! < from).map((e) => e.amount));
      let balance = opening;
      return {
        currencyCode,
        decimals: currencies.find((c) => c.code === currencyCode)!.decimals,
        opening: opening.toFixed(),
        payable: sum(inside.filter((e) => e.kind !== 'PAYMENT').map((e) => e.amount)).toFixed(),
        paid: sum(inside.filter((e) => e.kind === 'PAYMENT').map((e) => e.amount)).negated().toFixed(),
        rows: inside.map((e) => {
          balance = balance.plus(e.amount);
          return { kind: e.kind, date: dayOf(e.date), code: e.code, reference: e.reference, amount: e.amount.toFixed(), balance: balance.toFixed() };
        }),
        closing: balance.toFixed(),
      };
    }),
  };
}
