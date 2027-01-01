import { describe, expect, it } from 'vitest';
import { cartonQuantities, locationCode, parseScan, productCode } from '../src/index.js';

describe('标签上的条码', () => {
  it('自己印的能认回来,别的原样返回', () => {
    expect(productCode('P-1')).toBe('P-1');
    expect(parseScan(productCode('P-1', 'L/26'))).toEqual({ kind: 'PRODUCT', code: 'P-1', batchNo: 'L/26', serialNo: '' });
    expect(parseScan(productCode('P-1', '', 'SN9'))).toEqual({ kind: 'PRODUCT', code: 'P-1', batchNo: '', serialNo: 'SN9' });
    expect(parseScan(locationCode('WH1', 'A/01'))).toEqual({ kind: 'LOCATION', warehouse: 'WH1', location: 'A/01' });
    for (const text of ['6901234567892', '|x', 'a|b|c|d', '@WH1']) expect(parseScan(` ${text}\n`)).toEqual({ kind: 'TEXT', text });
  });

  it('每箱装多少:最后一箱装剩下的,对不上就不写', () => {
    expect(cartonQuantities('100', 3, '40')).toEqual(['40', '40', '20']);
    expect(cartonQuantities('100.5', 2, null)).toEqual(['50.25', '50.25']);
    expect(cartonQuantities('100', 3, null)).toEqual([null, null, null]);
    expect(cartonQuantities('100', 2, '40')).toEqual([null, null]);
    expect(cartonQuantities('100', 5, '40')).toEqual(Array(5).fill(null));
    expect(cartonQuantities('100', 0, '40')).toEqual([]);
  });
});
