import { describe, expect, it } from 'vitest';
import { parseSerials, shortSerials, stockDocumentSchema } from '../src/index.js';

describe('序列号', () => {
  it('可以逐个录,也可以录一段', () => {
    expect(parseSerials(' a1, A2；a3\nb-007~B-010 ')).toEqual({
      serials: ['A1', 'A2', 'A3', 'B-007', 'B-008', 'B-009', 'B-010'],
    });
    expect(parseSerials('')).toEqual({ serials: [] });
  });

  it('写错的一段和重复的都会指出来', () => {
    for (const bad of ['A1~B2', 'A10~A9', 'A1~A10', 'A1~', 'A1~A2~A3', 'A00001~A99999']) {
      expect(parseSerials(bad), bad).toEqual({ error: 'serialRange' });
    }
    expect(parseSerials('A1 a1')).toEqual({ error: 'serialDuplicate' });
  });

  it('显示时把连续的合并', () => {
    expect(shortSerials(['A003', 'A001', 'A002', 'A007', 'X', 'B9', 'B10'])).toEqual(['A001~A003', 'A007', 'B10', 'B9', 'X']);
    expect(shortSerials([])).toEqual([]);
  });
});

describe('出入库单', () => {
  const id = '3f1c2a52-6f0d-4c2b-9d0e-0a4b6c1d2e3f';
  const base = { id, date: '2026-12-31', remark: '测试' };
  const line = { productId: id, locationId: id };
  const codes = (input: object) => stockDocumentSchema.safeParse(input).error?.issues.map((i) => `${i.path.join('.')} ${i.message}`);

  it('每种单据要填的内容不一样', () => {
    expect(codes({ ...base, kind: 'IN', lines: [] })).toEqual(['lines stockNoLines']);
    expect(codes({ ...base, kind: 'IN', lines: [line] })).toEqual(['lines.0.quantity required']);
    expect(codes({ ...base, kind: 'OUT', lines: [{ ...line, quantity: '0' }] })).toEqual(['lines.0.quantity positive']);
    expect(codes({ ...base, kind: 'IN', lines: [{ ...line, serials: ['a1'] }] })).toBeUndefined();
    expect(codes({ ...base, kind: 'TRANSFER', lines: [{ ...line, quantity: '1' }] })).toEqual(['lines.0.toLocationId required']);
    expect(codes({ ...base, kind: 'TRANSFER', lines: [{ ...line, toLocationId: id, quantity: '1' }] })).toEqual(['lines.0.toLocationId sameLocation']);
    expect(codes({ ...base, kind: 'COUNT', lines: [{ ...line, quantity: '0', expected: '3' }] })).toBeUndefined();
    expect(codes({ ...base, kind: 'REVALUE', lines: [{ productId: id }] })).toEqual(['lines.0.unitCost required']);
  });
});
