import { RESOURCES, type Locale, type Permission, type ResourceKey } from '@erp/shared';
import type { LookupName, Option, Row } from '../api';
import { countryName, countryOptions } from '../countries';
import { translator, type Key } from '../i18n';
import type { Cell, Sheet } from '../xlsx';
import { PAGES, type Field } from './pages';

// 从 Excel 粘贴的表格变成要保存的资料,以及反过来导出。只做转换,不发请求,所以单独一个文件方便测试。

/** 从 Excel 复制出来的文字:Tab 分列,换行分行;格子里有换行、Tab 或引号时外面包一层引号。CSV 文件换一个分隔符 */
export function parseTable(text: string, separator = '\t'): string[][] {
  const rows: string[][] = [[]];
  let cell = '';
  let quoted = false;
  const endCell = () => {
    rows.at(-1)!.push(cell.trim());
    cell = '';
  };
  for (let i = 0; i < text.length; i++) {
    const c = text[i]!;
    if (quoted) {
      if (c !== '"') cell += c;
      else if (text[i + 1] === '"') {
        cell += '"';
        i++;
      } else quoted = false;
    } else if (c === '"' && cell === '') quoted = true;
    else if (c === separator) endCell();
    else if (c === '\n') {
      endCell();
      rows.push([]);
    } else if (c !== '\r') cell += c;
  }
  endCell();
  return rows.filter((r) => r.some(Boolean));
}

const cellText = (v: string) => (/[\t\n"]/.test(v) ? `"${v.replaceAll('"', '""')}"` : v);
export const toTable = (rows: string[][]) => rows.map((r) => r.map(cellText).join('\t')).join('\n');

export const IMPORTABLE = ['customers', 'suppliers', 'products', 'refund-rates'] as const satisfies ResourceKey[];
export type Importable = (typeof IMPORTABLE)[number];
export const isImportable = (r: ResourceKey): r is Importable => (IMPORTABLE as readonly ResourceKey[]).includes(r);

export interface ImportColumn {
  field: Field;
  label: (locale: Locale) => string;
  /** 联系人和收货地址:一行只带一个,更多的导入后再补 */
  list?: 'contacts' | 'addresses';
}

/** 能导入的列就是表单里能填的格子,表单加了格子这里自动跟着加 */
export function importColumns(resource: Importable, allowed: (p: Permission) => boolean): ImportColumn[] {
  return PAGES[resource].sections.flatMap((s) =>
    s.fields.flatMap((field): ImportColumn[] => {
      if (field.permission && !field.permission.some(allowed)) return [];
      const own = (f: Field) => (locale: Locale) => translator(locale)(f.label ?? (`f.${f.name}` as Key));
      if (field.name === 'contacts') {
        return field.rows!
          .filter((f) => f.name !== 'remark')
          .map((f) => ({ field: f, list: 'contacts', label: (l) => translator(l)('import.contact', { name: own(f)(l) }) }));
      }
      if (field.name === 'addresses') {
        return field.rows!.filter((f) => f.name === 'address').map((f) => ({ field: f, list: 'addresses', label: (l) => translator(l)('import.address') }));
      }
      return field.kind === 'list' ? [] : [{ field, label: own(field) }];
    }),
  );
}

const same = (a: string | undefined | null, b: string) => Boolean(a) && a!.trim().toLowerCase() === b.toLowerCase();
const LOCALES: Locale[] = ['zh', 'en'];
const YES = ['是', '有', 'yes', 'y', 'true', '1', '√', '✓'];
const NO = ['否', '无', '没有', 'no', 'n', 'false', '0', '×'];

export type Lookups = Record<LookupName, Option[]>;

/** 一个格子里的文字换成要保存的值。认不出来时返回错误代码 */
function convert(field: Field, text: string, lookups: Lookups): { value: unknown } | { error: string } {
  if (field.kind === 'check') {
    const v = text.toLowerCase();
    return YES.includes(v) ? { value: true } : NO.includes(v) ? { value: false } : { error: 'importYesNo' };
  }
  // Excel 显示的千分位逗号
  const plain = /^\d{1,3}(,\d{3})+(\.\d+)?$/.test(text) ? text.replaceAll(',', '') : text;
  if (field.kind === 'decimal') return { value: plain };
  if (field.kind === 'int') return /^\d+$/.test(plain) ? { value: Number(plain) } : { error: 'number' };
  // Excel 里的日期常常是 2026/4/1 或 2026年4月1日
  if (field.kind === 'date') {
    const [, y, m, d] = /^(\d{4})[-/.年](\d{1,2})[-/.月](\d{1,2})日?$/.exec(text) ?? [];
    return y ? { value: `${y}-${m!.padStart(2, '0')}-${d!.padStart(2, '0')}` } : { error: 'date' };
  }
  const { source } = field;
  if (!source) return { value: text };
  if (source === 'countries') {
    const found = countryOptions('zh').find((o) => same(o.value, text) || LOCALES.some((l) => same(countryName(l, o.value), text)));
    return found ? { value: found.value } : { error: 'importUnknown' };
  }
  if ('enum' in source) {
    const found = source.enum.find(
      (v) => same(v, text) || (source.prefix && LOCALES.some((l) => same(translator(l)(`${source.prefix}.${v}` as Key), text))),
    );
    return found ? { value: found } : { error: 'importUnknown' };
  }
  const active = lookups[source.lookup].filter((o) => o.active);
  const byCode = active.filter((o) => same(o.code, text));
  const found = byCode.length ? byCode : active.filter((o) => [o.name, o.nameZh, o.nameEn].some((n) => same(n, text)));
  if (found.length > 1) return { error: 'importAmbiguous' };
  return found[0] ? { value: found[0][source.by] } : { error: 'importUnknown' };
}

export interface ImportRow {
  cells: string[];
  values: Row;
  /** 第几列 → 错误代码 */
  errors: Record<number, string>;
  /** 不在表里的格子出的错,例如写了邮箱却没写联系人姓名 */
  others: { label: string | null; code: string }[];
}
export interface ImportTable {
  /** 每一列对应哪个格子;认不出来的是 null,不导入 */
  columns: (ImportColumn | null)[];
  headers: string[];
  rows: ImportRow[];
  /** 表头里缺少的必填列 */
  missing: ImportColumn[];
  repeated: string[];
}

export interface ImportContext {
  locale: Locale;
  lookups: Lookups;
  allowed: (p: Permission) => boolean;
  defaults: Row;
  makeId: () => string;
}

/** defaults 是没写的格子用的值,例如供应商默认供应原料、业务员自己当负责人 */
export function readTable(resource: Importable, text: string, { locale, lookups, allowed, defaults, makeId }: ImportContext): ImportTable {
  const all = importColumns(resource, allowed);
  const [headers = [], ...body] = parseTable(text);
  const find = (h: string) => {
    const name = h.replace(/\s*[*＊]$/, '');
    return all.find((c) => LOCALES.some((l) => same(c.label(l), name))) ?? null;
  };
  const columns = headers.map(find);
  const repeated = headers.filter((_, i) => columns[i] && columns.indexOf(columns[i]) !== i);
  const missing = all.filter((c) => c.field.required && !c.list && defaults[c.field.name] === undefined && !columns.includes(c));
  /** 校验规则里的位置(name、contacts.0.email)对应哪一格 */
  const columnAt = (path: PropertyKey[]) => all.find((c) => (c.list ? path[0] === c.list && path[2] === c.field.name : path.length === 1 && path[0] === c.field.name));
  const seen = new Set<string>();
  const rows = body.map((cells): ImportRow => {
    const values: Row = { ...defaults };
    const errors: ImportRow['errors'] = {};
    columns.forEach((c, i) => {
      const text = cells[i] ?? '';
      if (!c || !text) return;
      const result = convert(c.field, text, lookups);
      if ('error' in result) errors[i] = result.error;
      else if (c.list) {
        const item: Row = ((values[c.list] ??= [
          { id: makeId(), ...(c.list === 'addresses' && { label: translator('zh')('import.address') }) },
        ]) as Row[])[0]!;
        item[c.field.name] = result.value;
      } else values[c.field.name] = result.value;
    });
    const others: ImportRow['others'] = [];
    const checked = RESOURCES[resource].schema.safeParse(values);
    for (const issue of checked.error?.issues ?? []) {
      const column = columnAt(issue.path);
      if (column && missing.includes(column)) continue; // 整列都缺,上面已经说了
      const index = column ? columns.indexOf(column) : -1;
      if (index >= 0) errors[index] ??= issue.message;
      else others.push({ label: column?.label(locale) ?? null, code: issue.message });
    }
    const own = headers.map((_, i) => cells[i] ?? '');
    if (seen.has(own.join('\t'))) others.push({ label: null, code: 'importRepeated' });
    seen.add(own.join('\t'));
    return { cells: own, values, errors, others };
  });
  return { columns, headers, rows, missing, repeated };
}

/** 要保存的值写成表格里的文字,写法和导入认得的一样 */
function display(field: Field, value: unknown, locale: Locale, lookups: Lookups): Cell {
  const t = translator(locale);
  if (value === null || value === undefined || value === '') return null;
  if (field.kind === 'check') return t(value ? 'ui.yes' : 'ui.no');
  if (field.kind === 'decimal' || field.kind === 'int') return { number: String(value) };
  const { source } = field;
  const text = String(value);
  if (!source) return text;
  if (source === 'countries') return countryName(locale, text);
  if ('enum' in source) return source.prefix ? t(`${source.prefix}.${text}` as Key) : text;
  const option = lookups[source.lookup].find((o) => o[source.by] === value);
  return option ? (option.code || option.name || text) : text;
}

/** 导出的列和导入的一样,改好可以再贴回来;第二个以后的联系人和地址合在最后两列,导入时会跳过 */
export function toSheet(resource: Importable, rows: Row[], { locale, lookups, allowed }: Pick<ImportContext, 'locale' | 'lookups' | 'allowed'>): Sheet {
  const t = translator(locale);
  const columns = importColumns(resource, allowed);
  const others = (row: Row, list: 'contacts' | 'addresses', fields: string[]) =>
    ((row[list] ?? []) as Row[])
      .slice(1)
      .map((c) => fields.map((f) => c[f]).filter(Boolean).join(', '))
      .join('\n');
  const extra = [
    { title: t('export.moreContacts'), of: (r: Row) => others(r, 'contacts', ['name', 'title', 'email', 'phone']) },
    { title: t('export.moreAddresses'), of: (r: Row) => others(r, 'addresses', ['label', 'address']) },
    { title: t('ui.status'), of: (r: Row) => t(r.active ? 'ui.active' : 'ui.inactive') },
  ].filter((x, i) => i === 2 || rows.some(x.of));
  return {
    name: t(resource),
    header: [...columns.map((c) => c.label(locale)), ...extra.map((x) => x.title)],
    rows: rows.map((r) => [
      ...columns.map((c) => display(c.field, c.list ? r[c.list]?.[0]?.[c.field.name] : r[c.field.name], locale, lookups)),
      ...extra.map((x) => x.of(r)),
    ]),
  };
}
