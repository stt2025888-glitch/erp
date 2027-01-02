import { z } from 'zod';
import { day, decimal, isZero, optionalRef, optionalText, ref, text } from './fields.js';

// 客户质量反馈的字段和规则,见 docs/quality.md

/** OPEN 待指派;PROCESSING 处理中;REVIEW 等客户确认;CLOSED 已结案;VOID 已作废 */
export const QUALITY_STATUSES = ['OPEN', 'PROCESSING', 'REVIEW', 'CLOSED', 'VOID'] as const;
export const QUALITY_ACTIONS = ['ASSIGN', 'SUBMIT', 'WITHDRAW', 'REJECT', 'CLOSE', 'REOPEN', 'VOID'] as const;
export const SEVERITIES = ['CRITICAL', 'MAJOR', 'MINOR'] as const;
/** 责任归类:问题出在哪个环节 */
export const CAUSE_TYPES = ['DESIGN', 'MATERIAL', 'PRODUCTION', 'SUBCONTRACT', 'PACKING', 'TRANSPORT', 'USAGE', 'OTHER'] as const;
export type QualityStatus = (typeof QUALITY_STATUSES)[number];
export type QualityAction = (typeof QUALITY_ACTIONS)[number];
export type Severity = (typeof SEVERITIES)[number];
export type CauseType = (typeof CAUSE_TYPES)[number];

/** 每个操作:在哪些状态可以做、需要哪些权限中的一个、要不要写原因 */
export const QUALITY_FLOW: Record<
  QualityAction,
  { from: readonly QualityStatus[]; to: QualityStatus; any: readonly ('quality.edit' | 'quality.solve')[]; note?: true }
> = {
  ASSIGN: { from: ['OPEN', 'PROCESSING'], to: 'PROCESSING', any: ['quality.edit', 'quality.solve'] },
  SUBMIT: { from: ['PROCESSING'], to: 'REVIEW', any: ['quality.solve'] },
  WITHDRAW: { from: ['REVIEW'], to: 'PROCESSING', any: ['quality.solve'] },
  REJECT: { from: ['REVIEW'], to: 'PROCESSING', any: ['quality.edit'], note: true },
  CLOSE: { from: ['REVIEW'], to: 'CLOSED', any: ['quality.edit'] },
  REOPEN: { from: ['CLOSED'], to: 'PROCESSING', any: ['quality.edit'], note: true },
  VOID: { from: ['OPEN', 'PROCESSING', 'REVIEW'], to: 'VOID', any: ['quality.edit'], note: true },
};

const optionalDay = () => day().nullish().transform((v) => v ?? null);
const blankToNull = (v: unknown) => (v === '' || v === undefined ? null : v);

export const qualityFeedbackSchema = z.object({
  date: day(),
  customerId: ref(),
  contactName: optionalText(100),
  orderId: optionalRef(),
  productId: optionalRef(),
  batchNo: optionalText(200),
  quantity: z.preprocess(blankToNull, decimal(18, 4).refine((v) => !isZero(v), 'positive').nullable()),
  defectTypeId: ref(),
  severity: z.enum(SEVERITIES, { error: 'required' }),
  title: text(100),
  description: text(5000),
  customerRequest: optionalText(2000),
  /** 客户的原话,原样保存 */
  sourceText: optionalText(20_000),
});
export type QualityFeedback = z.output<typeof qualityFeedbackSchema>;

export const qualitySolutionSchema = z.object({
  containment: optionalText(5000),
  rootCause: optionalText(5000),
  causeType: z.enum(CAUSE_TYPES, { error: 'invalid' }).nullish().transform((v) => v ?? null),
  corrective: optionalText(5000),
  preventive: optionalText(5000),
});
export type QualitySolution = z.output<typeof qualitySolutionSchema>;

export const qualityReplySchema = z.object({ customerReply: optionalText(10_000) });
export const qualityAssignSchema = z.object({ assigneeId: ref(), dueDate: optionalDay() });

/** 整改事项:要落实的事、谁做、哪天前做好 */
export const qualityTaskSchema = z.object({ title: text(200), assigneeId: ref(), dueDate: day() });
export const QUALITY_TASK_MAX = 30;

/** 处理报告里要写英文的几段,和反馈单上的字段同名 */
export const QUALITY_REPORT_FIELDS = ['title', 'description', 'containment', 'rootCause', 'corrective', 'preventive'] as const;
export const qualityReportSchema = z.object({
  title: optionalText(200),
  description: optionalText(5000),
  containment: optionalText(5000),
  rootCause: optionalText(5000),
  corrective: optionalText(5000),
  preventive: optionalText(5000),
});

/** 提交方案前必须填好的内容 */
export const missingForSolution = (v: QualitySolution) =>
  (['rootCause', 'causeType', 'corrective'] as const).filter((f) => !v[f]).map((path) => ({ path, code: 'required' }));

export const QUALITY_FILE_TYPES = ['image/jpeg', 'image/png', 'image/webp', 'image/gif', 'application/pdf'] as const;
export const QUALITY_FILE_STAGES = ['FEEDBACK', 'SOLUTION'] as const;
export type QualityFileStage = (typeof QUALITY_FILE_STAGES)[number];
/** 每个文件最多 10 MB,每张反馈单最多 30 个 */
export const QUALITY_FILE_MAX = 10 * 1024 * 1024;
export const QUALITY_FILE_COUNT = 30;
