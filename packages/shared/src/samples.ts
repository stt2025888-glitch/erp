import { z } from 'zod';
import { day, decimal, id, isZero, optionalRef, optionalText, ref, text } from './fields.js';

// 样品单,规则见 docs/sales.md

export const SAMPLE_STATUSES = ['PREPARING', 'SENT', 'CLOSED', 'VOID'] as const;
export type SampleStatus = (typeof SAMPLE_STATUSES)[number];
/** 列表的分页。WAITING 是寄出 14 天以上还没有反馈的 */
export const SAMPLE_VIEWS = ['OPEN', 'PREPARING', 'SENT', 'WAITING', 'CLOSED', 'VOID', 'ALL'] as const;
export const SAMPLE_WAITING_DAYS = 14;
/** 客户怎么说:可以、要修改、不要 */
export const SAMPLE_RESULTS = ['APPROVED', 'CHANGE', 'REJECTED'] as const;
export const SAMPLE_PAYERS = ['SELLER', 'BUYER'] as const;

const optionalDay = () => day().nullish().transform((v) => v ?? null);

/** productId 为空表示还没有产品资料的新样品,自己写名称 */
const item = z
  .object({
    id: id(),
    productId: optionalRef(),
    name: optionalText(200),
    quantity: decimal(18, 4).refine((v) => !isZero(v), 'positive'),
    unitCode: text(20),
    remark: optionalText(500),
  })
  .refine((v) => v.productId !== null || v.name !== '', { path: ['name'], error: 'required' });

export const sampleSchema = z.object({
  date: day(),
  customerId: ref(),
  contactName: optionalText(100),
  address: optionalText(1000),
  needBy: optionalDay(),
  samplePayer: z.enum(SAMPLE_PAYERS, { error: 'required' }),
  freightPayer: z.enum(SAMPLE_PAYERS, { error: 'required' }),
  items: z
    .array(item)
    .min(1, 'required')
    .max(50, 'range')
    .refine((rows) => new Set(rows.map((r) => r.id)).size === rows.length, 'duplicate'),
  remark: optionalText(1000),
});
export const sampleSentSchema = z.object({ sentDate: day(), courier: text(100), trackingNo: optionalText(100) });
export const sampleFeedbackSchema = z.object({
  feedbackDate: day(),
  result: z.enum(SAMPLE_RESULTS, { error: 'required' }),
  feedback: optionalText(2000),
});
