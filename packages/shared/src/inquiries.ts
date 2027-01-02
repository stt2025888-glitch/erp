import { z } from 'zod';
import { day, id, optionalRef, optionalText, text } from './fields.js';
import { CUSTOMER_SOURCES } from './resources.js';

// 询盘,规则见 docs/sales.md

export const INQUIRY_STATUSES = ['OPEN', 'QUOTED', 'CLOSED', 'VOID'] as const;
export type InquiryStatus = (typeof INQUIRY_STATUSES)[number];
/** 列表的分页。LATE 是过了回复日期还没处理的 */
export const INQUIRY_VIEWS = [...INQUIRY_STATUSES, 'LATE', 'ALL'] as const;
/** 不报价的原因 */
export const INQUIRY_CLOSE_REASONS = ['NOT_OURS', 'TOO_SMALL', 'NO_REPLY', 'SPAM', 'OTHER'] as const;

export const inquirySchema = z
  .object({
    date: day(),
    /** 最晚哪天回复 */
    replyBy: day(),
    source: z.enum(CUSTOMER_SOURCES, { error: 'invalid' }).nullish().transform((v) => v ?? null),
    /** 还不是客户的可以先不选,写公司名称 */
    customerId: optionalRef(),
    companyName: optionalText(200),
    contactName: optionalText(100),
    /** 邮箱、电话或聊天账号 */
    contact: optionalText(200),
    /** 客户的询盘号 */
    reference: optionalText(100),
    need: text(4000),
    /** 选了客户就跟客户的负责人,不用传 */
    ownerId: optionalRef(),
  })
  .refine((v) => v.customerId !== null || v.companyName !== '', { path: ['companyName'], error: 'required' })
  .refine((v) => v.replyBy >= v.date, { path: ['replyBy'], error: 'beforeDate' });
export const inquiryCloseSchema = z
  .object({ closeReason: z.enum(INQUIRY_CLOSE_REASONS, { error: 'required' }), note: optionalText(500) })
  .refine((v) => v.closeReason !== 'OTHER' || v.note !== '', { path: ['note'], error: 'required' });
export const inquiryQuoteSchema = z.object({ quotationId: id(), date: day() });
