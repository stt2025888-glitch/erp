import { z } from 'zod';
import { QUALITY_FILE_TYPES } from './quality.js';
import {
  compareDecimal,
  currencyCode,
  day,
  decimal,
  fromInteger,
  id,
  isZero,
  optionalDecimal,
  optionalRef,
  optionalText,
  ref,
  text,
  toInteger,
} from './fields.js';
import { addDecimal, subtractDecimal } from './bom.js';
import { INCOTERMS } from './resources.js';

// 报价单和销售订单的字段和算法,规则见 docs/sales.md

export const SALES_KINDS = ['quotations', 'orders'] as const;
export const SALES_STATUSES = ['DRAFT', 'PENDING', 'EFFECTIVE', 'DONE', 'VOID'] as const;
export const SALES_ACTIONS = ['SUBMIT', 'APPROVE', 'REJECT', 'WITHDRAW', 'VOID', 'COMPLETE', 'REOPEN'] as const;
/** 要审批的原因。MARGIN 只给能看成本的人看 */
/** 报价没成交的原因 */
export const LOSS_REASONS = ['PRICE', 'TERMS', 'DELIVERY', 'PRODUCT', 'COMPETITOR', 'CANCELLED', 'SILENT', 'OTHER'] as const;
export type LossReason = (typeof LOSS_REASONS)[number];
export const APPROVAL_REASONS = ['MARGIN', 'ZERO_PRICE', 'CREDIT', 'OVERDUE', 'HOLD'] as const;
export type SalesKind = (typeof SALES_KINDS)[number];
export type SalesStatus = (typeof SALES_STATUSES)[number];
export type SalesAction = (typeof SALES_ACTIONS)[number];
export type ApprovalReason = (typeof APPROVAL_REASONS)[number];
export const SALES_PERMISSION = { quotations: 'quotation', orders: 'order' } as const;

/** 金额最多 14 位整数,和数据库的 Decimal(18,4) 一致 */
const AMOUNT_WHOLE_DIGITS = 14;
const zeroIfBlank = (digits: number, scale: number) =>
  z.preprocess((v) => (v === '' || v == null ? '0' : v), decimal(digits, scale));

const salesLine = z.object({
  id: id(),
  productId: ref(),
  quantity: decimal(18, 4).refine((v) => !isZero(v), 'positive'),
  unitPrice: decimal(18, 6),
  /** 客户自己的货号 */
  customerItemNo: optionalText(100),
  remark: optionalText(500),
  /** 分批交货时这一行自己的交期,只有订单用。空的按整张订单的 */
  deliveryDate: day().nullish().transform((v) => v ?? null),
});
const charge = z.object({
  id: id(),
  name: text(100),
  amount: decimal(18, 4).refine((v) => !isZero(v), 'positive'),
});
const uniqueIds = (rows: { id: string }[]) => new Set(rows.map((r) => r.id)).size === rows.length;

export const salesSchema = z.object({
  date: day(),
  customerId: ref(),
  currencyCode: currencyCode(),
  contactName: optionalText(100),
  shipTo: optionalText(1000),
  customerRef: optionalText(100),
  tradeTerm: z.enum(INCOTERMS, { error: 'invalid' }).nullish().transform((v) => v ?? null),
  loadingPortId: optionalRef(),
  destinationPortId: optionalRef(),
  paymentTermId: optionalRef(),
  bankAccountId: optionalRef(),
  validUntil: day().nullish().transform((v) => v ?? null),
  deliveryDate: day().nullish().transform((v) => v ?? null),
  leadTime: optionalText(200),
  tolerancePercent: zeroIfBlank(5, 2).refine((v) => compareDecimal(v, '100') <= 0, 'range'),
  discount: zeroIfBlank(18, 4),
  remark: optionalText(2000),
  internalNote: optionalText(2000),
  lines: z.array(salesLine).max(200, 'range').refine(uniqueIds, 'duplicate').default([]),
  charges: z.array(charge).max(20, 'range').refine(uniqueIds, 'duplicate').default([]),
});
export type SalesInput = z.output<typeof salesSchema>;

/** 提交(包括变更)前必须填好的内容 */
export function missingForSubmit(kind: SalesKind, v: SalesInput) {
  const missing: { path: string; code: string }[] = [];
  if (v.lines.length === 0) missing.push({ path: 'lines', code: 'salesNoLines' });
  if (!v.tradeTerm) missing.push({ path: 'tradeTerm', code: 'required' });
  if (!v.paymentTermId) missing.push({ path: 'paymentTermId', code: 'required' });
  const until = kind === 'quotations' ? 'validUntil' : 'deliveryDate';
  if (!v[until]) missing.push({ path: until, code: 'required' });
  else if (v[until]! < v.date) missing.push({ path: until, code: 'beforeDate' });
  if (kind === 'orders') {
    v.lines.forEach((l, i) => l.deliveryDate && l.deliveryDate < v.date && missing.push({ path: `lines.${i}.deliveryDate`, code: 'beforeDate' }));
  }
  return missing;
}

/** 能放附件的单据 */
export const SALES_FILE_KINDS = [
  'quotations', 'orders', 'inquiries', 'samples', 'purchase-orders', 'shipments', 'customer-returns', 'payments', 'expenses', 'inspections', 'expense-claims',
] as const;
export type SalesFileKind = (typeof SALES_FILE_KINDS)[number];
/** 单据的附件:图片、PDF、Excel(xlsx)和 Word(docx)。每个最多 10 MB */
export const SALES_FILE_TYPES = [
  ...QUALITY_FILE_TYPES,
  'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
] as const;
export const SALES_FILE_COUNT = 30;

/** 登记一笔收款,币种和订单一样。amount 是客户付的,bankFee 是银行从里面扣掉的 */
export const receiptSchema = z
  .object({
    date: day(),
    amount: decimal(18, 4).refine((v) => !isZero(v), 'positive'),
    bankFee: zeroIfBlank(18, 4),
    bankAccountId: optionalRef(),
    reference: optionalText(100),
    remark: optionalText(500),
  })
  .refine((v) => compareDecimal(v.bankFee, v.amount) <= 0, { path: ['bankFee'], error: 'receiptFee' });
/** 客户一笔钱付几张订单:每张分多少,加起来要等于这笔钱 */
export const receiptBatchSchema = z
  .object({
    customerId: ref(),
    date: day(),
    amount: decimal(18, 4).refine((v) => !isZero(v), 'positive'),
    bankFee: zeroIfBlank(18, 4),
    bankAccountId: optionalRef(),
    reference: optionalText(100),
    remark: optionalText(500),
    lines: z
      .array(z.object({ id: id(), documentId: ref(), amount: decimal(18, 4).refine((v) => !isZero(v), 'positive') }))
      .min(1, 'receiptSplit')
      .max(50)
      .refine((v) => new Set(v.map((l) => l.documentId)).size === v.length, 'duplicate'),
  })
  .refine((v) => compareDecimal(v.bankFee, v.amount) <= 0, { path: ['bankFee'], error: 'receiptFee' })
  .refine((v) => compareDecimal(v.lines.reduce((sum, l) => addDecimal(sum, l.amount), '0'), v.amount) === 0, { path: ['amount'], error: 'receiptSplit' });

/** 把一笔钱按顺序分给几张订单,每张最多分到还没收的。left 是分剩下的 */
export function splitPayment(amount: string, owed: string[]): { shares: string[]; left: string } {
  let left = amount;
  const shares = owed.map((o) => {
    const share = compareDecimal(left, o) < 0 ? left : o;
    left = subtractDecimal(left, share);
    return share;
  });
  return { shares, left };
}

/** 退钱给客户:多收的,或者订单取消后退定金 */
export const refundSchema = z.object({
  date: day(),
  amount: decimal(18, 4).refine((v) => !isZero(v), 'positive'),
  bankFee: zeroIfBlank(18, 4),
  bankAccountId: optionalRef(),
  reference: optionalText(100),
  reason: text(500),
});
/** 应收款的筛选:还没收齐、过了付款期、定金没到、已收齐、全部 */
export const RECEIVABLE_FILTERS = ['OPEN', 'OVERDUE', 'DEPOSIT', 'PAID', 'ALL'] as const;

/** 和去年同期比较:按什么分,看哪些 */
export const COMPARE_BY = ['customer', 'product', 'category', 'owner'] as const;
export const COMPARE_FILTERS = ['ALL', 'DOWN', 'UP', 'LOST', 'NEW'] as const;

/** 跟单的筛选:还没出够的、过了交期的、可能赶不上的、有货没安排的、随时能出的、定金没收的 */
export const TRACKING_FILTERS = ['OPEN', 'LATE', 'RISK', 'NONE', 'READY', 'DEPOSIT'] as const;

/** 标准售价的一档:数量达到 minQuantity 时的单价 */
export interface PriceTier {
  minQuantity: string;
  unitPrice: string;
}
export const priceSchema = z.object({
  tiers: z
    .array(
      z.object({
        minQuantity: decimal(18, 4).refine((v) => !isZero(v), 'positive'),
        unitPrice: decimal(18, 6).refine((v) => !isZero(v), 'positive'),
      }),
    )
    .max(10, 'range')
    .transform((list) => list.toSorted((a, b) => compareDecimal(a.minQuantity, b.minQuantity)))
    .refine((list) => list.every((p, i) => i === 0 || compareDecimal(p.minQuantity, list[i - 1]!.minQuantity) > 0), 'duplicate'),
});
/** 客户协议价:同一段时间、同一种币种,一次可以登记几个产品,每个产品可以分几档数量 */
export const customerPriceSchema = z
  .object({
    currencyCode: currencyCode(),
    validFrom: day(),
    validTo: day().nullish().transform((v) => v ?? null),
    note: optionalText(500),
    items: z.array(z.object({ id: id(), productId: id(), tiers: priceSchema.shape.tiers.refine((list) => list.length > 0, 'required') })).min(1, 'required').max(200, 'range'),
  })
  .refine((v) => !v.validTo || v.validTo >= v.validFrom, { path: ['validTo'], error: 'validToEarly' })
  .refine((v) => new Set(v.items.map((x) => x.productId)).size === v.items.length, { path: ['items'], error: 'duplicate' });
export const PRICE_ADJUST_MAX = 500;
/** 批量调价:勾选的产品,这种币种的每一档都涨或降同样的百分比 */
export const priceAdjustSchema = z
  .object({
    currencyCode: currencyCode(),
    direction: z.enum(['UP', 'DOWN']),
    percent: decimal(5, 2).refine((v) => !isZero(v), 'positive').refine((v) => compareDecimal(v, '100') <= 0, 'range'),
    /** 新单价保留几位小数 */
    decimals: z.number({ error: 'required' }).int().min(0).max(4),
    products: z.array(z.object({ productId: id(), version: z.number().int().min(1) })).min(1, 'required').max(PRICE_ADJUST_MAX, 'range'),
  })
  .refine((v) => new Set(v.products.map((p) => p.productId)).size === v.products.length, { path: ['products'], error: 'duplicate' });
/** 涨或降之后的单价,四舍五入。前端预览和后端保存用同一个算法 */
export function adjustPrice(unitPrice: string, p: { direction: 'UP' | 'DOWN'; percent: string; decimals: number }) {
  const factor = 10_000n + (p.direction === 'UP' ? 1n : -1n) * toInteger(p.percent, 2);
  // 单价 6 位小数 × 百分比 4 位,再去掉多出来的位数
  const drop = 10n ** BigInt(10 - p.decimals);
  return fromInteger((toInteger(unitPrice, 6) * factor + drop / 2n) / drop, p.decimals);
}
/** 换币种时换算单价:原价 × 原币汇率 ÷ 新币汇率,四舍五入到 places 位。两个汇率都是对本位币的 */
export function convertPrice(price: string, rates: { from: string; to: string }, places: number) {
  // 两个汇率的小数位一样,互相抵消
  const top = toInteger(price, 6) * toInteger(rates.from, 8) * 10n ** BigInt(places);
  const bottom = toInteger(rates.to, 8) * 1_000_000n;
  return fromInteger((top * 2n + bottom) / (bottom * 2n), places);
}
/** 要赚到 marginPercent 时的外币单价:成本 ÷ (1 − 利润率) ÷ 汇率,第 4 位小数向上取整。利润率要小于 100 */
export function priceForMargin(p: { cost: string; rate: string; marginPercent: string }) {
  // 成本 6 位小数,汇率 8 位,利润率 2 位,结果 4 位
  const top = toInteger(p.cost, 6) * 10_000n * 10n ** 8n;
  const bottom = (10_000n - toInteger(p.marginPercent, 2)) * toInteger(p.rate, 8) * 100n;
  return fromInteger((top + bottom - 1n) / bottom, 4);
}
/** 这个单价的利润率,四舍五入到 1 位小数,可以是负数。单价不能是 0 */
export function marginPercentOf(p: { cost: string; rate: string; unitPrice: string }) {
  const revenue = toInteger(p.unitPrice, 6) * toInteger(p.rate, 8);
  const cost = toInteger(p.cost, 6) * 10n ** 8n;
  const profit = revenue - cost;
  const size = ((profit < 0n ? -profit : profit) * 2000n + revenue) / (revenue * 2n);
  return `${profit < 0n && size > 0n ? '-' : ''}${fromInteger(size, 1)}`;
}
/** 这个数量对应的标准价。不到最低一档时没有 */
export const standardPrice = (tiers: PriceTier[], quantity: string) =>
  tiers.findLast((p) => compareDecimal(p.minQuantity, quantity) <= 0)?.unitPrice ?? null;

export const productCostSchema = z.object({ cost: optionalDecimal(18, 6) });
export const salesTargetSchema = z.object({ amount: optionalDecimal(18, 2).refine((v) => v === null || !isZero(v), 'positive') });
/** 能放证书和合同的资料。到期前 60 天提醒 */
export const CERTIFICATE_OWNERS = ['customers', 'suppliers', 'products'] as const;
export type CertificateOwner = (typeof CERTIFICATE_OWNERS)[number];
export const CERTIFICATE_AHEAD = 60;
export const certificateSchema = z.object({ title: text(100), expiresOn: day().nullish().transform((v) => v ?? null) });

/** 跟单事项 */
export const orderTaskSchema = z.object({ title: text(100), dueDate: day(), note: optionalText(500) });
export const ORDER_TASK_MAX = 50;
/** 常用的事项,和建议在交期前几天做 */
export const COMMON_TASKS = [
  ['marks', 30], ['preSample', 25], ['inspection', 7], ['booking', 14], ['balance', 0],
] as const;

/** 提成比例,0 到 100 */
export const commissionRateSchema = z.object({ percent: decimal(5, 2).refine((v) => compareDecimal(v, '100') <= 0, 'range') });
export const salesSettingSchema = z.object({
  minMarginPercent: z.preprocess(
    (v) => (v === '' || v === undefined ? null : v),
    decimal(5, 2)
      .refine((v) => compareDecimal(v, '100') < 0, 'range')
      .nullable(),
  ),
  /** 客户有过期超过这么多天的欠款时,新订单要审批。留空不检查 */
  overdueDays: z.preprocess((v) => (v === '' || v === undefined ? null : v), z.coerce.number('number').int('number').min(0, 'range').max(3650, 'range').nullable()),
});

const pow10 = (n: number) => 10n ** BigInt(n);

/** 两数相乘后四舍五入到指定小数位。a 最多 6 位小数,b 最多 8 位 */
export const multiply = (a: string, b: string, decimals: number) => {
  const divisor = pow10(14 - decimals);
  return fromInteger((toInteger(a, 6) * toInteger(b, 8) + divisor / 2n) / divisor, decimals);
};

export interface Totals {
  amounts: string[];
  goods: string;
  charges: string;
  total: string;
}
/** 金额 = 数量 × 单价,逐行四舍五入再相加。折扣大于货款时 total 为 null */
export function salesTotals(
  v: { lines: { quantity: string; unitPrice: string }[]; charges: { amount: string }[]; discount: string },
  decimals: number,
): Totals | null {
  const amounts = v.lines.map((l) => multiply(l.quantity, l.unitPrice, decimals));
  const sum = (list: string[]) => list.reduce((s, a) => s + toInteger(a, 4), 0n);
  const goods = sum(amounts);
  const charges = sum(v.charges.map((c) => c.amount));
  const net = goods - toInteger(v.discount, 4);
  if (net < 0n) return null;
  return {
    amounts,
    goods: fromInteger(goods, 4),
    charges: fromInteger(charges, 4),
    total: fromInteger(net + charges, 4),
  };
}
export const fitsAmount = (v: string) => (v.split('.')[0] ?? '').length <= AMOUNT_WHOLE_DIGITS;
export const hasScale = (v: string, decimals: number) => (v.split('.')[1] ?? '').length <= decimals;

/**
 * 这一行的利润率是不是低于最低值。利润率 =(售价 − 成本)÷ 售价,折扣按金额分摊。
 * 两边都乘开成整数再比较,没有误差。
 */
export function belowMargin(p: {
  amount: string;
  quantity: string;
  /** 本位币的单位成本 */
  unitCost: string;
  rate: string;
  goods: string;
  discount: string;
  minMarginPercent: string;
}) {
  const goods = toInteger(p.goods, 4);
  const revenue =
    toInteger(p.amount, 4) *
    toInteger(p.rate, 8) *
    (goods - toInteger(p.discount, 4)) *
    (toInteger('100', 2) - toInteger(p.minMarginPercent, 2)); // 小数位 4 + 8 + 4 + 2 = 18
  const cost = toInteger(p.unitCost, 6) * toInteger(p.quantity, 4) * goods * 100n; // 6 + 4 + 4 = 14
  return revenue < cost * pow10(4);
}

const ONES = [
  '', 'ONE', 'TWO', 'THREE', 'FOUR', 'FIVE', 'SIX', 'SEVEN', 'EIGHT', 'NINE', 'TEN', 'ELEVEN', 'TWELVE',
  'THIRTEEN', 'FOURTEEN', 'FIFTEEN', 'SIXTEEN', 'SEVENTEEN', 'EIGHTEEN', 'NINETEEN',
];
const TENS = ['', '', 'TWENTY', 'THIRTY', 'FORTY', 'FIFTY', 'SIXTY', 'SEVENTY', 'EIGHTY', 'NINETY'];
const GROUPS = ['', 'THOUSAND', 'MILLION', 'BILLION', 'TRILLION'];
const underThousand = (n: number): string => {
  if (n >= 100) {
    const rest = underThousand(n % 100);
    return `${ONES[Math.floor(n / 100)]} HUNDRED${rest && ` AND ${rest}`}`;
  }
  if (n < 20) return ONES[n]!;
  return TENS[Math.floor(n / 10)]! + (n % 10 ? `-${ONES[n % 10]}` : '');
};
/** 外贸单据上的英文大写金额,例:SAY US DOLLAR ONE THOUSAND AND 50/100 ONLY */
export function amountInWords(amount: string, currencyName: string, decimals: number) {
  const [whole = '0', fraction = ''] = amount.split('.');
  const parts: string[] = [];
  for (let rest = BigInt(whole), i = 0; rest > 0n; rest /= 1000n, i++) {
    const n = Number(rest % 1000n);
    if (n) parts.unshift([underThousand(n), GROUPS[i]].filter(Boolean).join(' '));
  }
  const cents = fraction.padEnd(decimals, '0');
  const tail = /[1-9]/.test(cents) ? ` AND ${cents}/1${'0'.repeat(decimals)}` : '';
  return `SAY ${currencyName.toUpperCase()} ${parts.join(' ') || 'ZERO'}${tail} ONLY`;
}

export const lossSchema = z
  .object({ reason: z.enum(LOSS_REASONS, { error: 'required' }), note: optionalText(500) })
  .refine((v) => v.reason !== 'OTHER' || v.note !== '', { path: ['note'], error: 'required' });
