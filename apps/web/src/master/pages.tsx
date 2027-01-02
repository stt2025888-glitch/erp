import { Tag } from 'antd';
import {
  BALANCE_TRIGGERS,
  CALENDAR_KINDS,
  CUSTOMER_LEVELS,
  CUSTOMER_SOURCES,
  INCOTERMS,
  PRODUCT_TYPES,
  REST_RULES,
  can,
  type Locale,
  type Me,
  type Permission,
  type ResourceKey,
} from '@erp/shared';
import type { LookupName, Option, Row } from '../api';
import { countryName } from '../countries';
import { localName, type Key, type T } from '../i18n';
import { Person, ProductMark, TitleCell } from '../ui';

// 每种基础资料的页面长什么样:列表有哪些列、表单有哪些格子。校验规则在 @erp/shared,这里不重复写。

export type Source =
  | { lookup: LookupName; by: 'id' | 'code'; filter?: (o: Option, me: Me) => boolean }
  | { enum: readonly string[]; prefix?: 'type' | 'trigger' | 'source' | 'rest' | 'calendar' }
  | 'countries';

export interface Field {
  name: string;
  label?: Key;
  kind?: 'text' | 'area' | 'decimal' | 'int' | 'select' | 'check' | 'date' | 'list';
  required?: boolean;
  source?: Source;
  /** 一行 24 格,默认 12 */
  span?: number;
  hint?: Key;
  /** 新建时可填,之后只读 */
  createOnly?: boolean;
  /** 这些权限一个都没有时只读(筛选条件则不显示) */
  permission?: Permission[];
  /** kind 为 list 时每一行的格子 */
  rows?: Field[];
}

export interface Column {
  name: string;
  label?: Key;
  width?: number;
  align?: 'right';
  render?: (row: Row, ctx: { t: T; locale: Locale; options: Record<LookupName, Option[]> }) => React.ReactNode;
}

export interface PageConfig {
  columns: Column[];
  sections: { title: Key; fields: Field[] }[];
  filters?: Field[];
  /** 搜索框里的提示,默认是“编号、名称” */
  searchHint?: Key;
  /** 新建时的初始值 */
  defaults?: Row;
  /** 标题下面的说明,和官方查询的链接 */
  hint?: Key;
  link?: { label: Key; url: string };
  /** 作废/恢复,而不是停用/启用 */
  voidable?: boolean;
  /** 系统维护、不能手工改的行 */
  readOnly?: (row: Row) => boolean;
  title: (row: Row) => string;
}

const byCode = (lookup: LookupName): Source => ({ lookup, by: 'code' });
const byId = (lookup: LookupName, filter?: (o: Option, me: Me) => boolean): Source => ({ lookup, by: 'id', filter });
/** 可以当负责人的同事:能看全部客户的选所有人,部门主管选本部门的人 */
const inScope = (o: Option, me: Me) =>
  can(me.permissions, 'customer.viewAll') || o.id === me.id || (!!me.departmentId && o.departmentId === me.departmentId);
const colleagues = byId('users', inScope);

/** 新选的负责人还必须看得到客户。筛选时不限,才找得到以前交错人的客户 */
export const owners = byId('users', (o, me) => o.canOwnCustomers === true && inScope(o, me));

/** 第一栏:名称加编号。mark 会在前面加一个彩色字头,用于客户、供应商这类有很多家的资料 */
const title = (name: 'name' | 'local', mark?: boolean): Column => ({
  name: 'name',
  render: (r, { locale }) => (
    <TitleCell title={name === 'local' ? localName(locale, r) : r[name]} sub={r.code} mark={mark} />
  ),
});
const code: Column = { name: 'code', width: 150, render: (r) => <TitleCell title={r.code} /> };
const currency: Column = {
  name: 'currencyCode',
  width: 100,
  render: (r) => <span className="code-chip">{r.currencyCode}</span>,
};
const codeField = (auto: boolean): Field => ({
  name: 'code',
  createOnly: true,
  required: !auto,
  hint: auto ? 'ui.autoCode' : undefined,
});
const country: Column = {
  name: 'country',
  width: 150,
  render: (r, { locale }) => countryName(locale, r.country),
};
const names: Field[] = [
  { name: 'nameZh', required: true },
  { name: 'nameEn', required: true },
];
const contacts: Field = {
  name: 'contacts',
  kind: 'list',
  rows: [
    { name: 'name', label: 'f.personName', required: true },
    { name: 'title' },
    { name: 'email' },
    { name: 'phone' },
    { name: 'remark', span: 24 },
  ],
};
const remark: Field = { name: 'remark', kind: 'area', span: 24 };

export const PAGES: Record<ResourceKey, PageConfig> = {
  customers: {
    title: (r) => `${r.code} ${r.name}`,
    searchHint: 'ui.searchParty',
    columns: [
      title('name', true),
      country,
      { name: 'level', width: 90 },
      currency,
      { name: 'paymentTermId', render: (r, { locale }) => r.paymentTerm && localName(locale, r.paymentTerm) },
      { name: 'ownerId', width: 150, render: (r) => <Person name={r.owner?.name} /> },
    ],
    filters: [
      { name: 'country', kind: 'select', source: 'countries' },
      { name: 'level', kind: 'select', source: { enum: CUSTOMER_LEVELS } },
      { name: 'source', kind: 'select', source: { enum: CUSTOMER_SOURCES, prefix: 'source' } },
      { name: 'ownerId', kind: 'select', source: colleagues, permission: ['customer.viewDept', 'customer.viewAll'] },
    ],
    sections: [
      {
        title: 'sec.basic',
        fields: [
          { name: 'name', required: true, span: 24 },
          codeField(true),
          { name: 'shortName' },
          { name: 'country', kind: 'select', source: 'countries', required: true },
          { name: 'ownerId', kind: 'select', source: owners, required: true, permission: ['customer.viewDept', 'customer.viewAll'] },
          { name: 'source', kind: 'select', source: { enum: CUSTOMER_SOURCES, prefix: 'source' } },
          { name: 'level', kind: 'select', source: { enum: CUSTOMER_LEVELS } },
          { name: 'taxNo' },
          { name: 'website' },
        ],
      },
      {
        title: 'sec.trade',
        fields: [
          { name: 'currencyCode', kind: 'select', source: byCode('currencies'), required: true },
          { name: 'paymentTermId', kind: 'select', source: byId('paymentTerms') },
          { name: 'tradeTerm', kind: 'select', source: { enum: INCOTERMS } },
          { name: 'destinationPortId', kind: 'select', source: byId('ports') },
          { name: 'creditLimit', kind: 'decimal', permission: ['customer.credit'], hint: 'hint.credit' },
          { name: 'holdReason', permission: ['customer.credit'], hint: 'hint.hold' },
        ],
      },
      { title: 'sec.contacts', fields: [contacts] },
      {
        title: 'sec.addresses',
        fields: [
          {
            name: 'addresses',
            kind: 'list',
            rows: [
              { name: 'label', required: true },
              { name: 'consignee' },
              { name: 'address', kind: 'area', span: 24, required: true },
            ],
          },
        ],
      },
      { title: 'sec.other', fields: [remark] },
    ],
  },

  suppliers: {
    title: (r) => `${r.code} ${r.name}`,
    searchHint: 'ui.searchParty',
    columns: [
      title('name', true),
      {
        name: 'supplierKind',
        width: 210,
        render: (r, { t }) => (
          <span className="tags">
            {r.isMaterial && <Tag>{t('f.isMaterial')}</Tag>}
            {r.isSubcontract && <Tag color="gold">{t('f.isSubcontract')}</Tag>}
          </span>
        ),
      },
      country,
      currency,
      { name: 'leadTimeDays', width: 100, align: 'right' },
    ],
    filters: [{ name: 'country', kind: 'select', source: 'countries' }],
    defaults: { isMaterial: true, isSubcontract: false },
    sections: [
      {
        title: 'sec.basic',
        fields: [
          { name: 'name', required: true, span: 24 },
          codeField(true),
          { name: 'shortName' },
          { name: 'nameEn', span: 24 },
          { name: 'isMaterial', kind: 'check' },
          { name: 'isSubcontract', kind: 'check', hint: 'hint.subcontract' },
          { name: 'country', kind: 'select', source: 'countries', required: true },
          { name: 'taxNo' },
          { name: 'address', kind: 'area', span: 24 },
        ],
      },
      {
        title: 'sec.trade',
        fields: [
          { name: 'currencyCode', kind: 'select', source: byCode('currencies'), required: true },
          { name: 'paymentTermId', kind: 'select', source: byId('paymentTerms') },
          { name: 'leadTimeDays', kind: 'int' },
        ],
      },
      { title: 'sec.contacts', fields: [contacts] },
      {
        title: 'sec.bankAccounts',
        fields: [
          {
            name: 'bankAccounts',
            kind: 'list',
            rows: [
              { name: 'currencyCode', kind: 'select', source: byCode('currencies'), required: true },
              { name: 'accountName', required: true },
              { name: 'accountNo', required: true },
              { name: 'swift' },
              { name: 'bankName', required: true, span: 24 },
            ],
          },
        ],
      },
      { title: 'sec.other', fields: [remark] },
    ],
  },

  products: {
    title: (r) => `${r.code} ${r.nameZh}`,
    searchHint: 'ui.searchProduct',
    columns: [
      {
        name: 'name',
        render: (r, { locale }) => (
          <TitleCell title={localName(locale, r)} sub={r.code} mark={<ProductMark type={r.type} imageId={r.imageId} />} />
        ),
      },
      { name: 'nameEn' },
      { name: 'spec' },
      { name: 'type', width: 120, render: (r, { t }) => t(`type.${r.type}` as Key) },
      { name: 'unitCode', width: 80 },
      { name: 'hsCode', width: 130 },
      {
        name: 'tracking',
        label: 'sec.tracking',
        width: 170,
        render: (r, { t }) => (
          <span className="tags">
            {r.trackBatch && <Tag>{t('f.trackBatch')}</Tag>}
            {r.trackSerial && <Tag color="processing">{t('f.trackSerial')}</Tag>}
          </span>
        ),
      },
    ],
    filters: [{ name: 'categoryId', kind: 'select', source: byId('productCategories') }, { name: 'type', kind: 'select', source: { enum: PRODUCT_TYPES, prefix: 'type' } }],
    defaults: { type: 'FINISHED', unitCode: 'PCS', trackBatch: false, trackSerial: false },
    sections: [
      {
        title: 'sec.basic',
        fields: [
          { name: 'nameZh', required: true },
          { name: 'nameEn' },
          codeField(true),
          { name: 'type', kind: 'select', source: { enum: PRODUCT_TYPES, prefix: 'type' }, required: true },
          { name: 'categoryId', kind: 'select', source: byId('productCategories') },
          { name: 'spec', kind: 'area' },
          { name: 'specEn', kind: 'area' },
          { name: 'unitCode', kind: 'select', source: byCode('units'), required: true },
          { name: 'hsCode' },
          { name: 'barcode' },
          { name: 'minStock', kind: 'decimal' },
          { name: 'minOrder', kind: 'decimal' },
        ],
      },
      {
        title: 'sec.packing',
        fields: [
          { name: 'qtyPerCarton', kind: 'decimal' },
          { name: 'cartonLength', kind: 'decimal' },
          { name: 'cartonWidth', kind: 'decimal' },
          { name: 'cartonHeight', kind: 'decimal' },
          { name: 'cartonVolume', kind: 'decimal' },
          { name: 'cartonGrossWeight', kind: 'decimal' },
          { name: 'cartonNetWeight', kind: 'decimal' },
        ],
      },
      {
        title: 'sec.tracking',
        fields: [
          { name: 'trackBatch', kind: 'check' },
          { name: 'trackSerial', kind: 'check' },
        ],
      },
      { title: 'sec.other', fields: [remark] },
    ],
  },

  warehouses: {
    title: (r) => `${r.code} ${r.nameZh}`,
    readOnly: (r) => r.type === 'SUBCONTRACT',
    columns: [
      title('local'),
      { name: 'type', width: 160, render: (r, { t }) => t(`type.${r.type}` as Key) },
      { name: 'locationCount', width: 110, align: 'right', render: (r) => r._count?.locations },
      { name: 'address' },
    ],
    sections: [
      {
        title: 'sec.basic',
        fields: [
          codeField(false),
          { name: 'nameZh', required: true },
          { name: 'nameEn' },
          { name: 'address', kind: 'area', span: 24 },
          remark,
        ],
      },
    ],
  },

  locations: {
    title: (r) => `${r.warehouse?.code ?? ''} ${r.code}`,
    readOnly: (r) => r.warehouse?.type === 'SUBCONTRACT',
    searchHint: 'ui.searchLocation',
    columns: [
      code,
      { name: 'warehouseId', render: (r, { locale }) => `${r.warehouse.code} ${localName(locale, r.warehouse)}` },
      { name: 'zone', width: 140 },
      { name: 'remark', render: (r) => r.supplier?.name ?? r.remark },
    ],
    filters: [{ name: 'warehouseId', kind: 'select', source: byId('warehouses') }],
    sections: [
      {
        title: 'sec.basic',
        fields: [
          {
            name: 'warehouseId',
            kind: 'select',
            source: byId('warehouses', (w) => w.type === 'OWN'),
            required: true,
            createOnly: true,
          },
          codeField(false),
          { name: 'zone' },
          remark,
        ],
      },
    ],
  },

  'exchange-rates': {
    title: (r) => `${r.currencyCode}/${r.baseCurrencyCode} ${r.date}`,
    voidable: true,
    searchHint: 'ui.searchRate',
    columns: [
      { name: 'date', width: 130 },
      { name: 'currencyCode', width: 110, render: (r) => <span className="code-chip">{r.currencyCode}</span> },
      {
        name: 'rate',
        width: 260,
        render: (r) => (
          <span className="num rate-line">
            {`1 ${r.currencyCode} = `}
            <b>{r.rate}</b>
            {` ${r.baseCurrencyCode}`}
          </span>
        ),
      },
      { name: 'remark' },
    ],
    filters: [{ name: 'currencyCode', kind: 'select', source: byCode('currencies') }],
    sections: [
      {
        title: 'sec.basic',
        fields: [
          { name: 'currencyCode', kind: 'select', source: byCode('currencies'), required: true },
          { name: 'date', kind: 'date', required: true },
          { name: 'rate', kind: 'decimal', required: true, span: 24, hint: 'hint.rate' },
          remark,
        ],
      },
    ],
  },

  'refund-rates': {
    title: (r) => `${r.hsCode} ${r.nameZh}`,
    voidable: true,
    searchHint: 'rates.search',
    hint: 'rates.hint',
    link: { label: 'rates.lookup', url: 'https://hd.chinatax.gov.cn/nszx2023/cktslcx2023.html' },
    columns: [
      { name: 'hsCode', width: 150, render: (r) => <span className="num">{r.hsCode}</span> },
      { name: 'nameZh' },
      { name: 'effectiveFrom', width: 120, render: (r) => <span className="num nowrap">{r.effectiveFrom}</span> },
      { name: 'vatRate', width: 110, align: 'right', render: (r) => <span className="num">{`${r.vatRate}%`}</span> },
      { name: 'refundRate', width: 110, align: 'right', render: (r) => <b className="num">{`${r.refundRate}%`}</b> },
      { name: 'basis' },
      { name: 'unit1', width: 90 },
    ],
    defaults: { vatRate: '13' },
    sections: [
      {
        title: 'sec.basic',
        fields: [
          { name: 'hsCode', required: true, hint: 'rates.codeHint' },
          { name: 'nameZh', required: true },
          { name: 'vatRate', kind: 'decimal', required: true },
          { name: 'refundRate', kind: 'decimal', required: true },
          { name: 'effectiveFrom', kind: 'date', required: true, hint: 'rates.fromHint' },
          { name: 'basis', hint: 'rates.basisHint' },
          { name: 'unit1', hint: 'rates.unitHint' },
          { name: 'unit2' },
          { name: 'elements', kind: 'area', span: 24, hint: 'rates.elementsHint' },
          remark,
        ],
      },
    ],
  },

  currencies: {
    title: (r) => `${r.code} ${r.nameZh}`,
    columns: [
      code,
      { name: 'nameZh' },
      { name: 'nameEn' },
      { name: 'symbol', width: 90 },
      { name: 'decimals', width: 110, align: 'right' },
    ],
    defaults: { decimals: 2 },
    sections: [
      {
        title: 'sec.basic',
        fields: [codeField(false), { name: 'symbol' }, ...names, { name: 'decimals', kind: 'int', required: true }],
      },
    ],
  },

  units: {
    title: (r) => `${r.code} ${r.nameZh}`,
    columns: [code, { name: 'nameZh' }, { name: 'nameEn' }, { name: 'decimals', width: 110, align: 'right' }],
    defaults: { decimals: 0 },
    sections: [
      { title: 'sec.basic', fields: [codeField(false), { name: 'decimals', kind: 'int', required: true }, ...names] },
    ],
  },

  ports: {
    title: (r) => `${r.code} ${r.nameEn}`,
    columns: [code, { name: 'nameZh' }, { name: 'nameEn' }, country],
    filters: [{ name: 'country', kind: 'select', source: 'countries' }],
    sections: [
      {
        title: 'sec.basic',
        fields: [
          codeField(false),
          { name: 'country', kind: 'select', source: 'countries', required: true },
          { name: 'nameZh' },
          { name: 'nameEn', required: true },
        ],
      },
    ],
  },

  'payment-terms': {
    title: (r) => `${r.code} ${r.nameZh}`,
    columns: [
      title('local'),
      { name: 'depositPercent', width: 130, align: 'right' },
      { name: 'balanceTrigger', width: 180, render: (r, { t }) => t(`trigger.${r.balanceTrigger}` as Key) },
      { name: 'balanceDays', width: 110, align: 'right' },
    ],
    defaults: { depositPercent: '0', balanceDays: 0 },
    sections: [
      {
        title: 'sec.basic',
        fields: [
          codeField(false),
          { name: 'depositPercent', kind: 'decimal', required: true },
          { name: 'nameZh', required: true, span: 24 },
          { name: 'nameEn', required: true, span: 24 },
          {
            name: 'balanceTrigger',
            kind: 'select',
            source: { enum: BALANCE_TRIGGERS, prefix: 'trigger' },
            required: true,
          },
          { name: 'balanceDays', kind: 'int', required: true },
        ],
      },
    ],
  },

  'bank-accounts': {
    title: (r) => `${r.code} ${r.bankName}`,
    columns: [
      code,
      currency,
      { name: 'bankName' },
      { name: 'accountName' },
      { name: 'accountNo', render: (r) => <span className="num">{r.accountNo}</span> },
      { name: 'swift', width: 140 },
    ],
    sections: [
      {
        title: 'sec.basic',
        fields: [
          codeField(false),
          { name: 'currencyCode', kind: 'select', source: byCode('currencies'), required: true },
          { name: 'accountName', required: true, span: 24 },
          { name: 'accountNo', required: true },
          { name: 'swift' },
          { name: 'bankName', required: true, span: 24 },
          { name: 'bankAddress', kind: 'area', span: 24 },
          remark,
        ],
      },
    ],
  },

  'product-categories': {
    title: (r) => `${r.code} ${r.nameZh}`,
    columns: [title('local'), { name: 'nameEn' }, { name: 'remark' }],
    sections: [{ title: 'sec.basic', fields: [codeField(true), ...names, remark] }],
  },
  'defect-types': {
    title: (r) => `${r.code} ${r.nameZh}`,
    columns: [title('local'), { name: 'remark' }],
    sections: [{ title: 'sec.basic', fields: [codeField(false), ...names, remark] }],
  },
  'work-centers': {
    title: (r) => `${r.code} ${r.nameZh}`,
    columns: [
      title('local'),
      { name: 'dailyHours', width: 150, align: 'right' },
      { name: 'rest', width: 150, render: (r, { t }) => t(`rest.${r.rest}` as Key) },
      { name: 'remark' },
    ],
    defaults: { dailyHours: '8', rest: 'SUN' },
    sections: [
      {
        title: 'sec.basic',
        fields: [
          codeField(false),
          { name: 'dailyHours', kind: 'decimal', required: true, hint: 'hint.dailyHours' },
          { name: 'nameZh', required: true },
          { name: 'nameEn' },
          { name: 'rest', kind: 'select', source: { enum: REST_RULES, prefix: 'rest' }, required: true },
          remark,
        ],
      },
    ],
  },
  'calendar-days': {
    title: (r) => r.date,
    searchHint: 'f.remark',
    voidable: true,
    columns: [
      { name: 'date', width: 150, render: (r) => <span className="num">{r.date}</span> },
      { name: 'kind', label: 'f.calendarKind', width: 180, render: (r, { t }) => <span className={`code-chip kind-${r.kind === 'REST' ? 'out' : 'in'}`}>{t(`calendar.${r.kind}` as Key)}</span> },
      { name: 'remark' },
    ],
    defaults: { kind: 'REST' },
    filters: [{ name: 'kind', label: 'f.calendarKind', kind: 'select', source: { enum: CALENDAR_KINDS, prefix: 'calendar' } }],
    sections: [
      {
        title: 'sec.basic',
        fields: [
          { name: 'date', kind: 'date', required: true },
          { name: 'kind', label: 'f.calendarKind', kind: 'select', source: { enum: CALENDAR_KINDS, prefix: 'calendar' }, required: true, hint: 'hint.calendarKind' },
          remark,
        ],
      },
    ],
  },
  departments: {
    title: (r) => `${r.code} ${r.nameZh}`,
    columns: [
      title('local'),
      { name: 'userCount', width: 110, align: 'right', render: (r) => r._count.users },
      { name: 'remark' },
    ],
    sections: [{ title: 'sec.basic', fields: [codeField(false), ...names, remark] }],
  },
};
