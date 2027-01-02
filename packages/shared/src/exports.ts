/** 能导出到 Excel 的列表 */
export const EXPORTS = [
  'customers', 'suppliers', 'products', 'quotations', 'orders', 'receivables', 'inquiries', 'samples', 'sales-compare',
  'stock', 'stock-aging', 'stock-report', 'purchase-orders', 'supplier-performance', 'shipments', 'payables', 'payments', 'expenses', 'order-profit', 'cash-flow',
  'declarations', 'tax-invoices', 'refund-tracking', 'refund-claims', 'refund-rates',
  'quality-cases',
] as const;
export type ExportName = (typeof EXPORTS)[number];
/** 一次最多导出这么多条,再多请先筛选 */
export const EXPORT_MAX = 5000;
