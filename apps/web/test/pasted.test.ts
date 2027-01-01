import { expect, it } from 'vitest';
import { pastedLines, pastedNumber } from '../src/sales/pasted';

it('看得懂千分位、币种和单位;看不懂的不猜', () => {
  const at = (v: string, places = 4) => pastedNumber(v, places);
  expect(['1,200', '1,200 pcs', 'US$ 3.50', ' 12.50 ', '0'].map((v) => at(v))).toEqual(['1200', '1200', '3.5', '12.5', '0']);
  expect(['', 'abc', '-5', '1,20', '1.2.3', '3-5', '10 x 20', '0.12345'].map((v) => at(v))).toEqual(Array(8).fill(null));
});

it('跳过标题行和空行,单价可以没有', () => {
  expect(pastedLines('Item\tQty\tPrice\r\nTB-1\t1,000\t$3.2\r\n\r\nTB-2\t50\r\nTB-3\tmany')).toEqual([
    { key: 'TB-1', quantity: '1000', unitPrice: '3.2' },
    { key: 'TB-2', quantity: '50', unitPrice: null },
    { key: 'TB-3', quantity: null, unitPrice: null },
  ]);
});
