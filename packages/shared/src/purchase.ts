import { z } from 'zod';
import { compareDecimal, currencyCode, day, decimal, id, isZero, optionalDecimal, optionalRef, optionalText, ref, text } from './fields.js';
import { batchNo, positiveQuantity, serialNos } from './stock.js';

// 采购单、收货和退货的字段,规则见 docs/purchase.md。状态和操作跟销售订单一样(sales.ts 的 SALES_STATUSES、SALES_ACTIONS)

/** 要审批的原因 */
export const PURCHASE_REASONS = ['LIMIT', 'ZERO_PRICE'] as const;
export type PurchaseReason = (typeof PURCHASE_REASONS)[number];

const uniqueIds = (rows: { id: string }[]) => new Set(rows.map((r) => r.id)).size === rows.length;
const purchaseLine = z.object({
  id: id(),
  productId: ref(),
  quantity: positiveQuantity(),
  unitPrice: decimal(18, 6),
  /** 为哪张销售订单的哪一行买的;空着就是备库存 */
  salesLineId: optionalRef(),
  remark: optionalText(500),
});

export const purchaseSchema = z.object({
  date: day(),
  supplierId: ref(),
  currencyCode: currencyCode(),
  contactName: optionalText(100),
  paymentTermId: optionalRef(),
  deliveryDate: day().nullish().transform((v) => v ?? null),
  deliverTo: optionalText(1000),
  /** 收货最多可以比订购多百分之几 */
  tolerancePercent: z.preprocess(
    (v) => (v === '' || v == null ? '0' : v),
    decimal(5, 2).refine((v) => compareDecimal(v, '100') <= 0, 'range'),
  ),
  remark: optionalText(2000),
  internalNote: optionalText(2000),
  lines: z.array(purchaseLine).max(200, 'range').refine(uniqueIds, 'duplicate').default([]),
});
export type PurchaseInput = z.output<typeof purchaseSchema>;

/** 提交(包括变更)前必须填好的内容 */
export function missingForPurchase(v: PurchaseInput) {
  const missing: { path: string; code: string }[] = [];
  if (v.lines.length === 0) missing.push({ path: 'lines', code: 'salesNoLines' });
  if (!v.paymentTermId) missing.push({ path: 'paymentTermId', code: 'required' });
  if (!v.deliveryDate) missing.push({ path: 'deliveryDate', code: 'required' });
  else if (v.deliveryDate < v.date) missing.push({ path: 'deliveryDate', code: 'beforeDate' });
  return missing;
}

/** 本位币金额超过它就要审批;空着表示不用审批 */
export const purchaseSettingSchema = z.object({ approvalLimit: optionalDecimal(18, 2) });

const receiptLine = z
  .object({
    /** 采购单明细的 id */
    lineId: ref(),
    locationId: ref(),
    batchNo: batchNo(),
    serials: serialNos(),
    quantity: optionalDecimal(18, 4),
    remark: optionalText(200),
  })
  .superRefine((l, ctx) => {
    if (l.serials.length === 0 && (l.quantity === null || isZero(l.quantity))) {
      ctx.addIssue({ code: 'custom', message: l.quantity === null ? 'required' : 'positive', path: ['quantity'] });
    }
  });
export const receiveSchema = z.object({
  id: id(),
  date: day(),
  /** 送货单号等 */
  remark: optionalText(500),
  /** 管批次的货先放着等检验,合格了才能用 */
  inspect: z.boolean().default(false),
  lines: z.array(receiptLine).min(1, 'stockNoLines').max(300, 'range'),
});
export const purchaseReturnSchema = z.object({
  id: id(),
  date: day(),
  remark: text(500),
  /** 供应商要补货:采购单重新打开等收货 */
  replace: z.boolean().default(false),
  lines: z.array(receiptLine).min(1, 'stockNoLines').max(300, 'range'),
});
