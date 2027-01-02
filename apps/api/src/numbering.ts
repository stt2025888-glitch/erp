import type { Tx } from './db.js';
import { AppError } from './errors.js';

/** 单据编号,按单据日期的年月分段,例:PO202612-001。取号是一条原子更新,同时建立也不会重复 */
export async function nextCode(tx: Tx, prefix: string, date: string) {
  const key = `${prefix}${date.slice(0, 7).replace('-', '')}`;
  const [row] = await tx.$queryRaw<{ last: number }[]>`
    INSERT INTO "NumberSequence" (key, last) VALUES (${key}, 1)
    ON CONFLICT (key) DO UPDATE SET last = "NumberSequence".last + 1
    RETURNING last`;
  if (!row) throw new AppError(500, 'server');
  return `${key}-${String(row.last).padStart(3, '0')}`;
}
