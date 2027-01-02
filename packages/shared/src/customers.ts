import { z } from 'zod';
import { day, text } from './fields.js';

/** 客户跟进:用什么方式联系的 */
export const FOLLOW_UP_KINDS = ['EMAIL', 'CALL', 'CHAT', 'VISIT', 'FAIR', 'OTHER'] as const;

export const followUpSchema = z
  .object({
    date: day(),
    kind: z.enum(FOLLOW_UP_KINDS, { error: 'required' }),
    content: text(2000),
    /** 约好下次联系的日期,到了在首页提醒 */
    nextDate: day().nullish().transform((v) => v ?? null),
  })
  .refine((v) => v.nextDate === null || v.nextDate >= v.date, { path: ['nextDate'], error: 'beforeDate' });
