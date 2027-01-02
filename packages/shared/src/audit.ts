import { CASH_PERMISSIONS } from './finance.js';
import type { Permission } from './permissions.js';
import type { ResourceKey } from './resources.js';

/**
 * 操作记录里的每种资料,要有哪些权限(全部都要)才看得到它的记录。
 * 写操作记录时只能用这里登记过的名称,所以新模块忘了登记,类型检查就通不过。
 * 按负责人分范围的资料要加 viewAll:只看得到自己那部分的人,在各条资料里看记录。
 */
export const AUDIT_ACCESS = {
  customers: ['customer.view', 'customer.viewAll'],
  inquiries: ['inquiry.view', 'customer.viewAll'],
  quotations: ['quotation.view', 'customer.viewAll'],
  orders: ['order.view', 'customer.viewAll'],
  samples: ['sample.view', 'customer.viewAll'],
  receivables: ['order.view', 'customer.viewAll'],
  'commission-rates': ['sales.commission'],
  'sales-targets': ['order.view', 'customer.viewAll'],
  'product-costs': ['sales.margin'],
  'product-prices': ['product.view', 'quotation.view'],
  'sales-settings': ['sales.margin'],
  'quality-cases': ['quality.view', 'quality.viewAll'],
  inspections: ['inspection.view'],
  suppliers: ['supplier.view'],
  products: ['product.view'],
  warehouses: ['warehouse.view'],
  locations: ['warehouse.view'],
  stock: ['stock.view'],
  'stock-aging': ['stock.view'],
  'stock-report': ['stock.view'],
  'stock-documents': ['stock.view'],
  'stock-batches': ['stock.view'],
  'stock-reservations': ['stock.view'],
  'stock-values': ['stock.cost'],
  'purchase-orders': ['purchase.view'],
  'price-requests': ['purchase.view'],
  'supplier-performance': ['purchase.view'],
  'purchase-settings': ['purchase.view'],
  shipments: ['shipment.view', 'customer.viewAll'],
  'customer-returns': ['shipment.view', 'customer.viewAll'],
  // 货代的报价只给能做单证的人看
  bookings: ['customs.edit', 'customer.viewAll'],
  declarations: ['customs.view', 'customer.viewAll'],
  'trade-documents': ['customs.view', 'customer.viewAll'],
  'letters-of-credit': ['customs.view', 'customer.viewAll'],
  'tax-invoices': ['taxInvoice.view'],
  'claim-lines': ['refund.view'],
  'refund-claims': ['refund.view'],
  'refund-tracking': ['refund.view'],
  'refund-settings': ['refund.view'],
  'refund-rates': ['refundRate.view'],
  payments: ['payment.view'],
  'payment-requests': ['payment.view'],
  payables: ['payment.view'],
  'order-profit': ['sales.margin'],
  'sales-compare': ['order.view', 'customer.viewAll'],
  'cash-flow': CASH_PERMISSIONS,
  'bank-entries': CASH_PERMISSIONS,
  'bank-lines': CASH_PERMISSIONS,
  expenses: ['expense.view'],
  'expense-claims': ['claim.viewAll'],
  'period-lock': ['stock.view'],
  'production-orders': ['production.view'],
  'work-centers': ['production.view'],
  'piece-rates': ['wage.view'],
  'wage-sheets': ['wage.view'],
  'work-center-rates': ['bom.cost'],
  'calendar-days': ['production.view'],
  'product-times': ['production.view'],
  boms: ['bom.view'],
  'bom-fees': ['bom.cost'],
  'exchange-rates': ['rate.view'],
  currencies: ['basic.view'],
  units: ['basic.view'],
  'product-categories': ['product.view'],
  'defect-types': ['basic.view'],
  ports: ['basic.view'],
  'payment-terms': ['basic.view'],
  'bank-accounts': ['company.view'],
  company: ['company.view'],
  users: ['user.view'],
  departments: ['user.view'],
  roles: ['role.view'],
} as const satisfies Record<ResourceKey, readonly Permission[]> & Record<string, readonly Permission[]>;

export type AuditEntity = keyof typeof AUDIT_ACCESS;

export const visibleAuditEntities = (can: (permission: Permission) => boolean) =>
  (Object.keys(AUDIT_ACCESS) as AuditEntity[]).filter((entity) => AUDIT_ACCESS[entity].every(can));
