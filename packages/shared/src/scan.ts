import { z } from 'zod';
import { fromInteger, isZero, toInteger } from './fields.js';

// 标签上二维码的内容,和扫码后怎么认。规则见 docs/stock.md 的“标签和扫码”

/** 产品写编号,有批次或序列号的接在后面;仓位写 @仓库/仓位。别的系统扫出来也看得懂 */
export const productCode = (code: string, batchNo = '', serialNo = '') => [code, batchNo, serialNo].join('|').replace(/\|+$/, '');
export const locationCode = (warehouse: string, location: string) => `@${warehouse}/${location}`;

export type Scanned = { kind: 'PRODUCT'; code: string; batchNo: string; serialNo: string } | { kind: 'LOCATION'; warehouse: string; location: string } | { kind: 'TEXT'; text: string };

/** 认出自己标签上的内容;别的条码(产品条码、供应商的批次、序列号)原样交给后端去找 */
export function parseScan(value: string): Scanned {
  const text = value.trim();
  const place = /^@([^/|]+)\/([^|]+)$/.exec(text);
  if (place) return { kind: 'LOCATION', warehouse: place[1]!.toUpperCase(), location: place[2]!.toUpperCase() };
  const parts = text.split('|').map((p) => p.trim().toUpperCase());
  if (parts.length > 1 && parts.length <= 3 && parts[0]) return { kind: 'PRODUCT', code: parts[0], batchNo: parts[1] ?? '', serialNo: parts[2] ?? '' };
  return { kind: 'TEXT', text };
}
export const scanQuery = z.object({ code: z.string({ error: 'required' }).trim().min(1, 'required').max(300, 'tooLong') });

/** 一批货分成几箱:每箱装多少,最后一箱装剩下的。对不上时是空的,标签上就不写数量 */
export function cartonQuantities(quantity: string, cartons: number, perCarton: string | null): (string | null)[] {
  if (cartons < 1) return [];
  const empty = Array<string | null>(cartons).fill(null);
  const total = toInteger(quantity, 4);
  const count = BigInt(cartons);
  const each = perCarton && !isZero(perCarton) ? toInteger(perCarton, 4) : total % count === 0n ? total / count : 0n;
  const last = total - each * (count - 1n);
  return each > 0n && last > 0n && last <= each ? empty.map((_, i) => fromInteger(i === cartons - 1 ? last : each, 4)) : empty;
}
