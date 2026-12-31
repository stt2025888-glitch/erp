import { expect, it } from 'vitest';
import { compareBoms } from '../src/bom/compare';

const line = (productId: string, quantity: string, operationId: string | null = null) => ({ id: Math.random().toString(), productId, quantity, scrapPercent: '0', operationId, remark: '' });
const operation = (id: string, name: string, type = 'INHOUSE') => ({ id, name, type, supplierId: null, remark: '' });

it('按料和工序名称对应两个版本,行的 id 不同也没关系', () => {
  const before = { outputQty: '1', lines: [line('steel', '0.35', 'a'), line('box', '1'), line('glue', '1'), line('glue', '2')], operations: [operation('a', '冲压'), operation('b', '喷涂')] };
  const after = { outputQty: '1', lines: [line('steel', '0.4', 'x'), line('glue', '1'), line('glue', '2'), line('label', '1')], operations: [operation('x', '冲压'), operation('y', '喷涂', 'OUTSOURCED')] };
  const result = compareBoms(before, after);
  expect(result.lines.map((d) => [d.key, d.kind])).toEqual([
    ['steel#1', 'changed'], ['glue#1', 'same'], ['glue#2', 'same'], ['label#1', 'added'], ['box#1', 'removed'],
  ]);
  expect(result.operations.map((d) => d.kind)).toEqual(['same', 'changed']);
  expect(result).toMatchObject({ outputChanged: false, sameOrder: true });
  expect(compareBoms(before, { ...after, outputQty: '10', operations: [...after.operations].reverse() })).toMatchObject({ outputChanged: true, sameOrder: false });
});
