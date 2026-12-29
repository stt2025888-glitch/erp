import { describe, expect, it } from 'vitest';
import { addDecimal, bomSchema, requiredQuantity } from '../src/index.js';

const need = (make: string, outputQty: string, quantity: string, scrapPercent = '0', decimals = 0) =>
  requiredQuantity({ make, outputQty, quantity, scrapPercent, decimals });

describe('需求量', () => {
  it('文档里的例子', () => {
    expect(need('1000', '1', '0.35', '3', 3)).toBe('360.5');
    expect(need('240', '24', '1')).toBe('10');
    expect(need('241', '24', '1')).toBe('11');
  });
  it('除不尽时向上取整,刚好整除时不多算', () => {
    expect(need('1', '3', '1', '0', 3)).toBe('0.334');
    expect(need('3', '3', '1', '0', 3)).toBe('1');
    expect(need('10', '1', '1', '10')).toBe('11');
    // 浮点数会算成 110.00000000000001,向上取整变成 111
    expect(need('100', '1', '1', '10')).toBe('110');
  });
  it('很大的数量没有误差', () => {
    expect(need('99999999999999', '1', '999999999999.999999', '100', 4)).toBe('199999999999997999800000000.0001');
    expect(need('12345678901234.5678', '1', '1', '0', 4)).toBe('12345678901234.5678');
  });
  it('相加', () => {
    expect(addDecimal('0.1', '0.2')).toBe('0.3');
    expect(addDecimal('99.999', '0.001')).toBe('100');
  });
});

describe('BOM 校验', () => {
  const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
  const issues = (input: object) =>
    bomSchema
      .safeParse({ productId: id(1), outputQty: '1', ...input })
      .error?.issues.map((i) => `${i.path.join('.')} ${i.message}`) ?? [];

  it('不能用到自己、用量不能是 0、工序要存在', () => {
    expect(issues({ lines: [{ id: id(10), productId: id(1), quantity: '1' }] })).toEqual(['lines.0.productId bomCycle']);
    expect(issues({ lines: [{ id: id(10), productId: id(2), quantity: '0' }] })).toEqual(['lines.0.quantity positive']);
    expect(issues({ outputQty: '0' })).toEqual(['outputQty positive']);
    expect(issues({ lines: [{ id: id(10), productId: id(2), quantity: '1', operationId: id(20) }] })).toEqual([
      'lines.0.operationId reference',
    ]);
  });
  it('同一道工序不能重复录同一种料,不同工序可以', () => {
    const operations = [{ id: id(20), name: '装配', type: 'INHOUSE' }];
    const a = { id: id(10), productId: id(2), quantity: '1' };
    const b = { ...a, id: id(11) };
    expect(issues({ operations, lines: [a, b] })).toEqual(['lines.1.productId bomLineDuplicate']);
    expect(issues({ operations, lines: [a, { ...b, operationId: id(20) }] })).toEqual([]);
  });
  it('自己做的工序不保留加工厂', () => {
    const parsed = bomSchema.parse({
      productId: id(1),
      outputQty: '1',
      operations: [{ id: id(20), name: '装配', type: 'INHOUSE', supplierId: id(30) }],
    });
    expect(parsed.operations[0]!.supplierId).toBeNull();
  });
});
