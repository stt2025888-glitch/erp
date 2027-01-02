import { z } from 'zod';
import { DOC_TYPE_KEYS } from './customs.js';
import { compareDecimal, currencyCode, day, decimal, flag, fromInteger, id, int, isZero, optionalDecimal, optionalText, ref, text, toInteger } from './fields.js';
import { INCOTERMS } from './resources.js';

// 信用证的字段和核对规则,前后端共用。规则见 docs/customs.md

const optionalDay = () => day().nullish().transform((v) => v ?? null);

/** DRAFT 审证中;ACTIVE 可以出货;CLOSED 已结;VOID 已作废 */
export const LC_STATUSES = ['DRAFT', 'ACTIVE', 'CLOSED', 'VOID'] as const;
export const LC_ACTIONS = ['ACCEPT', 'CLOSE', 'REOPEN', 'VOID'] as const;
export type LcStatus = (typeof LC_STATUSES)[number];
export type LcAction = (typeof LC_ACTIONS)[number];
/** SIGHT 即期;USANCE 远期 */
export const LC_TENORS = ['SIGHT', 'USANCE'] as const;
/** 信用证没写交单期时,国际惯例是装运后 21 天内(UCP 600 第 14 条 c 款) */
export const LC_PRESENT_DAYS = 21;

const percent = () => decimal(5, 2).refine((v) => compareDecimal(v, '100') <= 0, 'range').default('0');

export const letterOfCreditSchema = z
  .object({
    customerId: ref(),
    lcNo: text(50),
    issuingBank: text(200),
    advisingBank: optionalText(200),
    currencyCode: currencyCode(),
    amount: decimal(18, 2).refine((v) => !isZero(v), 'positive'),
    /** 金额允许多百分之几、少百分之几 */
    plusPercent: percent(),
    minusPercent: percent(),
    issuedOn: optionalDay(),
    receivedOn: optionalDay(),
    latestShipment: optionalDay(),
    expiresOn: day(),
    expiryPlace: optionalText(200),
    presentDays: int(1, 365).default(LC_PRESENT_DAYS),
    tenor: z.enum(LC_TENORS, { error: 'required' }),
    usanceDays: int(1, 720).nullish().transform((v) => v ?? null),
    partialAllowed: flag().default(true),
    transhipAllowed: flag().default(true),
    tradeTerm: z.enum(INCOTERMS, { error: 'invalid' }).nullish().transform((v) => v ?? null),
    loadingPort: optionalText(200),
    destinationPort: optionalText(200),
    goods: optionalText(4000),
    /** 要提交哪些单证。种类跟单证跟踪一样,通知出货时带进那票货的清单 */
    documents: z
      .array(z.object({ id: id(), type: z.enum(DOC_TYPE_KEYS, { error: 'required' }), copies: optionalText(50), note: optionalText(500) }))
      .max(30, 'range')
      .refine((rows) => new Set(rows.map((r) => r.id)).size === rows.length, 'duplicate')
      .default([]),
    terms: optionalText(6000),
    orderIds: z.array(ref()).max(50, 'range').refine((v) => new Set(v).size === v.length, 'duplicate').default([]),
    remark: optionalText(1000),
    /** 审证通过以后再改,就是改证:填第几次改证和改证日期 */
    amendNo: optionalText(20),
    amendedOn: optionalDay(),
  })
  .superRefine((v, ctx) => {
    const fail = (path: PropertyKey[], message: string) => ctx.addIssue({ code: 'custom', path, message });
    if (v.tenor === 'USANCE' && v.usanceDays === null) fail(['usanceDays'], 'required');
    if (v.latestShipment && v.latestShipment > v.expiresOn) fail(['latestShipment'], 'afterExpiry');
    if (v.issuedOn && v.issuedOn > v.expiresOn) fail(['expiresOn'], 'beforeIssued');
    v.documents.forEach((d, i) => d.type === 'OTHER' && !d.note && fail(['documents', i, 'note'], 'required'));
  });
export type LetterOfCreditInput = z.output<typeof letterOfCreditSchema>;

/** PRESENTED 已交单;ACCEPTED 已承兑;PAID 已收汇;REFUSED 被拒付;VOID 登记错了 */
export const PRESENTATION_STATUSES = ['PRESENTED', 'ACCEPTED', 'PAID', 'REFUSED', 'VOID'] as const;
export const PRESENTATION_ACTIONS = ['ACCEPT', 'PAY', 'REFUSE', 'VOID'] as const;
export type PresentationStatus = (typeof PRESENTATION_STATUSES)[number];
export type PresentationAction = (typeof PRESENTATION_ACTIONS)[number];
export const PRESENTATION_FROM: Record<PresentationAction, readonly PresentationStatus[]> = {
  ACCEPT: ['PRESENTED'],
  PAY: ['PRESENTED', 'ACCEPTED'],
  REFUSE: ['PRESENTED'],
  VOID: ['PRESENTED', 'ACCEPTED', 'PAID', 'REFUSED'],
};
export const presentationSchema = z.object({
  id: id(),
  shipmentId: ref(),
  presentedOn: day(),
  amount: decimal(18, 2).refine((v) => !isZero(v), 'positive'),
  courier: optionalText(100),
  trackingNo: optionalText(100),
  /** 不符点 */
  discrepancy: optionalText(1000),
});
export const presentationActionSchema = z
  .object({
    version: int(1, 1_000_000_000),
    action: z.enum(PRESENTATION_ACTIONS),
    on: optionalDay(),
    dueOn: optionalDay(),
    amount: optionalDecimal(18, 2),
    note: optionalText(500),
  })
  .superRefine((v, ctx) => {
    const need = (path: 'on' | 'dueOn' | 'note' | 'amount', missing: boolean) => missing && ctx.addIssue({ code: 'custom', path: [path], message: 'required' });
    need('on', v.action !== 'VOID' && v.on === null);
    need('dueOn', v.action === 'ACCEPT' && v.dueOn === null);
    need('amount', v.action === 'PAY' && v.amount === null);
    need('note', (v.action === 'REFUSE' || v.action === 'VOID') && !v.note);
  });

// ───────────── 核对 ─────────────

export interface LcIssue {
  /** error 很可能被银行拒付;warn 提醒 */
  level: 'error' | 'warn';
  code: string;
  values?: Record<string, string | number>;
}
const SCALE = 4;
const addDays = (d: string, n: number) => new Date(Date.parse(`${d}T00:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);
const daysBetween = (a: string, b: string) => Math.round((Date.parse(`${b}T00:00:00Z`) - Date.parse(`${a}T00:00:00Z`)) / 86_400_000);
/** 信用证最多、最少能用多少钱 */
export const lcLimits = (lc: { amount: string; plusPercent: string; minusPercent: string }) => {
  const [amount, plus, minus] = [toInteger(lc.amount, SCALE), toInteger(lc.plusPercent, 2), toInteger(lc.minusPercent, 2)];
  // 下限往上取,上限往下取,宁可早提醒
  return { max: fromInteger((amount * (10_000n + plus)) / 10_000n, SCALE), min: fromInteger((amount * (10_000n - minus) + 9_999n) / 10_000n, SCALE) };
};
/** 最晚交单日:装运后多少天,但不能晚于有效期 */
export const presentBy = (lc: { presentDays: number; expiresOn: string }, shippedOn: string) => {
  const last = addDays(shippedOn, lc.presentDays);
  return last < lc.expiresOn ? last : lc.expiresOn;
};
const samePlace = (a: string, b: string) => {
  const clean = (v: string) => v.toUpperCase().replace(/[^A-Z0-9\u4e00-\u9fff]/g, '');
  const [x, y] = [clean(a), clean(b)];
  // 信用证常写 “ANY CHINESE PORT”,这种没法对
  return !x || !y || x.startsWith('ANY') || x.includes(y) || y.includes(x);
};

interface LcTerms {
  currencyCode: string;
  amount: string;
  plusPercent: string;
  minusPercent: string;
  latestShipment: string | null;
  expiresOn: string;
  presentDays: number;
  partialAllowed: boolean;
  tradeTerm: string | null;
  loadingPort: string;
  destinationPort: string;
}
interface OrderTerms {
  code: string;
  currencyCode: string;
  total: string;
  deliveryDate: string | null;
  tradeTerm: string | null;
  loadingPort: string;
  destinationPort: string;
  /** 货已经全部出了 */
  gone?: boolean;
}
/** 审证:信用证跟它的订单对不对得上。对不上的要在出货前请客户改证。货已经出完的订单只核对币种和金额,装期、港口和交单看每一票货 */
export function lcOrderIssues(lc: LcTerms, orders: OrderTerms[], today: string): LcIssue[] {
  const issues: LcIssue[] = [];
  const add = (level: LcIssue['level'], code: string, values?: LcIssue['values']) => issues.push({ level, code, values });
  const open = orders.length === 0 || orders.some((o) => !o.gone);
  if (open && lc.expiresOn < today) add('error', 'expired', { date: lc.expiresOn });
  if (orders.length === 0) add('warn', 'noOrder');
  for (const o of orders) if (o.currencyCode !== lc.currencyCode) add('error', 'currency', { order: o.code, currency: o.currencyCode });
  const mine = orders.filter((o) => o.currencyCode === lc.currencyCode);
  const need = mine.reduce((n, o) => n + toInteger(o.total, SCALE), 0n);
  const { max } = lcLimits(lc);
  if (need > toInteger(max, SCALE)) add('error', 'amount', { need: fromInteger(need, SCALE), max, currency: lc.currencyCode });
  for (const o of orders.filter((x) => !x.gone)) {
    if (lc.latestShipment && o.deliveryDate && lc.latestShipment < o.deliveryDate) add('error', 'delivery', { order: o.code, date: o.deliveryDate, latest: lc.latestShipment });
    if (lc.tradeTerm && o.tradeTerm && lc.tradeTerm !== o.tradeTerm) add('error', 'tradeTerm', { order: o.code, term: o.tradeTerm, lc: lc.tradeTerm });
    if (!samePlace(lc.loadingPort, o.loadingPort)) add('warn', 'loadingPort', { order: o.code, port: o.loadingPort, lc: lc.loadingPort });
    if (!samePlace(lc.destinationPort, o.destinationPort)) add('warn', 'destinationPort', { order: o.code, port: o.destinationPort, lc: lc.destinationPort });
  }
  if (open && lc.latestShipment) {
    const days = daysBetween(lc.latestShipment, lc.expiresOn);
    if (days < Math.min(lc.presentDays, 10)) add('warn', 'tight', { days });
  }
  return issues;
}

interface ShipmentTerms {
  id: string;
  /** 装运日:开船日期,没有就用出货日期,再没有用计划日期 */
  on: string;
  /** 货已经出了 */
  shipped: boolean;
  amount: string;
  currencyCode: string;
  tradeTerm: string;
  loadingPort: string;
  destinationPort: string;
  /** 已经交单的日期 */
  presentedOn: string | null;
}
/** 每一票货跟信用证对:装期、金额、分批、港口、交单期。shipments 是同一张信用证的全部,按装运日排好 */
export function lcShipmentIssues(lc: LcTerms, shipments: ShipmentTerms[], today: string): Record<string, { presentBy: string; issues: LcIssue[] }> {
  const { max, min } = lcLimits(lc);
  const sailings = new Set(shipments.map((s) => s.on)).size;
  let used = 0n;
  const out: Record<string, { presentBy: string; issues: LcIssue[] }> = {};
  for (const s of shipments) {
    const issues: LcIssue[] = [];
    const add = (level: LcIssue['level'], code: string, values?: LcIssue['values']) => issues.push({ level, code, values });
    const by = presentBy(lc, s.on);
    if (lc.latestShipment && s.on > lc.latestShipment) add('error', 'lateShipment', { date: s.on, latest: lc.latestShipment });
    else if (lc.latestShipment && !s.shipped && daysBetween(today, lc.latestShipment) <= 10) add(lc.latestShipment < today ? 'error' : 'warn', lc.latestShipment < today ? 'lateShipment' : 'shipSoon', { date: s.on, latest: lc.latestShipment });
    if (s.currencyCode !== lc.currencyCode) add('error', 'shipmentCurrency', { currency: s.currencyCode });
    used += toInteger(s.amount, SCALE);
    if (used > toInteger(max, SCALE)) add('error', 'overdrawn', { used: fromInteger(used, SCALE), max, currency: lc.currencyCode });
    if (!lc.partialAllowed && sailings > 1) add('error', 'partial');
    else if (!lc.partialAllowed && shipments.length === 1 && toInteger(s.amount, SCALE) < toInteger(min, SCALE)) add('warn', 'short', { min, currency: lc.currencyCode });
    if (lc.tradeTerm && s.tradeTerm !== lc.tradeTerm) add('error', 'shipmentTerm', { term: s.tradeTerm, lc: lc.tradeTerm });
    if (!samePlace(lc.loadingPort, s.loadingPort)) add('error', 'shipmentLoading', { port: s.loadingPort, lc: lc.loadingPort });
    if (!samePlace(lc.destinationPort, s.destinationPort)) add('error', 'shipmentDestination', { port: s.destinationPort, lc: lc.destinationPort });
    if (s.presentedOn) {
      if (s.presentedOn > by) add('error', 'presentedLate', { date: s.presentedOn, by });
    } else if (s.shipped) {
      const left = daysBetween(today, by);
      if (left < 0) add('error', 'presentLate', { by });
      else if (left <= 7) add('warn', 'presentSoon', { by, days: left });
    }
    out[s.id] = { presentBy: by, issues };
  }
  return out;
}
