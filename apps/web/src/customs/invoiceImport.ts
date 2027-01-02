import { fromInteger, taxOf, toInteger, type TaxInvoiceKind } from '@erp/shared';
import { decode, readAmount, readDate, readText } from '../finance/statement';
import { readSheets } from '../xlsxRead';

// 税务平台导出的发票清单换成统一的样子:按标题认列,同一个号码的几行合成一张发票。只做转换,不发请求,方便测试。

const FIELDS = ['digitalNo', 'code', 'number', 'sellerTaxNo', 'sellerName', 'date', 'name', 'spec', 'unit', 'quantity', 'amount', 'taxRate', 'tax', 'kind', 'status', 'positive', 'remark'] as const;
type Field = (typeof FIELDS)[number];
type Mapping = Partial<Record<Field, number>>;
/** 各地、各年份导出的标题不太一样。越靠前越准;只认整个标题一样的,免得“购买方名称”当成“销方名称” */
const NAMES: Record<Field, string[]> = {
  digitalNo: ['数电发票号码', '全电发票号码', '数电票号码', '数电号码'],
  code: ['发票代码'],
  number: ['发票号码', '号码', '发票号'],
  sellerTaxNo: ['销方识别号', '销售方识别号', '销方税号', '销售方税号', '销方纳税人识别号', '销售方纳税人识别号'],
  sellerName: ['销方名称', '销售方名称', '销方', '销售方', '供应商', '供应商名称'],
  date: ['开票日期', '开票时间', '日期'],
  name: ['货物或应税劳务名称', '货物或应税劳务、服务名称', '货物或应税劳务服务名称', '货物名称', '商品名称', '项目名称', '品名', '名称'],
  spec: ['规格型号', '规格'],
  unit: ['单位'],
  quantity: ['数量'],
  amount: ['金额', '不含税金额', '金额(不含税)'],
  taxRate: ['税率', '税率/征收率', '税率(%)', '征收率'],
  tax: ['税额'],
  kind: ['发票票种', '票种', '发票类型', '发票种类'],
  status: ['发票状态', '状态'],
  positive: ['是否正数发票'],
  remark: ['备注'],
};
const clean = (v: string) => v.normalize('NFKC').replace(/[\s:]+/g, '').replace(/\((元|人民币|人民币元)\)$/, '');
const keyOf = new Map(FIELDS.flatMap((f) => NAMES[f].map((n, at) => [clean(n), { f, at }] as const)));

export function invoiceColumns(header: string[]): Mapping {
  const mapping: Mapping = {};
  const rank: Partial<Record<Field, number>> = {};
  header.forEach((cell, i) => {
    const hit = keyOf.get(clean(cell));
    if (!hit || (rank[hit.f] ?? 99) <= hit.at) return;
    mapping[hit.f] = i;
    rank[hit.f] = hit.at;
  });
  return mapping;
}
/** 要有品名和数量那张明细表;只有每张发票一行的汇总表不够用 */
const usable = (m: Mapping) => (m.digitalNo ?? m.number) !== undefined && m.name !== undefined && m.amount !== undefined && m.date !== undefined && m.sellerName !== undefined;
export const findInvoiceHeader = (rows: string[][]) => rows.slice(0, 30).findIndex((r) => usable(invoiceColumns(r)));

export interface ImportedLine {
  nameZh: string;
  spec: string;
  unit: string;
  quantity: string | null;
  amount: string;
  taxRate: string;
  tax: string;
}
export interface ImportedInvoice {
  invoiceNo: string;
  kind: TaxInvoiceKind;
  date: string;
  sellerName: string;
  sellerTaxNo: string;
  remark: string;
  lines: ImportedLine[];
}
/** 不导入的发票和原因:红字票、作废或已红冲的票、看不懂的行 */
export interface SkippedInvoice {
  invoiceNo: string;
  sellerName: string;
  reason: 'red' | 'void' | 'unreadable';
}

/** 13%、0.13、13 都是 13;免税、不征税是 0 */
export function readRate(text: string): string | undefined {
  const v = text.normalize('NFKC').replace(/\s/g, '');
  if (/^(免税|不征税|零税率|\*+|)$/.test(v)) return '0';
  const m = /^(\d{1,3}(?:\.\d{1,4})?)(%?)$/.exec(v);
  if (!m) return undefined;
  const n = toInteger(m[1]!, 4);
  const percent = m[2] === '' && n > 0n && n < 10_000n ? n * 100n : n;
  return percent % 100n === 0n && percent <= 1_000_000n ? fromInteger(percent, 4) : undefined;
}
const plus = (a: string, b: string) => fromInteger(toInteger(a, 2) + toInteger(b, 2), 2);

export function readInvoices(rows: string[][]): { invoices: ImportedInvoice[]; skipped: SkippedInvoice[] } | null {
  const header = findInvoiceHeader(rows);
  if (header < 0) return null;
  const mapping = invoiceColumns(rows[header]!);
  const groups = new Map<string, string[][]>();
  for (const cells of rows.slice(header + 1)) {
    const at = (f: Field) => (mapping[f] === undefined ? '' : (cells[mapping[f]] ?? '').trim());
    // 有数电票号码的用它;旧的纸质发票把代码和号码连着写
    const no = (/\d{8,}/.test(at('digitalNo')) ? at('digitalNo') : at('code') + at('number')).replace(/\s/g, '').toUpperCase();
    if (!/^[0-9A-Z-]{8,30}$/.test(no)) continue; // 合计行和空行
    groups.set(no, [...(groups.get(no) ?? []), cells]);
  }
  const invoices: ImportedInvoice[] = [];
  const skipped: SkippedInvoice[] = [];
  for (const [invoiceNo, list] of groups) {
    const read = (cells: string[], f: Field) => (mapping[f] === undefined ? '' : (cells[mapping[f]] ?? '').trim());
    const first = list[0]!;
    const sellerName = read(first, 'sellerName');
    const skip = (reason: SkippedInvoice['reason']) => skipped.push({ invoiceNo, sellerName, reason });
    const date = readDate(read(first, 'date'), 'DMY');
    const status = read(first, 'status');
    if (/作废|全额红冲|已红冲|失控|异常/.test(status)) {
      skip('void');
      continue;
    }
    const lines: ImportedLine[] = [];
    let bad = !date;
    let red = read(first, 'positive') === '否';
    for (const cells of list) {
      const [quantity, amount, tax, taxRate] = [readAmount(read(cells, 'quantity')), readAmount(read(cells, 'amount')), readAmount(read(cells, 'tax')), readRate(read(cells, 'taxRate'))];
      if (quantity === undefined || !amount || tax === undefined || taxRate === undefined) {
        bad = true;
        continue;
      }
      const nameZh = read(cells, 'name');
      const before = lines.at(-1);
      if (amount.startsWith('-')) {
        // 折扣行:没有数量、金额是负的,并到上一行同样的货里
        if (quantity || !before || before.nameZh !== nameZh) {
          red = true;
          continue;
        }
        before.amount = plus(before.amount, amount);
        before.tax = plus(before.tax, tax ?? '0');
        continue;
      }
      lines.push({ nameZh, spec: read(cells, 'spec'), unit: read(cells, 'unit'), quantity: quantity?.replace('-', '') ?? null, amount, taxRate, tax: tax ?? (mapping.tax === undefined ? taxOf(amount, taxRate) : '0') });
    }
    if (red) skip('red');
    else if (bad || lines.length === 0 || lines.some((l) => l.amount.startsWith('-') || l.tax.startsWith('-'))) skip('unreadable');
    else {
      const kind = read(first, 'kind');
      invoices.push({ invoiceNo, kind: /缴款书/.test(kind) ? 'IMPORT' : /普通/.test(kind) ? 'NORMAL' : 'SPECIAL', date: date!, sellerName, sellerTaxNo: read(first, 'sellerTaxNo'), remark: read(first, 'remark').slice(0, 500), lines });
    }
  }
  return { invoices, skipped };
}

/** 文件里可能有几张工作表:汇总一张、明细一张,用有品名的那张。看不懂的格式返回 null */
export async function readInvoiceFile(file: File) {
  const bytes = new Uint8Array(await file.arrayBuffer());
  if (bytes[0] === 0xd0 && bytes[1] === 0xcf) return null;
  const sheets = bytes[0] === 0x50 && bytes[1] === 0x4b ? await readSheets(bytes).catch(() => []) : [readText(decode(bytes))];
  for (const rows of sheets) {
    const read = readInvoices(rows);
    if (read) return read;
  }
  return null;
}
