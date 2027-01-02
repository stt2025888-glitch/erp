import { z } from 'zod';
import { day, decimal, id, isZero, optionalDecimal, optionalRef, optionalText, ref, text } from './fields.js';

// 库存单据的字段和算法,规则见 docs/stock.md

/** 手工录的单据。其他的由采购、生产和出货模块产生 */
export const MANUAL_STOCK_KINDS = ['IN', 'OUT', 'TRANSFER', 'COUNT', 'REVALUE'] as const;
export const STOCK_KINDS = [
  ...MANUAL_STOCK_KINDS,
  'PURCHASE', // 采购收货
  'PURCHASE_RETURN', // 采购退货
  'ISSUE', // 生产领料
  'MATERIAL_RETURN', // 生产退料
  'SUBCONTRACT', // 发料给外加工厂,或从外加工厂收回
  'FINISH', // 完工入库
  'SHIPMENT', // 出货
  'CUSTOMER_RETURN', // 客户退货
] as const;
export type ManualStockKind = (typeof MANUAL_STOCK_KINDS)[number];
export type StockKind = (typeof STOCK_KINDS)[number];

/** 收发存表的各栏:采购、完工、其他入库、出货、领料、其他出库,最后一栏是盘点、调整成本和移仓 */
export const STOCK_REPORT_PARTS = ['purchase', 'finish', 'otherIn', 'ship', 'issue', 'otherOut', 'adjust'] as const;

/** 批次的检验结果。待检和不合格的不能领用和出货 */
export const BATCH_STATUSES = ['PENDING', 'PASSED', 'REJECTED'] as const;
export type BatchStatus = (typeof BATCH_STATUSES)[number];

/** 批次号和序列号:去掉头尾空格,统一大写,免得 a01 和 A01 变成两批 */
const lotNo = (max = 50) =>
  z
    .string({ error: 'invalid' })
    .trim()
    .toUpperCase()
    .max(max, 'tooLong')
    .regex(/^[^\s,;~，；]*$/, 'lotNo')
    .nullish()
    .transform((v) => v ?? '');
export const batchNo = lotNo;
export const serialNos = () =>
  z
    .array(lotNo().refine((v) => v !== '', 'required'))
    .max(2000, 'range')
    .refine((v) => new Set(v).size === v.length, 'serialDuplicate')
    .default([]);
export const stockQuantity = () => decimal(18, 4);
export const positiveQuantity = () => decimal(18, 4).refine((v) => !isZero(v), 'positive');

const stockLine = z.object({
  productId: ref(),
  locationId: optionalRef(),
  /** 只有移仓要填 */
  toLocationId: optionalRef(),
  batchNo: batchNo(),
  serials: serialNos(),
  /** 盘点时是实际数到的数量 */
  quantity: optionalDecimal(18, 4),
  /** 盘点时是打开页面那一刻的系统数量,对不上说明期间有人进出过 */
  expected: optionalDecimal(18, 4),
  /** 每单位成本,本位币。只有 stock.cost 权限能填 */
  unitCost: optionalDecimal(18, 6),
  remark: optionalText(200),
});

export const stockDocumentSchema = z
  .object({
    id: id(),
    kind: z.enum(MANUAL_STOCK_KINDS, { error: 'required' }),
    date: day(),
    remark: text(500),
    lines: z.array(stockLine).min(1, 'stockNoLines').max(300, 'range'),
  })
  .superRefine((v, ctx) => {
    v.lines.forEach((l, i) => {
      const fail = (field: string, message: string) => ctx.addIssue({ code: 'custom', message, path: ['lines', i, field] });
      if (v.kind === 'REVALUE') {
        if (l.unitCost === null) fail('unitCost', 'required');
        return;
      }
      if (!l.locationId) fail('locationId', 'required');
      if (v.kind === 'TRANSFER' && !l.toLocationId) fail('toLocationId', 'required');
      if (v.kind === 'TRANSFER' && l.toLocationId && l.toLocationId === l.locationId) fail('toLocationId', 'sameLocation');
      if (v.kind === 'COUNT') {
        if (l.quantity === null) fail('quantity', 'required');
        if (l.expected === null) fail('expected', 'required');
      } else if (l.serials.length === 0) {
        if (l.quantity === null) fail('quantity', 'required');
        else if (isZero(l.quantity)) fail('quantity', 'positive');
      }
    });
  });
export type StockDocumentInput = z.output<typeof stockDocumentSchema>;

export const reverseSchema = z.object({ id: id(), date: day(), reason: text(500) });

export const inspectSchema = z.object({
  productId: ref(),
  batchNo: batchNo().refine((v) => v !== '', 'required'),
  version: z.number().int().min(1),
  status: z.enum(['PASSED', 'REJECTED']),
  note: optionalText(500),
});

export const reserveSchema = z.object({ salesLineId: ref(), quantity: stockQuantity() });

/**
 * 把一段文字拆成序列号。可以用换行、空格、逗号或分号隔开;A001~A100 表示连续的 100 个。
 * 写错时返回错误代码。
 */
export function parseSerials(input: string): { serials: string[] } | { error: string } {
  const serials: string[] = [];
  for (const part of input.toUpperCase().split(/[\s,;，；、]+/).filter(Boolean)) {
    const [from = '', to, more] = part.split('~');
    if (to === undefined) serials.push(from);
    else {
      const a = /^(.*?)(\d+)$/.exec(from);
      const b = /^(.*?)(\d+)$/.exec(to);
      if (more !== undefined || !a || !b || a[1] !== b[1] || a[2]!.length !== b[2]!.length) return { error: 'serialRange' };
      const [start, end] = [BigInt(a[2]!), BigInt(b[2]!)];
      if (end < start || end - start >= 2000n) return { error: 'serialRange' };
      for (let n = start; n <= end; n++) serials.push(a[1]! + n.toString().padStart(a[2]!.length, '0'));
    }
    if (serials.length > 2000) return { error: 'range' };
  }
  if (new Set(serials).size !== serials.length) return { error: 'serialDuplicate' };
  return { serials };
}

/** 序列号显示时把连续的合并,例:A001~A003, A007 */
export function shortSerials(serials: readonly string[]) {
  const parts: string[] = [];
  let run: { prefix: string; start: string; last: string } | null = null;
  const close = () => run && parts.push(run.start === run.last ? run.prefix + run.start : `${run.prefix}${run.start}~${run.prefix}${run.last}`);
  for (const serial of [...serials].sort()) {
    const m = /^(.*?)(\d+)$/.exec(serial);
    if (m && run && m[1] === run.prefix && m[2]!.length === run.last.length && BigInt(m[2]!) === BigInt(run.last) + 1n) {
      run.last = m[2]!;
      continue;
    }
    close();
    run = m ? { prefix: m[1]!, start: m[2]!, last: m[2]! } : { prefix: serial, start: '', last: '' };
  }
  close();
  return parts;
}
