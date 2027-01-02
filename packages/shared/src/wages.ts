import { z } from 'zod';
import { day, decimal, id, isZero, optionalRef, optionalText, ref, text } from './fields.js';

// 计件工资:每道工序一件多少钱,按报工自动算。规则见 docs/wages.md

/** DRAFT 草稿,数字跟着报工变;CONFIRMED 已确认,抄下来不再变;VOID 已作废 */
export const WAGE_STATUSES = ['DRAFT', 'CONFIRMED', 'VOID'] as const;
export type WageStatus = (typeof WAGE_STATUSES)[number];

/** 单价。空着是还没有定,0 是这道工序不按件算钱 */
export const pieceRateSchema = z.object({
  rates: z
    .array(
      z.object({
        /** 不填产品就是所有产品都用这个单价 */
        productId: optionalRef(),
        operation: text(100),
        unitRate: z.preprocess((v) => (v === '' || v == null ? null : v), decimal(18, 4).nullable()),
        /** 改以前看到的版本,0 是还没有定过 */
        version: z.number().int().min(0),
      }),
    )
    .min(1, 'required')
    .max(200, 'range'),
});

/** 加钱是正数,扣钱是负数 */
const signedAmount = z
  .string({ error: 'required' })
  .trim()
  .regex(/^-?\d{1,14}(\.\d{1,4})?$/, 'number')
  .refine((v) => !isZero(v.replace('-', '')), 'positive');

export const wageSheetSchema = z
  .object({
    from: day(),
    to: day(),
    remark: optionalText(500),
    adjustments: z
      .array(z.object({ worker: text(100), amount: signedAmount, reason: text(200) }))
      .max(500, 'range')
      .default([]),
  })
  .refine((v) => v.to >= v.from, { path: ['to'], message: 'beforeDate' });

/** 确认时带上看到的合计,和现在算出来的不一样就要重新看一遍 */
export const wageConfirmSchema = z.object({ total: z.string().max(40) });
export const wagePaySchema = z.object({ entryId: id(), date: day(), accountId: ref() });
