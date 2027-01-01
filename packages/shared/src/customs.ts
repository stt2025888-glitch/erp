import { z } from 'zod';
import { EXPENSE_TYPES } from './finance.js';
import { compareDecimal, currencyCode, day, decimal, flag, fromInteger, id, int, isZero, month, optionalDecimal, optionalRef, optionalText, ref, text, toInteger } from './fields.js';
import { INCOTERMS } from './resources.js';
import { positiveQuantity } from './stock.js';

// 订舱、报关、单证跟踪、进项发票和出口退税的字段,规则见 docs/customs.md

const optionalDay = () => day().nullish().transform((v) => v ?? null);
const versioned = z.object({ version: z.number().int().min(1) });
const uniqueIds = (rows: { id: string }[]) => new Set(rows.map((r) => r.id)).size === rows.length;
const amount = () => decimal(18, 2).refine((v) => !isZero(v), 'positive');

// ───────────── 订舱 ─────────────

/** DRAFT 询价中;BOOKED 已订舱;VOID 已取消 */
export const BOOKING_STATUSES = ['DRAFT', 'BOOKED', 'VOID'] as const;
export const BOOKING_ACTIONS = ['BOOK', 'REOPEN', 'VOID'] as const;
export type BookingStatus = (typeof BOOKING_STATUSES)[number];
export type BookingAction = (typeof BOOKING_ACTIONS)[number];
export const TRANSPORT_MODES = ['FCL', 'LCL', 'AIR', 'EXPRESS', 'RAIL', 'TRUCK'] as const;
export const CONTAINER_TYPES = ['20GP', '40GP', '40HQ', '45HQ', '20RF', '40RH', 'OTHER'] as const;
export const FREIGHT_TERMS = ['PREPAID', 'COLLECT'] as const;
export const BL_TYPES = ['ORIGINAL', 'TELEX', 'SEAWAY'] as const;

/** 截止时间写当地的钟点,不换算时区:2027-03-01 12:00 */
const clock = () =>
  z
    .string()
    .regex(/^(\d{4}-\d{2}-\d{2} ([01]\d|2[0-3]):[0-5]\d)?$/, 'date')
    .refine((v) => v === '' || z.iso.date().safeParse(v.slice(0, 10)).success, 'date')
    .nullish()
    .transform((v) => v ?? '');

/** 加工费要对上生产工序,不能从货代账单录 */
export const FORWARDER_FEE_TYPES = EXPENSE_TYPES.filter((v) => v !== 'PROCESSING');
const feeType = () => z.enum(FORWARDER_FEE_TYPES as [string, ...string[]], { error: 'required' });
const quoteSchema = z.object({
  id: id(),
  /** 登记成供应商的货代;没登记的只写名称 */
  supplierId: optionalRef(),
  name: text(200),
  carrier: optionalText(100),
  transitDays: int(0, 365).nullish().transform((v) => v ?? null),
  validUntil: optionalDay(),
  chosen: flag().default(false),
  remark: optionalText(500),
  fees: z
    .array(z.object({ id: id(), type: feeType(), name: text(100), currencyCode: currencyCode(), amount: amount() }))
    .max(30, 'range')
    .refine(uniqueIds, 'duplicate')
    .default([]),
});
export type BookingQuote = z.output<typeof quoteSchema>;

export const bookingSchema = z.object({
  shipmentId: ref(),
  mode: z.enum(TRANSPORT_MODES, { error: 'required' }),
  containers: z
    .array(z.object({ type: z.enum(CONTAINER_TYPES, { error: 'required' }), count: int(1, 999) }))
    .max(10, 'range')
    .refine((rows) => new Set(rows.map((r) => r.type)).size === rows.length, 'duplicate')
    .default([]),
  supplierId: optionalRef(),
  forwarder: optionalText(200),
  carrier: optionalText(100),
  freightTerm: z.enum(FREIGHT_TERMS, { error: 'required' }),
  blType: z.enum(BL_TYPES, { error: 'required' }),
  /** 截单(交提单资料)、截港(柜子进港)、截关(报关放行) */
  docCutoff: clock(),
  cyCutoff: clock(),
  customsCutoff: clock(),
  loadingAt: clock(),
  loadingPlace: optionalText(500),
  remark: optionalText(1000),
  internalNote: optionalText(1000),
  quotes: z
    .array(quoteSchema)
    .max(20, 'range')
    .refine(uniqueIds, 'duplicate')
    .refine((rows) => rows.filter((r) => r.chosen).length <= 1, 'duplicate')
    .default([]),
  /** 下面这些存在发货单上,商业发票和装箱单也用 */
  bookingNo: optionalText(100),
  vessel: optionalText(200),
  containerNo: optionalText(500),
  sealNo: optionalText(500),
  blNo: optionalText(100),
  etd: optionalDay(),
  eta: optionalDay(),
});
export type BookingInput = z.output<typeof bookingSchema>;
/** 订舱单里其实存在发货单上的字段 */
export const BOOKING_SHIPMENT_FIELDS = ['forwarder', 'bookingNo', 'vessel', 'containerNo', 'sealNo', 'blNo', 'etd', 'eta'] as const;

/** 货代账单:一次录几项费用,每项变成一笔费用 */
export const forwarderBillSchema = z.object({
  date: day(),
  dueDate: optionalDay(),
  supplierId: optionalRef(),
  payeeName: optionalText(200),
  reference: optionalText(100),
  lines: z
    .array(
      z.object({
        id: id(),
        type: feeType(),
        name: text(100),
        currencyCode: currencyCode(),
        amount: amount(),
        rate: optionalDecimal(18, 8).refine((v) => v === null || !isZero(v), 'positive'),
      }),
    )
    .min(1, 'salesNoLines')
    .max(50, 'range')
    .refine(uniqueIds, 'duplicate'),
});

// ───────────── 报关单 ─────────────

/** DRAFT 准备资料;DECLARED 已申报;RELEASED 已放行;VOID 已作废 */
export const DECLARATION_STATUSES = ['DRAFT', 'DECLARED', 'RELEASED', 'VOID'] as const;
export const DECLARATION_ACTIONS = ['DECLARE', 'RELEASE', 'REOPEN', 'VOID'] as const;
export type DeclarationStatus = (typeof DECLARATION_STATUSES)[number];
export type DeclarationAction = (typeof DECLARATION_ACTIONS)[number];
/** 监管方式的海关代码。refund 为 false 的不能办退税 */
export const TRADE_MODES = [
  { code: '0110', nameZh: '一般贸易', nameEn: 'General trade', refund: true },
  { code: '9710', nameZh: '跨境电商 B2B 直接出口', nameEn: 'Cross-border e-commerce B2B', refund: true },
  { code: '9810', nameZh: '跨境电商出口海外仓', nameEn: 'E-commerce overseas warehouse', refund: true },
  { code: '3010', nameZh: '货样广告品', nameEn: 'Samples and advertising goods', refund: true },
  { code: '1039', nameZh: '市场采购', nameEn: 'Market procurement', refund: false },
  { code: '9999', nameZh: '其他', nameEn: 'Other', refund: true },
] as const;
export const DEFAULT_TRADE_MODE = '0110';
const TRADE_MODE_CODES = TRADE_MODES.map((m) => m.code) as unknown as [string, ...string[]];
export const canRefundMode = (code: string) => TRADE_MODES.some((m) => m.code === code && m.refund);

const zeroIfBlank = z.preprocess((v) => (v === '' || v == null ? '0' : v), decimal(18, 2));
const declarationLine = z.object({
  id: id(),
  shipmentLineId: ref(),
  hsCode: z.string({ error: 'required' }).trim().min(1, 'required').regex(/^\d{8,13}$/, 'hsCode10'),
  nameZh: text(200),
  /** 申报要素:品牌、型号、材质、用途等 */
  elements: optionalText(1000),
  quantity: positiveQuantity(),
  /** 法定数量和单位,按税则要求的计量单位 */
  quantity1: optionalDecimal(18, 4),
  unit1: optionalText(20),
  quantity2: optionalDecimal(18, 4),
  unit2: optionalText(20),
  sourcePlace: optionalText(100),
});
export const declarationSchema = z
  .object({
    shipmentId: ref(),
    supplierId: optionalRef(),
    broker: optionalText(200),
    tradeMode: z.enum(TRADE_MODE_CODES, { error: 'required' }),
    /** 要不要办退税。没有进项发票或者政策不退的,取消勾选并写原因 */
    refundable: flag().default(true),
    refundNote: optionalText(200),
    tradeTerm: z.enum(INCOTERMS, { error: 'required' }),
    exitPort: optionalText(100),
    packageKind: optionalText(50),
    /** 成交价里包含的运费和保费,算离岸价时减掉 */
    freight: zeroIfBlank,
    insurance: zeroIfBlank,
    remark: optionalText(1000),
    lines: z
      .array(declarationLine)
      .min(1, 'salesNoLines')
      .max(50, 'range')
      .refine(uniqueIds, 'duplicate')
      .refine((rows) => new Set(rows.map((r) => r.shipmentLineId)).size === rows.length, 'shipmentLineTwice'),
  })
  .refine((v) => v.refundable || v.refundNote !== '', { path: ['refundNote'], error: 'required' })
  .refine((v) => !v.refundable || canRefundMode(v.tradeMode), { path: ['refundable'], error: 'modeNoRefund' });
export type DeclarationInput = z.output<typeof declarationSchema>;
export const declarationNo = () => z.string({ error: 'required' }).trim().min(1, 'required').regex(/^\d{18}$/, 'declarationNo');
export const declareSchema = versioned.extend({ declarationNo: declarationNo(), declaredOn: day() });
export const releaseSchema = declareSchema
  .extend({ exportedOn: day(), rate: optionalDecimal(18, 8).refine((v) => v === null || !isZero(v), 'positive') })
  .refine((v) => v.exportedOn >= v.declaredOn, { path: ['exportedOn'], error: 'beforeDeclared' });

/** 按金额比例分摊,最后一行拿余数,加起来刚好等于 total。都是非负数 */
export function share(total: string, weights: string[], scale: number): string[] {
  const all = weights.map((w) => toInteger(w, 4));
  const sum = all.reduce((s, w) => s + w, 0n);
  let left = toInteger(total, scale);
  if (sum === 0n) return all.map(() => '0');
  return all.map((w, i) => {
    const part = i === all.length - 1 ? left : (toInteger(total, scale) * w) / sum;
    left -= part;
    return fromInteger(part, scale);
  });
}

// ───────────── 单证跟踪 ─────────────

/**
 * 每种单证:days 是开船后几天内要拿到(负数是开船前),customer 是要交给客户的,
 * filing 是退税申报后要留存备案的,usual 是新清单默认就有的
 */
export const DOC_TYPES = {
  CONTRACT: { days: -7, customer: false, filing: true, usual: true },
  ENTRUSTMENT: { days: -3, customer: false, filing: true, usual: true },
  INSPECTION: { days: -2, customer: true, filing: false, usual: false },
  FUMIGATION: { days: -1, customer: true, filing: false, usual: false },
  INSURANCE: { days: 0, customer: true, filing: false, usual: false },
  BL: { days: 3, customer: true, filing: true, usual: true },
  INVOICE: { days: 3, customer: true, filing: false, usual: true },
  PACKING: { days: 3, customer: true, filing: false, usual: true },
  ORIGIN: { days: 3, customer: true, filing: false, usual: false },
  LC: { days: 7, customer: true, filing: false, usual: false },
  CUSTOMS: { days: 7, customer: false, filing: true, usual: true },
  FREIGHT_INVOICE: { days: 30, customer: false, filing: true, usual: true },
  OTHER: { days: 3, customer: true, filing: false, usual: false },
} as const;
export type DocType = keyof typeof DOC_TYPES;
export const DOC_TYPE_KEYS = Object.keys(DOC_TYPES) as [DocType, ...DocType[]];
/** TODO 没开始;DOING 办理中;GOT 已拿到;SENT 已交客户;SKIP 不需要 */
export const DOC_STATUSES = ['TODO', 'DOING', 'GOT', 'SENT', 'SKIP'] as const;
export type DocStatus = (typeof DOC_STATUSES)[number];
/** 还没办好的 */
export const DOC_OPEN: readonly DocStatus[] = ['TODO', 'DOING'];

export const docListSchema = z.object({ types: z.array(z.enum(DOC_TYPE_KEYS)).min(1, 'required').max(20, 'range') });
export const docSchema = versioned
  .extend({
    status: z.enum(DOC_STATUSES, { error: 'required' }),
    name: optionalText(100),
    docNo: optionalText(100),
    /** 不填就按开船日期算 */
    dueOn: optionalDay(),
    gotOn: optionalDay(),
    sentOn: optionalDay(),
    courier: optionalText(100),
    trackingNo: optionalText(100),
    remark: optionalText(500),
  })
  .refine((v) => v.status !== 'SENT' || v.sentOn !== null, { path: ['sentOn'], error: 'required' });
/** 一次把几种单证交给客户 */
export const docSendSchema = z.object({
  items: z.array(versioned.extend({ id: id() })).min(1, 'required').max(50, 'range').refine(uniqueIds, 'duplicate'),
  sentOn: day(),
  courier: optionalText(100),
  trackingNo: optionalText(100),
});

// ───────────── 进项发票 ─────────────

/** SPECIAL 增值税专用发票;IMPORT 海关进口增值税专用缴款书;NORMAL 普通发票,不能退税 */
export const TAX_INVOICE_KINDS = ['SPECIAL', 'IMPORT', 'NORMAL'] as const;
/** NONE 还没勾选;REFUND 已勾选用于出口退税;DEDUCT 已勾选用于抵扣 */
export const TAX_INVOICE_USAGES = ['NONE', 'REFUND', 'DEDUCT'] as const;
export type TaxInvoiceKind = (typeof TAX_INVOICE_KINDS)[number];
export type TaxInvoiceUsage = (typeof TAX_INVOICE_USAGES)[number];
export const canRefundInvoice = (v: { kind: string; usage: string }) => v.kind !== 'NORMAL' && v.usage !== 'DEDUCT';

const percent = () => decimal(5, 2).refine((v) => compareDecimal(v, '100') <= 0, 'range');
/** 税额 = 不含税金额 × 税率,四舍五入到分 */
export const taxOf = (amount: string, rate: string) => fromInteger((toInteger(amount, 2) * toInteger(rate, 2) * 2n + 10_000n) / 20_000n, 2);
/** 由含税金额倒算不含税金额 */
export const withoutTax = (total: string, rate: string) => {
  const base = 10_000n + toInteger(rate, 2);
  return fromInteger((toInteger(total, 2) * 20_000n + base) / (base * 2n), 2);
};
/** 发票上的税额跟算出来的可以差一点(几行合在一起四舍五入),最多差这么多 */
export const TAX_TOLERANCE = '1';
const near = (a: string, b: string) => {
  const diff = toInteger(a, 2) - toInteger(b, 2);
  return (diff < 0n ? -diff : diff) <= toInteger(TAX_TOLERANCE, 2);
};

export const taxInvoiceSchema = z.object({
  /** 数电票是 20 位;旧的纸质发票把代码和号码连着写 */
  invoiceNo: z.string({ error: 'required' }).trim().toUpperCase().min(1, 'required').regex(/^[0-9A-Z-]{8,30}$/, 'taxInvoiceNo'),
  kind: z.enum(TAX_INVOICE_KINDS, { error: 'required' }),
  date: day(),
  supplierId: ref(),
  remark: optionalText(500),
  lines: z
    .array(
      z
        .object({
          id: id(),
          /** 对应哪张采购单的哪一行;没有采购单的直接选产品 */
          purchaseLineId: optionalRef(),
          productId: ref(),
          /** 发票上写的品名 */
          nameZh: text(200),
          quantity: positiveQuantity(),
          amount: amount(),
          taxRate: percent(),
          tax: decimal(18, 2),
        })
        .refine((l) => near(l.tax, taxOf(l.amount, l.taxRate)), { path: ['tax'], error: 'taxMismatch' }),
    )
    .min(1, 'salesNoLines')
    .max(200, 'range')
    .refine(uniqueIds, 'duplicate'),
});
export type TaxInvoiceInput = z.output<typeof taxInvoiceSchema>;
/** 在税务平台勾选完,一次标记几张 */
export const invoiceUsageSchema = z
  .object({
    items: z.array(versioned.extend({ id: id() })).min(1, 'required').max(200, 'range').refine(uniqueIds, 'duplicate'),
    usage: z.enum(TAX_INVOICE_USAGES, { error: 'required' }),
    usageOn: optionalDay(),
  })
  .refine((v) => v.usage === 'NONE' || v.usageOn !== null, { path: ['usageOn'], error: 'required' });

// ───────────── 出口退税 ─────────────

/** TRADER 外贸企业,免退税;MANUFACTURER 生产企业,免抵退税 */
export const REFUND_METHODS = ['TRADER', 'MANUFACTURER'] as const;
export type RefundMethod = (typeof REFUND_METHODS)[number];
export const refundSettingSchema = versioned.extend({ method: z.enum(REFUND_METHODS, { error: 'required' }) });

/** DRAFT 草稿;SUBMITTED 已申报;APPROVED 审核通过;REFUNDED 已到账;VOID 已作废 */
export const CLAIM_STATUSES = ['DRAFT', 'SUBMITTED', 'APPROVED', 'REFUNDED', 'VOID'] as const;
export const CLAIM_ACTIONS = ['SUBMIT', 'APPROVE', 'REFUND', 'UNREFUND', 'REOPEN', 'FILE', 'NOTE', 'VOID'] as const;
export type ClaimStatus = (typeof CLAIM_STATUSES)[number];
export type ClaimAction = (typeof CLAIM_ACTIONS)[number];
/** 每个操作只能从哪些状态开始 */
export const CLAIM_FROM: Record<ClaimAction, readonly ClaimStatus[]> = {
  SUBMIT: ['DRAFT'],
  APPROVE: ['SUBMITTED'],
  REFUND: ['APPROVED'],
  /** 到账登记错了,撤回重新登记 */
  UNREFUND: ['REFUNDED'],
  REOPEN: ['SUBMITTED', 'APPROVED'],
  FILE: ['SUBMITTED', 'APPROVED', 'REFUNDED'],
  NOTE: ['SUBMITTED', 'APPROVED', 'REFUNDED'],
  VOID: ['DRAFT'],
};
export const claimSchema = z.object({
  /** 所属期 */
  period: month(),
  batchNo: z.string({ error: 'required' }).trim().min(1, 'required').regex(/^\d{1,3}$/, 'invalid'),
  /** 生产企业:当期期末留抵税额 */
  creditBalance: zeroIfBlank,
  remark: optionalText(500),
  lines: z
    .array(z.object({ declarationLineId: ref(), invoiceLineId: optionalRef(), quantity: positiveQuantity() }))
    .min(1, 'salesNoLines')
    .max(500, 'range')
    .refine((rows) => new Set(rows.map((r) => `${r.declarationLineId}|${r.invoiceLineId}`)).size === rows.length, 'duplicate'),
});
export type ClaimInput = z.output<typeof claimSchema>;
export const claimActionSchema = versioned
  .extend({
    action: z.enum(CLAIM_ACTIONS),
    on: optionalDay(),
    /** 实际退到账的金额 */
    amount: optionalDecimal(18, 2),
    /** 到账同时记进这个银行账户,空着就不记 */
    accountId: optionalRef(),
    /** 备案单证放在哪里 */
    place: optionalText(200),
    note: optionalText(500),
  })
  .refine((v) => !['SUBMIT', 'APPROVE', 'REFUND', 'FILE'].includes(v.action) || v.on !== null, { path: ['on'], error: 'required' })
  .refine((v) => v.action !== 'REFUND' || v.amount !== null, { path: ['amount'], error: 'required' })
  .refine((v) => v.action !== 'FILE' || v.place !== '', { path: ['place'], error: 'required' })
  .refine((v) => !['REOPEN', 'UNREFUND', 'NOTE', 'VOID'].includes(v.action) || v.note !== '', { path: ['note'], error: 'required' });

/**
 * 申报期限。报关出口之日次月起到次年 4 月 30 日;过了还可以凭收汇材料补报,
 * 但报关出口之日起满 36 个月没有申报,就要按视同内销缴税(财政部 税务总局公告 2026 年第 11 号)
 */
export function refundDeadlines(exportedOn: string) {
  const [year = 0, mon = 1, date = 1] = exportedOn.split('-').map(Number);
  // 2 月 29 日出口的,三年后落在 2 月 28 日
  const lastDay = new Date(Date.UTC(year + 3, mon, 0)).getUTCDate();
  const pad = (n: number) => String(n).padStart(2, '0');
  return { claimBy: `${year + 1}-04-30`, limit: `${year + 3}-${pad(mon)}-${pad(Math.min(date, lastDay))}` };
}
/** 申报以后这么多天内要把备案单证收齐留存,保存 10 年 */
export const FILING_DAYS = 15;

/** 每张报关单的退税走到哪一步 */
export const REFUND_STATES = ['WAITING', 'NO_RATE', 'NO_INVOICE', 'READY', 'CLAIMED', 'DONE', 'NONE'] as const;
export type RefundState = (typeof REFUND_STATES)[number];
