/** 能导出到 Excel 的列表 */
export const EXPORTS = [
  'customers', 'suppliers', 'products', 'quotations', 'orders', 'receivables', 'inquiries', 'samples', 'sales-compare',
  'stock', 'stock-aging', 'purchase-orders', 'shipments', 'payables', 'payments', 'expenses', 'order-profit', 'cash-flow',
] as const;
export type ExportName = (typeof EXPORTS)[number];
/** 一次最多导出这么多条,再多请先筛选 */
export const EXPORT_MAX = 5000;
