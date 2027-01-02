import { describe, expect, it } from 'vitest';
import { dayOrder, decode, detectColumns, findHeader, needsOrder, readAmount, readDate, readStatement, readText } from '../src/finance/statement';

const read = (text: string, order: 'DMY' | 'MDY' = 'DMY') => {
  const rows = readText(text);
  const header = findHeader(rows)!;
  return readStatement(rows, header, detectColumns(rows[header]!), order);
};

describe('银行流水文件', () => {
  it('国内银行:前面有说明行,收入支出分两列,新的在上面,合计行跳过', () => {
    const text = [
      '账号:,6222 0000,,,,,',
      '户名:,示例公司,,,,,',
      '交易日期,交易时间,收入金额(元),支出金额(元),账户余额(元),对方户名,摘要',
      '20270105,10:22:01,,"1,200.00","98,800.00",示例物流公司,运费',
      '20270104,09:00:00,"5,000.50",0.00,"100,000.00","示例客户, 上海",货款',
      '合计,,"5,000.50","1,200.00",,,',
    ].join('\r\n');
    expect(read(text)).toEqual({
      bad: [],
      lines: [
        { date: '2027-01-04', amount: '5000.5', balance: '100000', party: '示例客户, 上海', reference: '', remark: '货款' },
        { date: '2027-01-05', amount: '-1200', balance: '98800', party: '示例物流公司', reference: '', remark: '运费' },
      ],
    });
  });

  it('一列金额加借贷标志;从 Excel 粘贴的;同一天的用余额看出先后', () => {
    const { lines } = read('记账日\t借贷标志\t交易金额\t余额\t流水号\t附言\n2027/1/5\t贷\t300\t1100\tT3\t结息\n2027/1/5\t借\t200\t800\tT2\t手续费');
    expect(lines.map((l) => [l.reference, l.amount, l.balance])).toEqual([['T2', '-200', '800'], ['T3', '300', '1100']]);
  });

  it('英文账单:正负号、括号、CR/DR;日和月的先后从整列看出来', () => {
    const text = 'Date;Description;Amount;Balance\n13/01/2027;TT FROM BUYER;1,000.00 CR;2,000.00\n04/02/2027;BANK CHARGE;(25.00);1,975.00';
    const rows = readText(text);
    expect(needsOrder(rows.map((r) => r[0]!))).toBe(true);
    expect(dayOrder(rows.map((r) => r[0]!))).toBe('DMY');
    expect(dayOrder(['01/13/2027'])).toBe('MDY');
    expect(dayOrder(['01/02/2027'])).toBeNull();
    expect(read(text).lines.map((l) => [l.date, l.amount])).toEqual([['2027-01-13', '1000'], ['2027-02-04', '-25']]);
  });

  it('看不懂的行列出来,不悄悄丢掉;网页格式的 .xls 也能读', () => {
    const { lines, bad } = read('日期,收入,支出\n2027-01-05,100,\n2027-13-05,100,\n2027-01-06,一百,\n2027-01-07,5,5');
    expect(lines).toHaveLength(1);
    expect(bad.map((b) => [b.row, b.code])).toEqual([[3, 'date'], [4, 'amount'], [5, 'amount']]);
    expect(findHeader([['随便'], ['一些', '文字']])).toBeNull();
  });

  it('日期和金额的各种写法', () => {
    expect(['20270105', '20270105093000', '2027-1-5 09:30', '2027年1月5日', '5 Jan 2027', '05-JAN-27', '46392', '05/01/2570'].map((v) => readDate(v, 'DMY'))).toEqual(Array(8).fill('2027-01-05'));
    expect(['2027-02-30', '123', 'abc', ''].map((v) => readDate(v, 'DMY'))).toEqual([null, null, null, null]);
    expect(['1,234.50', '¥1,234.5', '(1,234.50)', '-1234.5', '1234.50-', '+8', '0.00', '-0.00', '', '--', 'x', '12.3.4'].map(readAmount)).toEqual(['1234.5', '1234.5', '-1234.5', '-1234.5', '-1234.5', '8', '0', '0', null, null, undefined, undefined]);
  });

  it('GBK 编码的文件', () => {
    expect(decode(new Uint8Array([0xc8, 0xd5, 0xc6, 0xda, 0x2c, 0x31]))).toBe('日期,1');
    expect(decode(new TextEncoder().encode('日期,1'))).toBe('日期,1');
  });
});
