import { describe, expect, it } from 'vitest';
import { parseTable, readTable, toTable, type Importable, type ImportContext } from '../src/master/table';

const option = (code: string, nameZh: string, more = {}) => ({ id: `00000000-0000-4000-8000-0000000000${code.length}${nameZh.length}`, code, nameZh, nameEn: code, active: true, ...more });
const context = (more: Partial<ImportContext> = {}): ImportContext => ({
  locale: 'zh',
  allowed: () => true,
  defaults: {},
  makeId: () => '11111111-1111-4111-8111-111111111111',
  lookups: {
    units: [option('PCS', '个'), option('KG', '千克'), option('OLD', '旧单位', { active: false })],
    currencies: [option('USD', '美元')],
    users: [option('', '', { id: '22222222-2222-4222-8222-222222222222', name: '李雷' }), option('', '', { id: '3', name: '重名' }), option('', '', { id: '4', name: '重名' })],
    ports: [], paymentTerms: [], warehouses: [], departments: [], defectTypes: [], roles: [],
  } as never,
  ...more,
});
const read = (resource: Importable, rows: string[][], more = {}) => readTable(resource, toTable(rows), context(more));

describe('从 Excel 粘贴', () => {
  it('格子里的换行和引号不会拆成两格,空行忽略', () => {
    const rows = [['名称', '备注'], ['杯子 5" 款', '第一行\n第二行\t完']];
    expect(parseTable(toTable(rows))).toEqual(rows);
    expect(parseTable('a\tb\r\n\t\r\n1\t\r\n')).toEqual([['a', 'b'], ['1', '']]);
  });

  it('产品:中英文标题都认,名称换成编号,数字不经过浮点数', () => {
    const table = read('products', [
      ['中文名称 *', 'Type', '单位', '每箱数量', '管批次', '备注', '供应商'],
      ['水壶', '成品', '个', '1,234.5000', '是', '', '某某'],
      ['瓶盖', '不知道', '旧单位', '很多', '也许', '', ''],
    ]);
    expect(table.missing).toEqual([]);
    expect(table.columns.at(-1)).toBeNull();
    expect(table.rows[0]).toMatchObject({ errors: {}, others: [], values: { nameZh: '水壶', type: 'FINISHED', unitCode: 'PCS', qtyPerCarton: '1234.5000', trackBatch: true } });
    expect(table.rows[1]!.errors).toEqual({ 1: 'importUnknown', 2: 'importUnknown', 3: 'number', 4: 'importYesNo' });
  });

  it('客户:国家写中文、英文或代码都可以;联系人和地址各带一个;重名的同事要写清楚', () => {
    const header = ['名称', '国家或地区', '币种', '负责业务员', '联系人姓名', '联系人邮箱', '收货地址'];
    const table = read('customers', [
      header,
      ['Nordwind', '德国', 'usd', '李雷', 'Anna', 'anna@example.com', 'Hafenstrasse 12'],
      ['Acme', 'United States', '美元', '重名', '', 'bob@example.com', ''],
      ['Nordwind', '德国', 'usd', '李雷', 'Anna', 'anna@example.com', 'Hafenstrasse 12'],
    ]);
    expect(table.columns.map((c) => c?.label('zh'))).toEqual(header);
    expect(table.rows[0]).toMatchObject({
      errors: {}, others: [],
      values: { country: 'DE', currencyCode: 'USD', contacts: [{ name: 'Anna', email: 'anna@example.com' }], addresses: [{ label: '收货地址', address: 'Hafenstrasse 12' }] },
    });
    expect(table.rows[1]!.errors).toEqual({ 3: 'importAmbiguous', 4: 'required' });
    expect(table.rows[2]!.others).toEqual([{ label: null, code: 'importRepeated' }]);
  });

  it('缺少必填的列会说出来;没有权限的列不能用', () => {
    const table = read('customers', [['名称', '信用额度', '名称'], ['A', '100', 'B']], { allowed: () => false, defaults: { ownerId: '22222222-2222-4222-8222-222222222222' } });
    expect(table.missing.map((c) => c.label('zh'))).toEqual(['国家或地区', '币种']);
    expect(table.columns[1]).toBeNull();
    expect(table.repeated).toEqual(['名称']);
  });
});
