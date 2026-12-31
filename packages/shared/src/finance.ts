import { z } from 'zod';
import { compareDecimal, currencyCode, day, decimal, isZero, optionalDecimal, optionalRef, optionalText, text } from './fields.js';
import type { Permission } from './permissions.js';

// 供应商付款、费用和锁账的字段,规则见 docs/finance.md

/** 资金流水里有全部客户的收款,几个权限都要有 */
export const CASH_PERMISSIONS = ['payment.view', 'order.view', 'customer.viewAll'] as const satisfies readonly Permission[];

export const EXPENSE_TYPES = ['PROCESSING', 'FREIGHT', 'CUSTOMS', 'INSURANCE', 'COMMISSION', 'INSPECTION', 'EXPRESS', 'TRAVEL', 'OTHER'] as const;
export type ExpenseType = (typeof EXPENSE_TYPES)[number];

const amount = () => decimal(18, 4).refine((v) => !isZero(v), 'positive');
const zeroIfBlank = z.preprocess((v) => (v === '' || v == null ? '0' : v), decimal(18, 4));
/** 实际结算的汇率。不填就用汇率表里当天的 */
const rate = optionalDecimal(18, 8).refine((v) => v === null || !isZero(v), 'positive');

export const paymentSchema = z
  .object({
    date: day(),
    /** 付给登记过的供应商,或者只写收款方名称 */
    supplierId: optionalRef(),
    payeeName: optionalText(200),
    currencyCode: currencyCode(),
    rate,
    bankFee: zeroIfBlank,
    bankAccountId: optionalRef(),
    reference: optionalText(100),
    remark: optionalText(500),
    lines: z
      .array(z.object({ purchaseOrderId: optionalRef(), expenseId: optionalRef(), amount: amount() }))
      .min(1, 'paymentNoLines')
      .max(200, 'range')
      .refine((rows) => rows.every((r) => (r.purchaseOrderId === null) !== (r.expenseId === null)), 'invalid')
      .refine((rows) => new Set(rows.map((r) => r.purchaseOrderId ?? r.expenseId)).size === rows.length, 'duplicate'),
  })
  .refine((v) => v.supplierId !== null || v.payeeName !== '', { path: ['payeeName'], error: 'required' });
export type PaymentInput = z.output<typeof paymentSchema>;

export const expenseSchema = z
  .object({
    date: day(),
    type: z.enum(EXPENSE_TYPES, { error: 'required' }),
    supplierId: optionalRef(),
    payeeName: optionalText(200),
    currencyCode: currencyCode(),
    amount: amount(),
    rate,
    dueDate: day().nullish().transform((v) => v ?? null),
    /** 发票号或账单号 */
    reference: optionalText(100),
    /** 算到哪张发货单或哪张订单的利润里。都不填就是公司日常费用 */
    shipmentId: optionalRef(),
    orderId: optionalRef(),
    /** 外加工费:生产单的哪道外加工工序 */
    operationId: optionalRef(),
    remark: optionalText(500),
  })
  .refine((v) => v.supplierId !== null || v.payeeName !== '', { path: ['payeeName'], error: 'required' })
  .refine((v) => [v.shipmentId, v.orderId, v.operationId].filter(Boolean).length <= 1, { path: ['orderId'], error: 'expenseOneTarget' })
  // 加工费要对上工序,才能算进产品成本
  .refine((v) => (v.type === 'PROCESSING') === (v.operationId !== null), { path: ['operationId'], error: 'required' })
  .refine((v) => v.dueDate === null || v.dueDate >= v.date, { path: ['dueDate'], error: 'beforeDate' });
export type ExpenseInput = z.output<typeof expenseSchema>;

export const voidSchema = z.object({ version: z.number().int().min(1), reason: text(500) });
export const periodSchema = z.object({ version: z.number().int().min(1), lockedThrough: day().nullable(), reason: optionalText(500) });

/** 应付的筛选:现在该付的、过期没付的、付多了(定金或退货)的、全部 */
export const PAYABLE_FILTERS = ['OWED', 'OVERDUE', 'PREPAID', 'ALL'] as const;
export const isOver = (a: string, b: string) => compareDecimal(a, b) > 0;
