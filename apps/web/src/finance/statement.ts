import { parseTable } from '../master/table';
import { readXlsx } from '../xlsxRead';

// 各家银行导出来的流水格式都不一样:找出标题行,认出哪一列是什么,换成统一的样子。只做转换,不发请求,方便测试。

export const STATEMENT_FIELDS = ['date', 'income', 'spend', 'amount', 'direction', 'balance', 'party', 'reference', 'remark'] as const;
export type StatementField = (typeof STATEMENT_FIELDS)[number];
export type Mapping = Partial<Record<StatementField, number>>;
export interface StatementLine {
  date: string;
  /** 正数进账,负数出账 */
  amount: string;
  balance: string | null;
  party: string;
  reference: string;
  remark: string;
}
export interface BadRow {
  /** 表格里的第几行,从 1 开始 */
  row: number;
  code: 'date' | 'amount';
  text: string;
}

// 越靠前越准。整个标题一样的优先,没有再找包含的
const NAMES: Record<StatementField, string[]> = {
  date: ['交易日期', '记账日期', '入账日期', '交易日', '记账日', '交易时间', '日期', 'transaction date', 'booking date', 'posting date', 'value date', 'date'],
  income: ['贷方发生额', '贷方金额', '收入金额', '存入金额', '贷方', '收入', '存入', '转入', 'credit amount', 'credits', 'credit', 'deposits', 'deposit', 'paid in', 'money in'],
  spend: ['借方发生额', '借方金额', '支出金额', '支取金额', '借方', '支出', '支取', '转出', 'debit amount', 'debits', 'debit', 'withdrawals', 'withdrawal', 'paid out', 'money out'],
  amount: ['交易金额', '发生额', '金额', 'transaction amount', 'amount'],
  direction: ['借贷标志', '借贷方向', '借/贷', '借贷', '收支类型', '收/支', '收支', '收付标志', 'dr/cr', 'debit/credit', 'cr/dr', 'direction'],
  balance: ['账户余额', '本次余额', '当前余额', '联机余额', '余额', 'running balance', 'closing balance', 'balance'],
  party: ['对方户名', '对方账户名称', '对方名称', '对方单位名称', '对方单位', '收/付方名称', '收付方名称', '交易对手', '对手方', '对方', 'counterparty', 'beneficiary', 'payee', 'name'],
  reference: ['交易流水号', '流水号', '业务编号', '参考号', '凭证号码', '凭证号', 'transaction id', 'transaction reference', 'reference no', 'reference', 'cheque no', 'ref'],
  remark: ['摘要', '附言', '用途', '交易说明', '说明', '备注', 'description', 'transaction description', 'details', 'narrative', 'particulars', 'memo', 'remarks'],
};
const clean = (v: string) => v.normalize('NFKC').replace(/\s+/g, ' ').trim().toLowerCase();

export function detectColumns(header: string[]): Mapping {
  const cells = header.map(clean);
  const taken = new Set<number>();
  const mapping: Mapping = {};
  const claim = (field: StatementField, match: (cell: string, name: string) => boolean) => {
    if (mapping[field] !== undefined) return;
    for (const name of NAMES[field]) {
      const at = cells.findIndex((c, i) => c !== '' && !taken.has(i) && match(c, name));
      if (at < 0) continue;
      mapping[field] = at;
      taken.add(at);
      return;
    }
  };
  // 带单位的标题,例如“收入(元)”,去掉括号里的再比
  for (const field of STATEMENT_FIELDS) claim(field, (c, name) => c === name || c.replace(/\(.*?\)/g, '').trim() === name);
  for (const field of STATEMENT_FIELDS) claim(field, (c, name) => name.length >= 2 && c.includes(name));
  // 收入和支出分开的,不再用合计的“金额”列
  if (mapping.income !== undefined && mapping.spend !== undefined) {
    delete mapping.amount;
    delete mapping.direction;
  }
  return mapping;
}
export const isComplete = (m: Mapping) => m.date !== undefined && (m.amount !== undefined || m.income !== undefined || m.spend !== undefined);

/** 前面几行常常是账号、户名等说明,标题行是认得出日期和金额的第一行 */
export function findHeader(rows: string[][]) {
  const at = rows.slice(0, 40).findIndex((r) => isComplete(detectColumns(r)) && Object.keys(detectColumns(r)).length >= 2);
  return at < 0 ? null : at;
}

const MONTHS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];
const valid = (y: number, m: number, d: number) => {
  // 泰国的佛历比公历多 543 年
  const year = y > 2400 ? y - 543 : y < 100 ? 2000 + y : y;
  const date = new Date(Date.UTC(year, m - 1, d));
  return date.getUTCMonth() === m - 1 && date.getUTCDate() === d && year > 1990 && year < 2100 ? date.toISOString().slice(0, 10) : null;
};
export type DayOrder = 'DMY' | 'MDY';
export function readDate(text: string, order: DayOrder): string | null {
  const v = clean(text);
  const serial = /^(\d{5})(\.\d+)?$/.exec(v);
  if (serial) return Number(serial[1]) > 30_000 && Number(serial[1]) < 70_000 ? new Date(Date.UTC(1899, 11, 30) + Number(serial[1]) * 86_400_000).toISOString().slice(0, 10) : null;
  const ymd = /^(\d{4})[-/.年]?(\d{1,2})[-/.月]?(\d{1,2})日?(?!\d{1,2}$)/.exec(v.replace(/^(\d{8})\d{6}$/, '$1'));
  if (ymd) return valid(Number(ymd[1]), Number(ymd[2]), Number(ymd[3]));
  const named = /^(\d{1,2})[- /]?([a-z]{3})[a-z]*[- /,]*(\d{2,4})/.exec(v);
  if (named) return valid(Number(named[3]), MONTHS.indexOf(named[2]!) + 1, Number(named[1]));
  const short = /^(\d{1,2})[-/.](\d{1,2})[-/.](\d{4}|\d{2})(?!\d)/.exec(v);
  if (!short) return null;
  const [a, b] = [Number(short[1]), Number(short[2])];
  return order === 'MDY' ? valid(Number(short[3]), a, b) : valid(Number(short[3]), b, a);
}
/** 像 03/04/2027 这样的日期,整列里有一个大过 12 的就知道是日在前还是月在前。都看不出来时返回 null */
export function dayOrder(values: string[]): DayOrder | null {
  for (const v of values) {
    const m = /^\s*(\d{1,2})[-/.](\d{1,2})[-/.](\d{4}|\d{2})(?!\d)/.exec(v);
    if (m && Number(m[1]) > 12) return 'DMY';
    if (m && Number(m[2]) > 12) return 'MDY';
  }
  return null;
}
export const needsOrder = (values: string[]) => values.some((v) => /^\s*\d{1,2}[-/.]\d{1,2}[-/.](\d{4}|\d{2})(?!\d)/.test(v));

/** 1,234.50、(1,234.50)、-1234.5、¥1,234.50、1,234.50 CR 都认得。空的返回 null,看不懂返回 undefined */
export function readAmount(text: string): string | null | undefined {
  const v = text.normalize('NFKC').replace(/[\s,¥$€£฿'−]/g, (c) => (c === '−' ? '-' : '')).replace(/^(CNY|USD|EUR|GBP|THB|HKD|RMB)|(CNY|USD|EUR|GBP|THB|HKD|RMB)$/i, '');
  if (v === '' || v === '-' || v === '--') return null;
  const m = /^([(+-]*)(\d+(?:\.\d+)?)\)?(-?)(cr|dr)?$/i.exec(v);
  if (!m) return undefined;
  const negative = m[1]!.includes('-') || m[1]!.includes('(') || m[3] === '-' || m[4]?.toLowerCase() === 'dr';
  const [whole = '0', fraction = ''] = m[2]!.split('.');
  const kept = fraction.replace(/0+$/, '');
  const digits = `${whole.replace(/^0+(?=\d)/, '')}${kept ? `.${kept}` : ''}`;
  return digits === '0' ? '0' : `${negative ? '-' : ''}${digits}`;
}
const abs = (v: string) => v.replace('-', '');

export function readStatement(rows: string[][], header: number, mapping: Mapping, order: DayOrder): { lines: StatementLine[]; bad: BadRow[] } {
  const lines: StatementLine[] = [];
  const bad: BadRow[] = [];
  rows.slice(header + 1).forEach((cells, i) => {
    const row = header + i + 2;
    const at = (field: StatementField) => (mapping[field] === undefined ? '' : (cells[mapping[field]!] ?? '').trim());
    const amounts = [at('income'), at('spend'), at('amount')];
    // 合计行、页脚和空行没有日期也没有金额,或者只有一边:没有金额的跳过
    const [income, spend, amount] = amounts.map(readAmount);
    const some = [income, spend, amount].some((v) => v && v !== '0');
    if (!at('date') && !some) return;
    const date = readDate(at('date'), order);
    const text = cells.filter(Boolean).join(' ').slice(0, 80);
    if (!date) {
      // 页脚的合计:有金额,没有日期
      if (at('date') === '' || /合计|总计|total|余额|期初|期末/i.test(text)) return;
      bad.push({ row, code: 'date', text });
      return;
    }
    if ([income, spend, amount].includes(undefined)) return void bad.push({ row, code: 'amount', text });
    let value: string | null = null;
    const has = (v: string | null | undefined): v is string => Boolean(v && v !== '0');
    if (has(income) && has(spend)) return void bad.push({ row, code: 'amount', text });
    if (has(income)) value = income;
    else if (has(spend)) value = `-${abs(spend)}`;
    else if (has(amount)) {
      const way = clean(at('direction'));
      if (!way) value = amount;
      else if (/^(借|支|付|出|d)|out/.test(way)) value = `-${abs(amount)}`;
      else if (/^(贷|收|存|入|进|c)|in/.test(way)) value = abs(amount);
      else value = amount;
    }
    if (!value) return; // 金额是 0 的说明行
    lines.push({ date, amount: value, balance: readAmount(at('balance')) ?? null, party: at('party').slice(0, 300), reference: at('reference').slice(0, 200), remark: at('remark').slice(0, 500) });
  });
  // 有的银行新的在上面:统一成旧的在前,最后一行才是最新的余额
  return { lines: newestFirst(lines) ? lines.reverse() : lines, bad };
}

/** 余额 = 上一行余额 + 这一行金额,用整数算 */
function newestFirst(lines: StatementLine[]) {
  if (lines.length < 2) return false;
  const [first, last] = [lines[0]!, lines.at(-1)!];
  if (first.date !== last.date) return first.date > last.date;
  const units = (v: string) => {
    const [whole = '0', fraction = ''] = abs(v).split('.');
    const n = BigInt(whole + fraction.slice(0, 4).padEnd(4, '0'));
    return v.startsWith('-') ? -n : n;
  };
  const [a, b] = [lines[0]!, lines[1]!];
  return a.balance !== null && b.balance !== null && units(b.balance) + units(a.amount) === units(a.balance);
}

// ───────────── 读文件 ─────────────

const SEPARATORS = [',', '\t', ';'];
export function readText(text: string): string[][] {
  if (/<table[\s>]/i.test(text)) {
    // 有的银行导出的 .xls 其实是网页表格
    const page = new DOMParser().parseFromString(text, 'text/html');
    return [...page.querySelectorAll('tr')].map((tr) => [...tr.querySelectorAll('th,td')].map((c) => (c.textContent ?? '').trim()));
  }
  const body = text.replace(/^\ufeff/, '');
  const head = body.split('\n').slice(0, 40).join('\n');
  const separator = SEPARATORS.reduce((best, s) => (head.split(s).length > head.split(best).length ? s : best));
  return parseTable(body, separator);
}

/** 国内银行的 CSV 常常是 GBK 编码 */
export function decode(bytes: Uint8Array): string {
  if (bytes[0] === 0xff && bytes[1] === 0xfe) return new TextDecoder('utf-16le').decode(bytes);
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  } catch {
    return new TextDecoder('gb18030').decode(bytes);
  }
}

/** 看不懂的格式(例如旧的 .xls)返回 null */
export async function readFile(file: File): Promise<string[][] | null> {
  const bytes = new Uint8Array(await file.arrayBuffer());
  if (bytes[0] === 0x50 && bytes[1] === 0x4b) return readXlsx(bytes).catch(() => null);
  if (bytes[0] === 0xd0 && bytes[1] === 0xcf) return null;
  return readText(decode(bytes));
}
