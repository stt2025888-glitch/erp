import { z } from 'zod';
import { day, decimal, id, isZero, optionalDecimal, optionalRef, optionalText, ref, text } from './fields.js';
import { hasScale } from './sales.js';

// 银行账户余额、转账和其他收支、银行流水对账的字段,规则见 docs/bank.md

/** 期初余额、账户之间转账(含结汇)、其他收入、其他支出 */
export const BANK_ENTRY_KINDS = ['OPENING', 'TRANSFER', 'IN', 'OUT'] as const;
export type BankEntryKind = (typeof BANK_ENTRY_KINDS)[number];

/** 其他收入和支出的类型。profit 是算不算进经营概况的利润:借款、股东投入和押金只是钱的进出 */
export const BANK_TYPES = {
  IN: { TAX_REFUND: true, INTEREST: true, SUBSIDY: true, SCRAP: true, LOAN: false, CAPITAL: false, DEPOSIT_BACK: false, OTHER_IN: true },
  // 车间工人的工资已经按工时算进产品成本,再算一次就重复了
  OUT: { BANK_FEE: true, TAX: true, WAGES: true, FACTORY_WAGES: false, LOAN_INTEREST: true, LOAN_REPAY: false, DIVIDEND: false, DEPOSIT_PAID: false, OTHER_OUT: true },
} as const;
export const typesOf = (kind: 'IN' | 'OUT') => Object.keys(BANK_TYPES[kind]);
export const PROFIT_TYPES = [...Object.entries(BANK_TYPES.IN), ...Object.entries(BANK_TYPES.OUT)].filter(([, counts]) => counts).map(([type]) => type);

const zeroIfBlank = z.preprocess((v) => (v === '' || v == null ? '0' : v), decimal(18, 4));
const positive = (v: string | null) => v === null || !isZero(v);

export const bankEntrySchema = z
  .object({
    kind: z.enum(BANK_ENTRY_KINDS, { error: 'required' }),
    /** 期初余额是这一天结束时的余额 */
    date: day(),
    accountId: ref(),
    amount: decimal(18, 4),
    type: optionalText(20),
    /** 转账:转到哪个账户,对方收到多少(同一币种不用填) */
    toAccountId: optionalRef(),
    toAmount: optionalDecimal(18, 4).refine(positive, 'positive'),
    bankFee: zeroIfBlank,
    rate: optionalDecimal(18, 8).refine(positive, 'positive'),
    party: optionalText(200),
    reference: optionalText(100),
    remark: optionalText(500),
  })
  .superRefine((v, ctx) => {
    const fail = (path: string, message: string) => ctx.addIssue({ code: 'custom', path: [path], message });
    if (v.kind !== 'OPENING' && isZero(v.amount)) fail('amount', 'positive');
    if ((v.kind === 'IN' || v.kind === 'OUT') && !typesOf(v.kind).includes(v.type)) fail('type', 'required');
    if (v.kind === 'TRANSFER' && !v.toAccountId) fail('toAccountId', 'required');
    if (v.kind === 'TRANSFER' && v.toAccountId === v.accountId) fail('toAccountId', 'bankSameAccount');
  });
export type BankEntryInput = z.output<typeof bankEntrySchema>;

/** 银行流水的一行。amount 正数是进账,负数是出账 */
const signed = z.string({ error: 'required' }).trim().regex(/^-?\d{1,14}(\.\d{1,8})?$/, 'number').refine((v) => hasScale(v.replace('-', ''), 4), 'scale');
export const MAX_BANK_LINES = 3000;
export const bankImportSchema = z.object({
  id: id(),
  accountId: ref(),
  fileName: optionalText(200),
  lines: z
    .array(
      z.object({
        date: day(),
        amount: signed.refine((v) => !isZero(v.replace('-', '')), 'positive'),
        balance: z.preprocess((v) => (v === '' || v == null ? null : v), signed.nullable()),
        party: optionalText(300),
        reference: optionalText(200),
        remark: optionalText(500),
      }),
    )
    .min(1, 'bankNoLines')
    .max(MAX_BANK_LINES, 'range'),
});

/** 账里的一笔:收款、退款、付款、转账和其他收支、转账的收入那一边 */
export const MOVE_KINDS = ['RECEIPT', 'REFUND', 'PAYMENT', 'ENTRY', 'TRANSFER_IN'] as const;
export type MoveKind = (typeof MOVE_KINDS)[number];
export const bankMatchSchema = z.object({
  moves: z
    .array(z.object({ kind: z.enum(MOVE_KINDS), id: ref() }))
    .min(1, 'required')
    .max(50, 'range'),
  /** 差额登记成银行手续费(银行出得多或进得少的时候) */
  feeId: optionalRef(),
});
export const bankIgnoreSchema = z.object({ reason: text(200) });
