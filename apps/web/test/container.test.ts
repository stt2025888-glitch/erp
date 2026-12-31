import { expect, it } from 'vitest';
import { container } from '../src/sales/SalesView';

it('估算柜型:取装得下的最小的柜,太重按重量算,装不下就算几个', () => {
  expect(container('5', '1200')).toMatchObject({ type: '20GP', percent: 18, small: true });
  expect(container('25', '6000')).toMatchObject({ type: '20GP', count: 1, percent: 89, small: false });
  expect(container('60', '9000')).toMatchObject({ type: '40HQ', percent: 88 });
  expect(container('10', '20000')).toMatchObject({ type: '20GP', percent: 95, small: false });
  expect(container('150', '9000')).toMatchObject({ type: '40HQ', count: 3 });
  expect(container('20', '60000')).toMatchObject({ count: 3 });
});
