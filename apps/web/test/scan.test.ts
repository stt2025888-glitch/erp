import { describe, expect, it } from 'vitest';
import { addInto, pickInto, plusOne, type ProductHit } from '../src/stock/Scan';

const product = (id: string, extra = {}) => ({ id, code: id, nameZh: id, nameEn: '', spec: '', type: 'FINISHED', unitCode: 'PCS', active: true, trackBatch: false, trackSerial: false, ...extra }) as never;
const hit = (id: string, batchNo = '', serialNo = '', extra = {}): ProductHit => ({ kind: 'PRODUCT', product: product(id, extra), batchNo, serialNo });
const stock = [
  { locationId: 'L1', batchNo: 'B1', serials: [] as string[] },
  { locationId: 'L2', batchNo: 'B1', serials: [] },
  { locationId: 'L1', batchNo: 'B2', serials: [] },
];
const mine = (id: string) => (r: { lineId?: string }) => r.lineId === id;

describe('按单拣货时扫码', () => {
  it('单上没有的拦住;有批次的选好仓位,第二个批次另起一行', () => {
    const rows = [{ lineId: 'a', quantity: '10', locationId: 'L2' }, { lineId: 'b', quantity: '5' }];
    expect(pickInto(rows, mine('c'), hit('c'), [], {})).toEqual({ error: 'scanNotHere' });
    expect(pickInto(rows, mine('a'), hit('a', 'B9'), stock, {})).toEqual({ error: 'scanNoStock' });
    const first = pickInto(rows, mine('a'), hit('a', 'B1'), stock, { lineId: 'a' }) as { rows: object[]; at: number };
    // 已经选了 L2,那里也有这个批次,就不换仓位
    expect(first).toEqual({ at: 0, rows: [{ lineId: 'a', quantity: '10', locationId: 'L2', batchNo: 'B1', scanned: true }, rows[1]] });
    expect(pickInto(first.rows, mine('a'), hit('a', 'B1'), stock, { lineId: 'a' })).toEqual(first);
    const second = pickInto(first.rows, mine('a'), hit('a', 'B2'), stock, { lineId: 'a' }) as { rows: object[]; at: number };
    expect(second.at).toBe(1);
    expect(second.rows).toEqual([first.rows[0], { lineId: 'a', locationId: 'L1', batchNo: 'B2', scanned: true }, rows[1]]);
  });

  it('序列号一个一个加,扫过的不重复', () => {
    const places = [{ locationId: 'L1', batchNo: '', serials: ['S1', 'S2'] }, { locationId: 'L2', batchNo: '', serials: ['S3'] }];
    let rows: object[] = [{ lineId: 'a', serials: [] }];
    for (const s of ['S1', 'S2', 'S3']) rows = (pickInto(rows, mine('a'), hit('a', '', s), places, { lineId: 'a', serials: [] }) as { rows: object[] }).rows;
    expect(rows).toEqual([
      { lineId: 'a', locationId: 'L1', batchNo: '', serials: ['S1', 'S2'], scanned: true },
      { lineId: 'a', locationId: 'L2', batchNo: '', serials: ['S3'], scanned: true },
    ]);
    expect(pickInto(rows, mine('a'), hit('a', '', 'S2'), places, {})).toEqual({ error: 'scanTwice' });
  });
});

describe('一件一件扫进单据', () => {
  it('同一种加 1,先用空的那一行', () => {
    const one = addInto([{}], hit('a'), null) as { rows: object[] };
    expect(one.rows).toEqual([{ productId: 'a', quantity: '1', scanned: true }]);
    const two = addInto(one.rows, hit('a'), null) as { rows: object[] };
    expect(two.rows).toMatchObject([{ quantity: '2' }]);
    expect(addInto(two.rows, hit('b'), null)).toMatchObject({ at: 1, rows: [{ quantity: '2' }, { productId: 'b', quantity: '1' }] });
    expect(plusOne('9007199254740993.5')).toBe('9007199254740994.5');
  });

  it('出库按批次找仓位;只扫到编号的不乱加数量', () => {
    const batched = { trackBatch: true };
    const one = addInto([], hit('a', 'B2', '', batched), stock) as { rows: object[] };
    expect(one.rows).toEqual([{ productId: 'a', locationId: 'L1', batchNo: 'B2', quantity: '1', scanned: true }]);
    expect((addInto(one.rows, hit('a', 'B2', '', batched), stock) as { rows: object[] }).rows).toMatchObject([{ quantity: '2' }]);
    expect((addInto(one.rows, hit('a', 'B1', '', batched), stock) as { rows: object[] }).rows).toMatchObject([{ batchNo: 'B2' }, { batchNo: 'B1', quantity: '1' }]);
    expect((addInto([], hit('a', '', '', batched), stock) as { rows: object[] }).rows).toEqual([{ productId: 'a', scanned: true }]);
    expect(addInto([], hit('a'), [])).toEqual({ error: 'scanNoStock' });
  });
});
