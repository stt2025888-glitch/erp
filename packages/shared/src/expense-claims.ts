import { z } from 'zod';
import { currencyCode, day, decimal, id, isZero, optionalRef, optionalText, text } from './fields.js';
import { EXPENSE_TYPES, type ExpenseType } from './finance.js';

// 报销:员工垫的钱。规则见 docs/finance.md

export const EXPENSE_CLAIM_STATUSES = ['DRAFT', 'PENDING', 'APPROVED', 'VOID'] as const;
export type ExpenseClaimStatus = (typeof EXPENSE_CLAIM_STATUSES)[number];
const OFTEN = ['TRAVEL', 'TRANSPORT', 'ENTERTAIN', 'OFFICE', 'TELECOM', 'EXPRESS'] as const;
/** 员工常报的排在前面。外加工费要对上生产工序,不能报销 */
export const EXPENSE_CLAIM_TYPES = [...OFTEN, ...EXPENSE_TYPES.filter((v): v is Exclude<ExpenseType, 'PROCESSING' | (typeof OFTEN)[number]> => v !== 'PROCESSING' && !(OFTEN as readonly string[]).includes(v))];

const claimLine = z.object({
  id: id(),
  date: day(),
  type: z.enum(EXPENSE_CLAIM_TYPES, { error: 'required' }),
  /** 花在什么上 */
  description: text(200),
  amount: decimal(18, 4).refine((v) => !isZero(v), 'positive'),
  /** 为哪张订单花的。不填就是公司日常费用 */
  orderId: optionalRef(),
});
export const expenseClaimSchema = z
  .object({
    date: day(),
    currencyCode: currencyCode(),
    /** 钱打到哪里,给财务看 */
    payeeAccount: optionalText(300),
    remark: optionalText(500),
    lines: z.array(claimLine).min(1, 'claimNoLines').max(100, 'range'),
  })
  .superRefine((v, ctx) => {
    v.lines.forEach((l, i) => {
      if (l.date > v.date) ctx.addIssue({ code: 'custom', path: ['lines', i, 'date'], message: 'claimDate' });
    });
  });
export type ExpenseClaimInput = z.output<typeof expenseClaimSchema>;
export const expenseClaimActionSchema = z
  .object({
    action: z.enum(['SUBMIT', 'WITHDRAW', 'APPROVE', 'REJECT', 'VOID'], { error: 'required' }),
    reason: optionalText(500),
    /** 批准时:费用记在哪一天 */
    date: day().nullish().transform((v) => v ?? null),
  })
  .refine((v) => v.action !== 'APPROVE' || v.date !== null, { path: ['date'], error: 'required' })
  .refine((v) => !['REJECT', 'VOID'].includes(v.action) || v.reason !== '', { path: ['reason'], error: 'required' });

const DIGITS = '零壹贰叁肆伍陆柒捌玖';
/** 人民币大写金额,例:1050.3 → 壹仟零伍拾元叁角整 */
export function chineseAmount(amount: string): string {
  const [whole = '0', fraction = ''] = amount.split('.');
  const digits = whole.replace(/^0+/, '');
  let words = '';
  let gap = false; // 中间空了几位,读一个“零”
  [...digits].forEach((d, i) => {
    const place = digits.length - 1 - i;
    if (d === '0') gap = true;
    else {
      words += `${gap ? '零' : ''}${DIGITS[Number(d)]}${['', '拾', '佰', '仟'][place % 4]}`;
      gap = false;
    }
    // 每四位一段:万、亿、万亿。这一段全是 0 就不写单位
    if (place % 4 === 0 && place > 0 && /[1-9]/.test(digits.slice(Math.max(0, i - 3), i + 1))) words += ['', '万', '亿', '万亿'][place / 4];
  });
  const [jiao, fen] = [Number(fraction[0] ?? 0), Number(fraction[1] ?? 0)];
  const yuan = words && `${words}元`;
  if (!jiao && !fen) return `${yuan || '零元'}整`;
  return `${yuan}${jiao ? `${DIGITS[jiao]}角` : yuan && '零'}${fen ? `${DIGITS[fen]}分` : '整'}`;
}
