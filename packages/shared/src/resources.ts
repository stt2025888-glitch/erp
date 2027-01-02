import { z } from 'zod';
import {
  autoCode,
  code,
  compareDecimal,
  countryCode,
  currencyCode,
  day,
  decimal,
  email,
  flag,
  id,
  int,
  isZero,
  optionalDecimal,
  optionalRef,
  optionalText,
  ref,
  text,
} from './fields.js';

export const INCOTERMS = ['EXW', 'FCA', 'FAS', 'FOB', 'CFR', 'CIF', 'CPT', 'CIP', 'DAP', 'DPU', 'DDP'] as const;
/** 客户从哪里来的 */
export const CUSTOMER_SOURCES = ['FAIR', 'PLATFORM', 'WEBSITE', 'OUTREACH', 'REFERRAL', 'OTHER'] as const;
export const CUSTOMER_LEVELS = ['A', 'B', 'C'] as const;
/** 产品图片:浏览器先缩小再传 */
export const PRODUCT_IMAGE_TYPES = ['image/jpeg', 'image/png', 'image/webp'] as const;
export const PRODUCT_IMAGE_MAX = 2 * 1024 * 1024;

export const PRODUCT_TYPES = ['FINISHED', 'SEMI', 'MATERIAL', 'PACKAGING'] as const;
export const BALANCE_TRIGGERS = [
  'BEFORE_SHIPMENT',
  'BL_COPY',
  'BL_DATE',
  'LC_SIGHT',
  'DELIVERY',
  'INVOICE_DATE',
] as const;

const contact = z.object({
  id: id(),
  name: text(100),
  title: optionalText(100),
  email: email(),
  phone: optionalText(50),
  remark: optionalText(200),
});

const shippingAddress = z.object({
  id: id(),
  label: text(100),
  consignee: optionalText(200),
  address: text(500),
});

const supplierBankAccount = z.object({
  id: id(),
  currencyCode: currencyCode(),
  accountName: text(200),
  accountNo: text(50),
  bankName: text(200),
  swift: optionalText(20),
});

const list = <T extends z.ZodType>(item: T) => z.array(item).max(50, 'range').default([]);

/**
 * 所有基础资料的唯一定义:字段和校验规则(前后端共用)、所需权限、自动编号前缀。
 * 后端的特殊规则在 apps/api/src/master/registry.ts,页面在 apps/web/src/master/pages.tsx。
 */
/** 工作中心平时哪天休息:不休息、星期天、周末 */
export const REST_RULES = ['NONE', 'SUN', 'WEEKEND'] as const;
/** 生产日历:放假、上班 */
export const CALENDAR_KINDS = ['REST', 'WORK'] as const;

const cartonSide = () => optionalDecimal(8, 2).refine((v) => v === null || !isZero(v), 'positive');

export const RESOURCES = {
  customers: {
    permission: 'customer',
    codePrefix: 'C',
    schema: z.object({
      code: autoCode(),
      name: text(200),
      shortName: optionalText(100),
      country: countryCode(),
      currencyCode: currencyCode(),
      paymentTermId: optionalRef(),
      tradeTerm: z.enum(INCOTERMS, { error: 'invalid' }).nullish().transform((v) => v ?? null),
      destinationPortId: optionalRef(),
      creditLimit: optionalDecimal(18, 2),
      /** 写了原因就是暂停接单:新订单要审批 */
      holdReason: optionalText(200),
      ownerId: ref(),
      source: z.enum(CUSTOMER_SOURCES, { error: 'invalid' }).nullish().transform((v) => v ?? null),
      level: z.enum(CUSTOMER_LEVELS, { error: 'invalid' }).nullish().transform((v) => v ?? null),
      taxNo: optionalText(50),
      website: optionalText(200),
      contacts: list(contact),
      addresses: list(shippingAddress),
      remark: optionalText(1000),
    }),
  },
  suppliers: {
    permission: 'supplier',
    codePrefix: 'S',
    schema: z
      .object({
        code: autoCode(),
        name: text(200),
        nameEn: optionalText(200),
        shortName: optionalText(100),
        isMaterial: flag().default(true),
        isSubcontract: flag().default(false),
        country: countryCode(),
        currencyCode: currencyCode(),
        paymentTermId: optionalRef(),
        leadTimeDays: int(0, 3650).nullish().transform((v) => v ?? null),
        taxNo: optionalText(50),
        address: optionalText(500),
        contacts: list(contact),
        bankAccounts: list(supplierBankAccount),
        remark: optionalText(1000),
      })
      .refine((v) => v.isMaterial || v.isSubcontract, { path: ['isMaterial'], error: 'supplierKind' }),
  },
  products: {
    permission: 'product',
    codePrefix: 'P',
    schema: z
      .object({
        code: autoCode(),
        type: z.enum(PRODUCT_TYPES, { error: 'required' }),
        nameZh: text(200),
        nameEn: optionalText(200),
        spec: optionalText(500),
        specEn: optionalText(500),
        unitCode: code(),
        categoryId: optionalRef(),
        hsCode: z
          .string()
          .trim()
          .regex(/^(\d{6,13})?$/, 'hsCode')
          .nullish()
          .transform((v) => v ?? ''),
        barcode: optionalText(50),
        qtyPerCarton: optionalDecimal(18, 4),
        cartonGrossWeight: optionalDecimal(18, 4),
        cartonNetWeight: optionalDecimal(18, 4),
        cartonVolume: optionalDecimal(18, 6),
        /** 外箱的长、宽、高,厘米。体积空着时按它算 */
        cartonLength: cartonSide(),
        cartonWidth: cartonSide(),
        cartonHeight: cartonSide(),
        minStock: optionalDecimal(18, 6),
        minOrder: optionalDecimal(18, 4),
        trackBatch: flag().default(false),
        trackSerial: flag().default(false),
        remark: optionalText(1000),
      })
      .refine((v) => v.qtyPerCarton === null || !isZero(v.qtyPerCarton), {
        path: ['qtyPerCarton'],
        error: 'positive',
      })
      .refine(
        (v) =>
          v.cartonGrossWeight === null ||
          v.cartonNetWeight === null ||
          compareDecimal(v.cartonGrossWeight, v.cartonNetWeight) >= 0,
        { path: ['cartonGrossWeight'], error: 'grossBelowNet' },
      ),
  },
  warehouses: {
    permission: 'warehouse',
    codePrefix: null,
    schema: z.object({
      code: code(),
      nameZh: text(100),
      nameEn: optionalText(100),
      address: optionalText(500),
      remark: optionalText(1000),
    }),
  },
  locations: {
    permission: 'warehouse',
    codePrefix: null,
    schema: z.object({
      warehouseId: ref(),
      code: code(),
      zone: optionalText(50),
      remark: optionalText(1000),
    }),
  },
  'exchange-rates': {
    permission: 'rate',
    codePrefix: null,
    schema: z.object({
      currencyCode: currencyCode(),
      date: day(),
      rate: decimal(18, 8).refine((v) => !isZero(v), 'positive'),
      remark: optionalText(200),
    }),
  },
  currencies: {
    permission: 'basic',
    codePrefix: null,
    schema: z.object({
      code: currencyCode(),
      nameZh: text(50),
      nameEn: text(50),
      symbol: optionalText(10),
      decimals: int(0, 4),
    }),
  },
  units: {
    permission: 'basic',
    codePrefix: null,
    schema: z.object({ code: code(), nameZh: text(50), nameEn: text(50), decimals: int(0, 4) }),
  },
  ports: {
    permission: 'basic',
    codePrefix: null,
    schema: z.object({
      code: code(),
      nameZh: optionalText(100),
      nameEn: text(100),
      country: countryCode(),
    }),
  },
  'payment-terms': {
    permission: 'basic',
    codePrefix: null,
    schema: z.object({
      code: code(),
      nameZh: text(100),
      nameEn: text(200),
      depositPercent: decimal(5, 2).refine((v) => compareDecimal(v, '100') <= 0, 'range'),
      balanceTrigger: z.enum(BALANCE_TRIGGERS, { error: 'required' }),
      balanceDays: int(0, 365).default(0),
    }),
  },
  'bank-accounts': {
    permission: 'company',
    codePrefix: null,
    schema: z.object({
      code: code(),
      currencyCode: currencyCode(),
      accountName: text(200),
      accountNo: text(50),
      bankName: text(200),
      bankAddress: optionalText(500),
      swift: optionalText(20),
      remark: optionalText(1000),
    }),
  },
  'product-categories': {
    permission: 'product',
    codePrefix: 'PC',
    schema: z.object({ code: autoCode(), nameZh: text(100), nameEn: optionalText(100), remark: optionalText(1000) }),
  },
  'defect-types': {
    permission: 'basic',
    codePrefix: null,
    schema: z.object({ code: code(), nameZh: text(50), nameEn: text(50), remark: optionalText(200) }),
  },
  'refund-rates': {
    permission: 'refundRate',
    codePrefix: null,
    schema: z
      .object({
        /** 可以只写前几位:税率按写得最长、日期最近的那一条 */
        hsCode: z.string({ error: 'required' }).trim().min(1, 'required').regex(/^\d{4,13}$/, 'hsCodePrefix'),
        nameZh: text(200),
        vatRate: decimal(5, 2).refine((v) => compareDecimal(v, '100') <= 0, 'range'),
        refundRate: decimal(5, 2),
        /** 以报关单上的出口日期为准 */
        effectiveFrom: day(),
        unit1: optionalText(20),
        unit2: optionalText(20),
        elements: optionalText(1000),
        basis: optionalText(200),
        remark: optionalText(1000),
      })
      .refine((v) => compareDecimal(v.refundRate, v.vatRate) <= 0, { path: ['refundRate'], error: 'refundAboveVat' }),
  },
  'work-centers': {
    permission: 'production',
    codePrefix: null,
    schema: z.object({
      code: code(),
      nameZh: text(50),
      nameEn: optionalText(50),
      dailyHours: decimal(8, 2).refine((v) => !isZero(v), 'positive'),
      rest: z.enum(REST_RULES, { error: 'required' }),
      remark: optionalText(500),
    }),
  },
  'calendar-days': {
    permission: 'production',
    codePrefix: null,
    schema: z.object({ date: day(), kind: z.enum(CALENDAR_KINDS, { error: 'required' }), remark: optionalText(200) }),
  },
  departments: {
    permission: 'user',
    codePrefix: null,
    schema: z.object({ code: code(), nameZh: text(50), nameEn: text(50), remark: optionalText(200) }),
  },
} as const;

export type ResourceKey = keyof typeof RESOURCES;
export const RESOURCE_KEYS = Object.keys(RESOURCES) as ResourceKey[];
