import { describe, expect, it } from 'vitest';
import { amountInWords, belowMargin, convertPrice, multiply, salesTotals, splitPayment, subtractDecimal, wholeCartons } from '../src/index.js';

describe('金额', () => {
  it('凑整箱:已经是整箱的不变,小数也准', () => {
    expect(wholeCartons('30', '12')).toBe('36');
    expect(wholeCartons('36', '12')).toBe('36');
    expect(wholeCartons('0.5001', '0.25')).toBe('0.75');
    expect(wholeCartons('5', '0')).toBe('5');
    expect(wholeCartons('30.123456', '12')).toBe('36'); // 位数太多也不会变大
  });
  it('按币种小数位四舍五入,没有浮点误差', () => {
    expect(multiply('3', '1.005', 2)).toBe('3.02'); // 3.015
    expect(multiply('1', '1.005', 2)).toBe('1.01'); // 浮点数会得到 1.00
    expect(multiply('100', '0.0049', 0)).toBe('0');
    expect(multiply('99999999999999.9999', '1', 4)).toBe('99999999999999.9999');
    expect(multiply('1234.56', '7.12345678', 2)).toBe('8794.33');
  });
  it('逐行取整再相加,减折扣加费用', () => {
    const lines = [
      { quantity: '3', unitPrice: '0.335' },
      { quantity: '3', unitPrice: '0.335' },
    ];
    expect(salesTotals({ lines, charges: [{ amount: '10.5' }], discount: '0.02' }, 2)).toEqual({
      amounts: ['1.01', '1.01'],
      goods: '2.02',
      charges: '10.5',
      total: '12.5',
    });
    expect(salesTotals({ lines, charges: [{ amount: '10' }], discount: '2.03' }, 2)).toBeNull();
    expect(salesTotals({ lines: [], charges: [], discount: '0' }, 2)?.total).toBe('0');
  });
});

describe('最低利润率', () => {
  // 100 个 × 10 USD × 7 = 7000 CNY
  const p = { amount: '1000', quantity: '100', rate: '7', goods: '1000', discount: '0', minMarginPercent: '20' };
  it('刚好等于最低值不用审批,低一点点就要', () => {
    expect(belowMargin({ ...p, unitCost: '56' })).toBe(false); // (70-56)/70 = 20%
    expect(belowMargin({ ...p, unitCost: '56.000001' })).toBe(true);
  });
  it('折扣摊进售价', () => {
    expect(belowMargin({ ...p, unitCost: '56', discount: '0.01' })).toBe(true);
    expect(belowMargin({ ...p, unitCost: '50.4', discount: '100' })).toBe(false); // 63 × 80% = 50.4
  });
  it('最低 0% 表示不能亏本', () => {
    expect(belowMargin({ ...p, minMarginPercent: '0', unitCost: '70' })).toBe(false);
    expect(belowMargin({ ...p, minMarginPercent: '0', unitCost: '70.01' })).toBe(true);
  });
});

it('英文大写金额', () => {
  expect(amountInWords('12345.5', 'US Dollar', 2)).toBe(
    'SAY US DOLLAR TWELVE THOUSAND THREE HUNDRED AND FORTY-FIVE AND 50/100 ONLY',
  );
  expect(amountInWords('1000000', 'Japanese Yen', 0)).toBe('SAY JAPANESE YEN ONE MILLION ONLY');
  expect(amountInWords('0.05', 'Euro', 2)).toBe('SAY EURO ZERO AND 05/100 ONLY');
  expect(amountInWords('110', 'Euro', 2)).toBe('SAY EURO ONE HUNDRED AND TEN ONLY');
});

describe('一笔付款分给几张订单', () => {
  it('按顺序分,最多分到没收的,剩下的还给出来', () => {
    expect(splitPayment('250.5', ['100', '200', '30'])).toEqual({ shares: ['100', '150.5', '0'], left: '0' });
    expect(splitPayment('400', ['100', '200'])).toEqual({ shares: ['100', '200'], left: '100' });
    expect(subtractDecimal('0.05', '0.1')).toBe('-0.05');
    expect(subtractDecimal('3', '3')).toBe('0');
  });
});

it('换币种时按两个汇率换算单价,四舍五入', () => {
  expect(convertPrice('3.2', { from: '7.1', to: '7.8' }, 4)).toBe('2.9128'); // 2.91282…
  expect(convertPrice('22.72', { from: '1', to: '7.1' }, 4)).toBe('3.2');
  expect(convertPrice('1', { from: '7.1', to: '0.046' }, 0)).toBe('154'); // 154.3
  expect(convertPrice('3.2', { from: '7.1', to: '7.1' }, 6)).toBe('3.2');
});
