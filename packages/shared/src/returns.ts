import { z } from 'zod';
import { day, decimal, id, optionalText, ref, text } from './fields.js';
import { positiveQuantity } from './stock.js';

// 客户退货和扣款的字段,规则见 docs/returns.md

/** PENDING 等同意;APPROVED 已同意,等货退回来;DONE 已完成,开始算数;VOID 已作废 */
export const RETURN_STATUSES = ['PENDING', 'APPROVED', 'DONE', 'VOID'] as const;
export const RETURN_ACTIONS = ['APPROVE', 'WITHDRAW', 'VOID'] as const;
export type ReturnStatus = (typeof RETURN_STATUSES)[number];
export type ReturnAction = (typeof RETURN_ACTIONS)[number];

export const returnSchema = z
  .object({
    date: day(),
    shipmentId: ref(),
    /** 货要不要退回来 */
    goodsBack: z.boolean({ error: 'invalid' }),
    /** 要不要补发。补发时先扣掉这些货的全部货款,重新出货时再照原价开发票 */
    replace: z.boolean({ error: 'invalid' }),
    reason: text(500),
    /** 英文说明,印在扣款通知上 */
    remark: optionalText(1000),
    lines: z
      .array(
        z.object({
          id: id(),
          shipmentLineId: ref(),
          quantity: positiveQuantity(),
          /** 扣给客户的金额,原币。要补发时由系统按原价算 */
          credit: z.preprocess((v) => (v === '' || v == null ? '0' : v), decimal(18, 4)),
        }),
      )
      .min(1, 'returnNoLines')
      .max(200, 'range')
      .refine((rows) => new Set(rows.map((r) => r.id)).size === rows.length, 'duplicate')
      .refine((rows) => new Set(rows.map((r) => r.shipmentLineId)).size === rows.length, 'duplicate'),
  });
export type ReturnInput = z.output<typeof returnSchema>;
