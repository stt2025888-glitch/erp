import { describe, expect, it } from 'vitest';
import { can, compareDecimal, decimal, differencePercent, isZero, normalizeDecimal, RESOURCES } from '@erp/shared';

describe('十进制数字', () => {
  it('去掉多余的 0', () => {
    expect(normalizeDecimal('007.1000')).toBe('7.1');
    expect(normalizeDecimal('0.00')).toBe('0');
    expect(normalizeDecimal('100')).toBe('100');
  });

  it('比较时不丢精度', () => {
    expect(compareDecimal('0.30000000000000000001', '0.3')).toBe(1);
    expect(compareDecimal('9', '10')).toBe(-1);
    expect(compareDecimal('1.50', '1.5')).toBe(0);
    expect(isZero('0.000')).toBe(true);
    expect(isZero('0.001')).toBe(false);
  });

  it('超出位数、负数和非数字都不通过', () => {
    const money = decimal(18, 2);
    expect(money.parse('9999999999999999.99')).toBe('9999999999999999.99');
    for (const bad of ['10000000000000000', '1.234', '-1', '1e5', 'abc', '', ' ']) {
      expect(money.safeParse(bad).success, bad).toBe(false);
    }
  });
});

describe('权限', () => {
  it('* 代表全部,其他逐项判断', () => {
    expect(can(['*'], 'audit.view')).toBe(true);
    expect(can(['customer.view'], 'customer.view')).toBe(true);
    expect(can(['customer.view'], 'customer.viewAll')).toBe(false);
  });
});

describe('产品规则', () => {
  const base = { type: 'FINISHED', nameZh: '水杯', unitCode: 'pcs' };
  const product = RESOURCES.products.schema;

  it('毛重不能小于净重', () => {
    expect(product.safeParse({ ...base, cartonGrossWeight: '10', cartonNetWeight: '9.5' }).success).toBe(true);
    expect(product.safeParse({ ...base, cartonGrossWeight: '9', cartonNetWeight: '10' }).success).toBe(false);
  });

  it('编码统一大写,留空表示自动编号', () => {
    expect(product.parse({ ...base, code: ' ab-1 ' }).code).toBe('AB-1');
    expect(product.parse({ ...base, code: '' }).code).toBeNull();
    expect(product.parse(base).unitCode).toBe('PCS');
  });
});

it('相差百分之几:录错小数点时要看得出来', () => {
  expect(differencePercent('7.1', '7.1')).toBe(0);
  expect(differencePercent('71', '7.1')).toBe(900);
  expect(differencePercent('0.71', '7.1')).toBe(90);
  expect(differencePercent('7.82', '7.1')).toBe(10);
});
