import { describe, expect, it } from 'vitest';
import { readInvoices, readRate } from '../src/customs/invoiceImport';

const HEAD = ['序号', '发票代码', '发票号码', '数电发票号码', '销方识别号', '销方名称', '购方识别号', '购买方名称', '开票日期', '货物或应税劳务名称', '规格型号', '单位', '数量', '单价', '金额', '税率', '税额', '价税合计', '发票票种', '发票状态', '是否正数发票', '备注'];
const row = (v: Partial<Record<(typeof HEAD)[number], string>>) => HEAD.map((h) => v[h] ?? '');
const A = { 数电发票号码: '26332000000000000001', 销方识别号: '91330000TEST00001X', 销方名称: '示例塑料厂', 购买方名称: '示例进出口公司', 开票日期: '2026-12-05 10:22:33', 发票票种: '数电票(增值税专用发票)', 发票状态: '正常', 是否正数发票: '是' };

describe('税务平台的发票清单', () => {
  it('按标题认列,同一个号码的几行合成一张;折扣行并到上一行;合计行跳过', () => {
    const read = readInvoices([
      ['全量发票查询'],
      HEAD,
      row({ ...A, 货物或应税劳务名称: '*塑料制品*水杯', 规格型号: '500ml', 单位: '个', 数量: '1000.0000', 金额: '8,849.56', 税率: '13%', 税额: '1,150.44' }),
      row({ ...A, 货物或应税劳务名称: '*塑料制品*水杯', 金额: '-849.56', 税率: '13%', 税额: '-110.44' }),
      row({ ...A, 货物或应税劳务名称: '*塑料制品*杯盖', 数量: '200', 金额: '100', 税率: '0.13', 税额: '13' }),
      row({ 发票代码: '3300194130', 发票号码: '01234567', 销方名称: '示例纸箱厂', 开票日期: '2026/12/06', 货物或应税劳务名称: '纸箱', 数量: '50', 金额: '100', 税率: '13', 税额: '13', 发票票种: '增值税普通发票', 发票状态: '正常' }),
      row({ 序号: '合计', 金额: '8200' }),
    ])!;
    expect(read.skipped).toEqual([]);
    expect(read.invoices).toEqual([
      {
        invoiceNo: '26332000000000000001', kind: 'SPECIAL', date: '2026-12-05', sellerName: '示例塑料厂', sellerTaxNo: '91330000TEST00001X', remark: '',
        lines: [
          { nameZh: '*塑料制品*水杯', spec: '500ml', unit: '个', quantity: '1000', amount: '8000', taxRate: '13', tax: '1040' },
          { nameZh: '*塑料制品*杯盖', spec: '', unit: '', quantity: '200', amount: '100', taxRate: '13', tax: '13' },
        ],
      },
      { invoiceNo: '330019413001234567', kind: 'NORMAL', date: '2026-12-06', sellerName: '示例纸箱厂', sellerTaxNo: '', remark: '', lines: [{ nameZh: '纸箱', spec: '', unit: '', quantity: '50', amount: '100', taxRate: '13', tax: '13' }] },
    ]);
  });

  it('红字、作废和看不懂的不导入,说明原因', () => {
    const line = { ...A, 货物或应税劳务名称: '水杯', 数量: '1', 金额: '100', 税率: '13%', 税额: '13' };
    const read = readInvoices([
      HEAD,
      row({ ...line, 数电发票号码: '26332000000000000002', 数量: '-1', 金额: '-100', 税额: '-13', 是否正数发票: '否' }),
      row({ ...line, 数电发票号码: '26332000000000000003', 发票状态: '已红冲-全额' }),
      row({ ...line, 数电发票号码: '26332000000000000004', 开票日期: '十二月' }),
      row({ ...line, 数电发票号码: '26332000000000000005', 税率: '免税', 税额: '0' }),
    ])!;
    expect(read.skipped.map((s) => [s.invoiceNo.slice(-1), s.reason])).toEqual([['2', 'red'], ['3', 'void'], ['4', 'unreadable']]);
    expect(read.invoices[0]!.lines[0]).toMatchObject({ taxRate: '0', tax: '0' });
  });

  it('只有每张一行的汇总表认不出来,列的先后没关系', () => {
    expect(readInvoices([HEAD.filter((h) => h !== '货物或应税劳务名称'), ['x']])).toBeNull();
    const read = readInvoices([['品名', '金额(元)', '数量', '税率', '税额', '销售方名称', '开票日期', '发票号码'], ['水杯', '100', '2', '13%', '13', '示例塑料厂', '46361', '26332000000000000006']])!;
    expect(read.invoices[0]).toMatchObject({ date: '2026-12-05', kind: 'SPECIAL', lines: [{ quantity: '2' }] });
  });

  it('税率的几种写法', () => {
    expect(['13%', '0.13', '13', '3.00%', '0.005', '免税', '', '***', '1%', 'abc'].map(readRate)).toEqual(['13', '13', '13', '3', '0.5', '0', '0', '0', '1', undefined]);
  });
});
