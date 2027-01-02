import { z } from 'zod';
import { compareDecimal, currencyCode, day, decimal, id, isZero, optionalDecimal, optionalRef, optionalText, ref, text } from './fields.js';
import { batchNo, positiveQuantity, serialNos } from './stock.js';

// 采购单、收货和退货的字段,规则见 docs/purchase.md。状态和操作跟销售订单一样(sales.ts 的 SALES_STATUSES、SALES_ACTIONS)

/** 要审批的原因 */
export const PURCHASE_REASONS = ['LIMIT', 'ZERO_PRICE', 'PRICE_UP'] as const;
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
export const purchaseSettingSchema = z.object({
  approvalLimit: optionalDecimal(18, 2),
  /** 单价比上次买贵了超过百分之几也要审批;空着表示不看 */
  priceRiseLimit: optionalDecimal(5, 2),
});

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

// ───────────── 询价比价 ─────────────

/** 询价中;已经定了;不买了;作废 */
export const REQUEST_STATUSES = ['OPEN', 'DONE', 'CLOSED', 'VOID'] as const;
export type RequestStatus = (typeof REQUEST_STATUSES)[number];
const maybeDay = () => day().nullish().transform((v) => v ?? null);
export const priceRequestSchema = z.object({
  date: day(),
  neededOn: maybeDay(),
  remark: optionalText(2000),
  lines: z
    .array(z.object({ id: id(), productId: ref(), quantity: positiveQuantity(), remark: optionalText(500) }))
    .min(1, 'salesNoLines')
    .max(200, 'range')
    .refine(uniqueIds, 'duplicate'),
});
/** 一家供应商的报价。没报的行不用写 */
export const supplierQuoteSchema = z.object({
  id: id(),
  supplierId: ref(),
  date: day(),
  currencyCode: currencyCode(),
  validUntil: maybeDay(),
  leadDays: z.int({ error: 'number' }).min(0, 'range').max(999, 'range').nullish().transform((v) => v ?? null),
  charges: z.preprocess((v) => (v === '' || v == null ? '0' : v), decimal(18, 4)),
  remark: optionalText(1000),
  lines: z
    .array(
      z.object({
        lineId: ref(),
        unitPrice: decimal(18, 6).refine((v) => !isZero(v), 'positive'),
        moq: optionalDecimal(18, 4).refine((v) => v === null || !isZero(v), 'positive'),
      }),
    )
    .min(1, 'quoteNoPrices')
    .max(200, 'range')
    .refine((rows) => new Set(rows.map((r) => r.lineId)).size === rows.length, 'duplicate'),
});
/** 定下来:每一份选中的报价生成一张采购单草稿 */
export const awardSchema = z.object({
  date: day(),
  orders: z
    .array(z.object({ id: id(), quoteId: ref(), lineIds: z.array(ref()).min(1, 'required').max(200, 'range') }))
    .min(1, 'quoteNoPick')
    .max(50, 'range')
    .refine((rows) => new Set(rows.flatMap((r) => r.lineIds)).size === rows.flatMap((r) => r.lineIds).length, 'duplicate')
    .refine((rows) => new Set(rows.map((r) => r.quoteId)).size === rows.length, 'duplicate'),
});
