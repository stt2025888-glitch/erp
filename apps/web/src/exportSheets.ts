import { STOCK_REPORT_PARTS, type ExportName, type Locale } from '@erp/shared';
import type { Row } from './api';
import { expenseNote, incomeName, moveName } from './finance/common';
import { localName, translator, type Key } from './i18n';
import type { Cell, Sheet } from './xlsx';

// 库存、采购、发货和财务的列表导出成 Excel 的样子:一栏一行,前面是标题,后面是内容

type T = ReturnType<typeof translator>;
type Column = [title: Key, value: (r: Row, t: T, locale: Locale) => Cell];
const number = (v: string | null | undefined): Cell => (v === null || v === undefined ? null : { number: v });
const text = (title: Key, field: string): Column => [title, (r) => r[field] ?? null];
const amount = (title: Key, field: string): Column => [title, (r) => number(r[field])];
const status = (prefix: string): Column => ['ui.status', (r, t) => t(`${prefix}.${r.status}` as Key)];

const COLUMNS = {
  stock: [
    text('f.code', 'code'),
    ['f.product', (r, _, locale) => localName(locale, r)],
    text('f.spec', 'spec'),
    ['f.type', (r, t) => t(`type.${r.type}` as Key)],
    text('f.unitCode', 'unitCode'),
    amount('stock.available', 'available'),
    amount('stock.usable', 'usable'),
    amount('stock.reserved', 'reserved'),
    amount('stock.hold', 'hold'),
    amount('stock.outside', 'outside'),
    amount('stock.incoming', 'incoming'),
    amount('f.minStock', 'minStock'),
    amount('stock.averageCost', 'averageCost'),
    amount('stock.value', 'value'),
  ],
  'purchase-orders': [
    text('f.code', 'code'), text('f.date', 'date'), status('sales.status'), text('f.supplier', 'supplierName'),
    text('f.currencyCode', 'currencyCode'), amount('f.total', 'total'), text('f.deliveryDate', 'deliveryDate'), text('f.createdBy', 'createdByName'),
  ],
  shipments: [
    text('f.code', 'code'), text('f.date', 'date'), status('shipping.status'), text('f.customer', 'customerName'),
    ['orders', (r) => r.orders.join(', ')],
    text('f.shippedOn', 'shippedOn'), text('f.currencyCode', 'currencyCode'), amount('f.total', 'total'),
    ['f.cartons', (r) => number(String(r.cartons))],
    text('f.destinationPortId', 'destinationPort'), text('f.vessel', 'vessel'), text('f.etd', 'etd'), text('f.eta', 'eta'), text('f.docsReleasedOn', 'docsReleasedOn'),
  ],
  payables: [
    text('f.code', 'code'), text('f.date', 'date'), text('f.payee', 'payeeName'),
    ['f.remark', (r, t) => (r.kind === 'EXPENSE' ? expenseNote(t, r.note) : r.note)],
    text('f.currencyCode', 'currencyCode'), amount('f.total', 'total'), amount('payables.received', 'received'), amount('payables.paid', 'paid'), amount('payables.owed', 'owed'), text('f.payBy', 'dueDate'),
  ],
  payments: [
    text('f.code', 'code'), text('f.payDate', 'date'), status('finance.status'), text('f.payee', 'payeeName'),
    ['payment.for', (r) => r.lines.map((l: Row) => l.code).join(', ')],
    text('f.currencyCode', 'currencyCode'), amount('f.amount', 'amount'), amount('f.bankFee', 'bankFee'), amount('f.rate', 'rate'), amount('sales.inBase', 'baseAmount'),
    text('f.payFrom', 'bank'), text('f.reference', 'reference'), text('f.remark', 'remark'),
  ],
  expenses: [
    text('f.code', 'code'), text('f.date', 'date'), status('finance.status'),
    ['f.expenseType', (r, t) => t(`expense.type.${r.type}` as Key)],
    text('f.payee', 'payeeName'),
    ['f.expenseTarget', (r, t) => r.targetCode || t('expense.company')],
    text('f.currencyCode', 'currencyCode'), amount('f.amount', 'amount'), amount('f.rate', 'rate'), amount('sales.inBase', 'baseAmount'), amount('payables.paid', 'paid'),
    text('f.payBy', 'dueDate'), text('f.invoiceNo', 'reference'), text('f.remark', 'remark'),
  ],
  'income-statement': [
    ['income.item', (r, t) => `${r.item ? '　' : ''}${incomeName(t, { part: String(r.part), item: r.item })}`], amount('income.total', 'total'),
    ...Array.from({ length: 12 }, (_, i): Column => [`income.m${i + 1}` as Key, (r) => number(r.months[i])]),
    amount('income.last', 'last'),
  ],
  'order-profit': [
    text('f.code', 'code'), text('f.date', 'date'), status('sales.status'), text('f.customer', 'customerName'), text('f.owner', 'ownerName'),
    amount('profit.revenue', 'revenue'), amount('profit.cost', 'cost'), amount('profit.expense', 'expense'), amount('profit.exchange', 'exchange'), amount('profit.profit', 'profit'), amount('profit.percent', 'percent'),
  ],
  'stock-aging': [
    text('f.code', 'code'), ['f.product', (r, _, locale) => localName(locale, r)], text('f.spec', 'spec'), ['f.type', (r, t) => t(`type.${r.type}` as Key)], text('f.unitCode', 'unitCode'),
    amount('age.quantity', 'quantity'),
    ...([0, 1, 2, 3, 4] as const).map((i): Column => [`age.part.${i}`, (r) => number(r.parts[i])]),
    text('age.oldest', 'oldest'), text('age.lastOut', 'lastOut'), amount('age.used', 'used'), ['age.enough', (r) => number(r.enough === null ? null : String(r.enough))], amount('stock.value', 'value'),
  ],
  'stock-report': [
    text('f.code', 'code'), ['f.product', (r, _, locale) => localName(locale, r)], text('f.spec', 'spec'), ['f.type', (r, t) => t(`type.${r.type}` as Key)], text('f.unitCode', 'unitCode'),
    ...(['opening', ...STOCK_REPORT_PARTS, 'closing'] as const).map((c): Column => [`flow.${c}`, (r) => number(r.quantities[c])]),
    // 看不到成本的人没有这几列
    ...(['opening', ...STOCK_REPORT_PARTS, 'closing'] as const).map((c): Column => [`flow.amount.${c}`, (r) => number(r.amounts?.[c] ?? null)]),
  ],
  'cash-flow': [
    text('f.date', 'date'), ['f.type', (r, t) => moveName(t, r)], text('f.documentCode', 'code'), text('f.partner', 'party'), text('f.bankAccount', 'bank'), text('f.reference', 'reference'),
    text('f.currencyCode', 'currencyCode'), amount('cash.amount', 'amount'), amount('cash.fee', 'bankFee'),
  ],
  declarations: [
    text('f.code', 'code'), text('f.declarationNo', 'declarationNo'), status('declaration.status'), text('f.customer', 'customerName'), text('shipments', 'shipmentCode'), text('f.broker', 'broker'),
    text('f.declaredOn', 'declaredOn'), text('f.exportedOn', 'exportedOn'), ['declaration.goods', (r) => r.goods.join(', ')],
    ['f.refundable', (r, t) => t(r.refundable ? 'ui.yes' : 'ui.no')],
    text('f.currencyCode', 'currencyCode'), amount('f.total', 'total'), amount('f.fob', 'fob'),
  ],
  'letters-of-credit': [
    text('f.lcNo', 'lcNo'), status('lc.status'), text('f.customer', 'customerName'), text('f.issuingBank', 'issuingBank'), ['orders', (r) => r.orders.join(', ')],
    text('f.currencyCode', 'currencyCode'), amount('f.amount', 'amount'), amount('lc.presentedTotal', 'presented'), text('f.latestShipment', 'latestShipment'), text('f.lcExpiresOn', 'expiresOn'), text('f.presentBy', 'presentBy'),
  ],
  'supplier-performance': [
    text('f.code', 'code'), text('f.supplier', 'name'), ['perf.orders', (r) => number(String(r['orders']))], amount('perf.amount', 'amount'), ['perf.onTime', (r) => (r.onTimePercent === null ? '' : `${r.onTimePercent}%`)], ['perf.lateLines', (r) => number(String(r['late']))], amount('perf.lateDays', 'lateDays'),
    ['perf.returned', (r) => (r.returnPercent === null ? '' : `${r.returnPercent}%`)], ['perf.inspections', (r) => number(String(r['inspections']))], ['perf.failed', (r) => number(String(r['failed']))],
  ],
  'tax-invoices': [
    text('f.taxInvoiceNo', 'invoiceNo'), text('f.invoiceDate', 'date'), status('finance.status'), ['f.invoiceKind', (r, t) => t(`taxInvoice.kind.${r.kind}` as Key)], text('f.supplier', 'supplierName'),
    ['purchase-orders', (r) => r.orders.join(', ')], ['f.invoiceName', (r) => r.goods.join(', ')],
    amount('taxInvoice.amount', 'amount'), amount('taxInvoice.tax', 'tax'), amount('taxInvoice.total', 'total'),
    ['f.invoiceUsage', (r, t) => t(`taxInvoice.usage.${r.usage}` as Key)], text('f.usageOn', 'usageOn'), text('f.remark', 'remark'),
  ],
  'refund-tracking': [
    text('f.declarationNo', 'declarationNo'), text('f.code', 'code'), ['ui.status', (r, t) => t(`refund.status.${r.state}` as Key)], text('f.customer', 'customerName'), text('shipments', 'shipmentCode'), text('f.exportedOn', 'exportedOn'),
    text('f.currencyCode', 'currencyCode'), amount('f.fob', 'fob'), amount('refund.expected', 'expected'), amount('claim.amount', 'claimed'), amount('f.refundedAmount', 'refunded'),
    ['refund-claims', (r) => r.claims.join(', ')], text('refund.claimBy', 'claimBy'), amount('refund.collected', 'collected'),
    ['exchange.each', (r) => number(r.exchange?.each)], ['exchange.rate', (r) => number(r.exchange?.rate)],
  ],
  'refund-claims': [
    text('f.code', 'code'), text('f.period', 'period'), text('claim.batchNo', 'batchNo'), status('claim.status'), ['f.refundMethod', (r, t) => t(`refund.method.${r.method}` as Key)],
    amount('f.taxBase', 'base'), amount('f.refund', 'refund'), text('f.submittedOn', 'submittedOn'), text('f.approvedOn', 'approvedOn'), text('f.refundedOn', 'refundedOn'), amount('f.refundedAmount', 'refundedAmount'),
    text('f.filedOn', 'filedOn'), text('f.filedPlace', 'filedPlace'), text('f.statusNote', 'statusNote'), text('f.remark', 'remark'),
  ],
  'quality-cases': [
    text('f.code', 'code'), text('f.feedbackDate', 'date'), status('quality.status'), text('f.caseTitle', 'title'), text('f.customer', 'customerName'), text('f.orderId', 'orderCode'),
    text('export.productCode', 'productCode'), ['f.product', (r, _, locale) => localName(locale, { nameZh: r.productNameZh, nameEn: r.productNameEn })], text('f.batchNo', 'batchNo'),
    amount('f.defectQuantity', 'quantity'), text('f.unitCode', 'unitCode'),
    ['f.defectTypeId', (r, _, locale) => localName(locale, { nameZh: r.defectTypeZh, nameEn: r.defectTypeEn })], ['f.severity', (r, t) => t(`quality.severity.${r.severity}` as Key)],
    text('f.caseDescription', 'description'), text('f.assigneeId', 'assigneeName'), text('f.dueDate', 'dueDate'),
    ['f.causeType', (r, t) => (r.causeType ? t(`quality.cause.${r.causeType}` as Key) : null)], text('f.rootCause', 'rootCause'), text('f.corrective', 'corrective'), text('f.containment', 'containment'), text('f.preventive', 'preventive'),
    ['qreport.closed', (r) => r.closedAt?.slice(0, 10) ?? null],
  ],
} satisfies Partial<Record<ExportName, Column[]>>;

/** 退税申报的明细:出口一张、进货一张,照着在申报系统里填 */
export function claimSheets(items: Row[], locale: Locale): Sheet[] {
  const t = translator(locale);
  const sheet = (side: 'OUT' | 'IN', columns: Column[]): Sheet => ({
    name: t(`claimLines.${side}`),
    header: columns.map(([title]) => t(title)),
    rows: items.filter((r) => r.side === side).map((r) => columns.map(([, value]) => value(r, t, locale))),
  });
  const head = [text('claimLines.linkNo', 'linkNo'), text('f.period', 'period'), text('claim.batchNo', 'batchNo')];
  return [
    sheet('OUT', [...head, text('f.declarationNo', 'declarationNo'), ['claimLines.itemNo', (r) => number(String(r.itemNo))], text('f.exportedOn', 'exportedOn'), text('f.hsCode', 'hsCode'), text('f.declaredName', 'nameZh'), text('f.unitCode', 'unitCode'), amount('f.salesQuantity', 'quantity'), text('f.currencyCode', 'currencyCode'), amount('f.fob', 'fob'), amount('claimLines.fobBase', 'fobBase'), amount('f.refundRate', 'refundRate'), text('shipments', 'shipmentCode')]),
    sheet('IN', [...head, text('f.taxInvoiceNo', 'invoiceNo'), text('f.invoiceDate', 'invoiceDate'), text('claimLines.supplierTaxNo', 'supplierTaxNo'), text('f.supplier', 'supplierName'), text('f.hsCode', 'hsCode'), text('f.invoiceName', 'nameZh'), text('f.unitCode', 'unitCode'), amount('f.salesQuantity', 'quantity'), amount('f.taxBase', 'base'), amount('f.taxRate', 'taxRate'), amount('f.refundRate', 'refundRate'), amount('claim.amount', 'amount')]),
  ].filter((s) => s.rows.length > 0);
}

export type OperationExport = keyof typeof COLUMNS;
export const isOperationExport = (name: ExportName): name is OperationExport => Object.hasOwn(COLUMNS, name);

export function operationSheet(name: OperationExport, items: Row[], locale: Locale): Sheet {
  const t = translator(locale);
  // 看不到成本的人,后端不给这两栏,标题也不要出现
  // 没有权限看的列,后端不给数据,这里就不出这一列
  const has = (field: string) => items.some((r) => field in r);
  const hidden = (title: string) =>
    (['stock.averageCost', 'stock.value'].includes(title) && !has('value')) || (title.startsWith('flow.amount.') && !has('amounts')) || (['exchange.each', 'exchange.rate'].includes(title) && !has('exchange'));
  const columns = (COLUMNS[name] as Column[]).filter(([title]) => !hidden(title));
  return { name: t(name), header: columns.map(([title]) => t(title)), rows: items.map((r) => columns.map(([, value]) => value(r, t, locale))) };
}
