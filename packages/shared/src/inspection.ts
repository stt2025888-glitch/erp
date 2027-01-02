import { z } from 'zod';
import { day, optionalText, ref, text } from './fields.js';
import { batchNo, positiveQuantity } from './stock.js';
import { SEVERITIES } from './quality.js';

// 验货:来料、生产和出货前。规则见 docs/inspection.md

/** INCOMING 来料;PROCESS 生产中;FINAL 出货前 */
export const INSPECTION_KINDS = ['INCOMING', 'PROCESS', 'FINAL'] as const;
export type InspectionKind = (typeof INSPECTION_KINDS)[number];
/** DRAFT 在验;DONE 有结论;VOID 已作废 */
export const INSPECTION_STATUSES = ['DRAFT', 'DONE', 'VOID'] as const;
export type InspectionStatus = (typeof INSPECTION_STATUSES)[number];
/** PASS 合格;ACCEPTED 有问题但让步接收;FAIL 不合格 */
export const INSPECTION_RESULTS = ['PASS', 'ACCEPTED', 'FAIL'] as const;
export type InspectionResult = (typeof INSPECTION_RESULTS)[number];

// ───────────── 抽样标准 GB/T 2828.1(等同 ISO 2859-1、ANSI Z1.4),正常检验一次抽样 ─────────────

/** 检验水平。FULL 是全检 */
export const INSPECTION_LEVELS = ['I', 'II', 'III', 'S-1', 'S-2', 'S-3', 'S-4', 'FULL'] as const;
export type InspectionLevel = (typeof INSPECTION_LEVELS)[number];
/** 每个字码的样本量 */
const SIZES = { A: 2, B: 3, C: 5, D: 8, E: 13, F: 20, G: 32, H: 50, J: 80, K: 125, L: 200, M: 315, N: 500, P: 800, Q: 1250, R: 2000 } as const;
const LETTERS = Object.keys(SIZES) as (keyof typeof SIZES)[];
/** 批量到多少为止用哪个字码,最后一个是更大的 */
const LOTS = [8, 15, 25, 50, 90, 150, 280, 500, 1200, 3200, 10_000, 35_000, 150_000, 500_000] as const;
const CODES: Record<Exclude<InspectionLevel, 'FULL'>, string> = {
  'S-1': 'AAAABBBBCCCCDDD',
  'S-2': 'AAABBBCCCDDDEEE',
  'S-3': 'AABBCCDDEEFFGGH',
  'S-4': 'AABCCDEEFGGHJJK',
  I: 'AABCCDEFGHJKLMN',
  II: 'ABCDEFGHJKLMNPQ',
  III: 'BCDEFGHJKLMNPQR',
};
/** 常用的接收质量限。“0”是一个都不行 */
export const AQLS = ['0', '0.065', '0.10', '0.15', '0.25', '0.40', '0.65', '1.0', '1.5', '2.5', '4.0', '6.5'] as const;
export type Aql = (typeof AQLS)[number];
/** 沿着对角线每一格的接收数。第 1 格是 0,后两格在标准里是箭头 */
const ACCEPT = [0, null, null, 1, 2, 3, 5, 7, 10, 14, 21] as const;

/** 一个字码配一个 AQL:真正要用的字码(箭头指向的那一格)和接收数 */
export function planFor(letter: number, aql: Aql) {
  if (aql === '0') return { letter, accept: 0 };
  // AQL 6.5 的“接收数 0”在字码 A,每严一级往后移一格
  const zero = AQLS.length - 1 - AQLS.indexOf(aql);
  const step = letter - zero;
  // ↓ 用下面第一个,↑ 用上面第一个
  const at = step < 0 ? 0 : step === 1 ? 0 : step === 2 ? 3 : Math.min(step, ACCEPT.length - 1);
  const target = Math.min(zero + at, LETTERS.length - 1);
  return { letter: target, accept: ACCEPT[target - zero] ?? 0 };
}

/**
 * 抽多少件、每一类最多允许几个。致命缺陷一个都不行。
 * 主要和次要的样本量不一样时,两类都按大的那个抽;样本不小于批量时就是全检。
 */
export function samplingPlan(lot: number, level: InspectionLevel, major: Aql, minor: Aql) {
  const size = Math.max(1, Math.ceil(lot));
  if (level === 'FULL' || size < 2) return { letter: '', sampleSize: size, critical: 0, major: 0, minor: 0 };
  const band = LOTS.findIndex((max) => size <= max);
  const code = CODES[level][band < 0 ? LOTS.length : band] as keyof typeof SIZES;
  const start = LETTERS.indexOf(code);
  const letter = Math.max(planFor(start, major).letter, planFor(start, minor).letter);
  return {
    letter: LETTERS[letter]!,
    sampleSize: Math.min(size, SIZES[LETTERS[letter]!]),
    critical: 0,
    major: planFor(letter, major).accept,
    minor: planFor(letter, minor).accept,
  };
}

/** 一项检查的结果:没问题、有问题、不适用。空着就是还没查 */
export const CHECK_RESULTS = ['OK', 'NG', 'NA'] as const;
const count = () => z.int({ error: 'number' }).min(1, 'positive').max(1_000_000, 'range');

export const inspectionSchema = z.object({
  kind: z.enum(INSPECTION_KINDS, { error: 'required' }),
  /** 采购单、生产单或发货单 */
  sourceId: ref(),
  productId: ref(),
  batchNo: batchNo(),
  lotQuantity: positiveQuantity(),
  date: day(),
  inspector: text(100),
  /** 在哪里验,例如供应商的工厂 */
  place: optionalText(200),
  level: z.enum(INSPECTION_LEVELS, { error: 'required' }),
  aqlMajor: z.enum(AQLS, { error: 'required' }),
  aqlMinor: z.enum(AQLS, { error: 'required' }),
  checks: z
    .array(z.object({ name: text(100), result: z.enum(CHECK_RESULTS).nullish().transform((v) => v ?? null), note: optionalText(500) }))
    .max(50, 'range')
    .default([]),
  defects: z
    .array(z.object({ name: text(100), severity: z.enum(SEVERITIES, { error: 'required' }), quantity: count(), note: optionalText(500) }))
    .max(100, 'range')
    .default([]),
  remark: optionalText(2000),
});
export type InspectionInput = z.output<typeof inspectionSchema>;

/** 结论。除了合格都要写原因 */
export const inspectionResultSchema = z
  .object({ result: z.enum(INSPECTION_RESULTS, { error: 'required' }), conclusion: optionalText(1000) })
  .refine((v) => v.result === 'PASS' || v.conclusion, { path: ['conclusion'], message: 'required' });

/** 按抽样标准和检查项目,该不该判合格 */
export function suggestResult(v: {
  checks: readonly { result: string | null }[];
  defects: readonly { severity: string; quantity: number }[];
  acceptMajor: number;
  acceptMinor: number;
}) {
  const found = (severity: string) => v.defects.reduce((s, d) => s + (d.severity === severity ? d.quantity : 0), 0);
  const counts = { critical: found('CRITICAL'), major: found('MAJOR'), minor: found('MINOR') };
  const ok = counts.critical === 0 && counts.major <= v.acceptMajor && counts.minor <= v.acceptMinor && v.checks.every((c) => c.result !== 'NG');
  return { ...counts, result: (ok ? 'PASS' : 'FAIL') as InspectionResult };
}
