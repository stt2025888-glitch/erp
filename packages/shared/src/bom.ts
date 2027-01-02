import { z } from 'zod';
import { compareDecimal, currencyCode, decimal, fromInteger, id, isZero, optionalDecimal, optionalRef, optionalText, ref, text, toInteger } from './fields.js';

// 物料清单的字段和算法,规则见 docs/bom.md

export const BOM_STATUSES = ['DRAFT', 'ACTIVE', 'RETIRED', 'VOID'] as const;
export const BOM_ACTIONS = ['ACTIVATE', 'RETIRE', 'VOID'] as const;
export const OPERATION_TYPES = ['INHOUSE', 'OUTSOURCED'] as const;
/** 可以建立 BOM 的产品类型 */
export const BOM_PRODUCT_TYPES = ['FINISHED', 'SEMI'] as const;
export type BomStatus = (typeof BOM_STATUSES)[number];
export type BomAction = (typeof BOM_ACTIONS)[number];

const positive = (digits: number, scale: number) => decimal(digits, scale).refine((v) => !isZero(v), 'positive');

const bomOperation = z
  .object({
    id: id(),
    name: text(100),
    type: z.enum(OPERATION_TYPES, { error: 'required' }),
    supplierId: optionalRef(),
    remark: optionalText(500),
  })
  .transform((v) => ({ ...v, supplierId: v.type === 'OUTSOURCED' ? v.supplierId : null }));

const bomLine = z.object({
  id: id(),
  productId: ref(),
  quantity: positive(18, 6),
  scrapPercent: z.preprocess(
    (v) => (v === '' || v == null ? '0' : v),
    decimal(5, 2).refine((v) => compareDecimal(v, '100') <= 0, 'range'),
  ),
  operationId: optionalRef(),
  remark: optionalText(500),
});

export const bomSchema = z
  .object({
    productId: ref(),
    outputQty: positive(18, 4),
    remark: optionalText(1000),
    lines: z.array(bomLine).max(300, 'range').default([]),
    operations: z.array(bomOperation).max(100, 'range').default([]),
  })
  .superRefine((v, ctx) => {
    const fail = (message: string, ...path: (string | number)[]) => ctx.addIssue({ code: 'custom', message, path });
    const operations = new Set<string>();
    v.operations.forEach((o, i) => {
      if (operations.has(o.id)) fail('duplicate', 'operations', i, 'id');
      operations.add(o.id);
    });
    const ids = new Set<string>();
    const used = new Set<string>();
    v.lines.forEach((l, i) => {
      if (ids.has(l.id)) fail('duplicate', 'lines', i, 'id');
      ids.add(l.id);
      if (l.operationId && !operations.has(l.operationId)) fail('reference', 'lines', i, 'operationId');
      if (l.productId === v.productId) fail('bomCycle', 'lines', i, 'productId');
      const key = `${l.productId} ${l.operationId}`;
      if (used.has(key)) fail('bomLineDuplicate', 'lines', i, 'productId');
      used.add(key);
    });
  });

export const bomFeesSchema = z.object({
  fees: z
    .array(
      z
        .object({
          id: id(),
          unitFee: optionalDecimal(18, 6),
          currencyCode: currencyCode().nullish().transform((v) => v ?? null),
        })
        .refine((v) => v.unitFee === null || v.currencyCode !== null, { path: ['currencyCode'], error: 'required' })
        // 没有金额就不留币种
        .transform((v) => ({ ...v, currencyCode: v.unitFee === null ? null : v.currencyCode })),
    )
    .max(100, 'range'),
});

/** 批量换料:从用到旧料的生效 BOM 各复制一份草稿,把旧料换成新料。draftId 由前端生成,重复提交不会多建 */
export const bomReplaceSchema = z
  .object({
    fromId: ref(),
    toId: ref(),
    /** 新用量 = 原用量 × 倍数 */
    ratio: positive(12, 6).default('1'),
    boms: z.array(z.object({ id: id(), draftId: id() })).min(1, 'required').max(100, 'range'),
  })
  .refine((v) => v.fromId !== v.toId, { path: ['toId'], error: 'bomSameMaterial' });

/** 替代料:缺料时用 substituteId 顶上,用量 = 原用量 × 倍数 */
export const substituteSchema = z.object({ id: id(), substituteId: ref(), ratio: positive(12, 6), note: optionalText(500) });

/** 每张 BOM 各自成功或失败,error 是错误代码 */
export interface BomReplaceResult {
  id: string;
  draftId: string | null;
  error: string | null;
}

const SCALE = 6;

/** 需求量 = 要做的数量 ÷ 每批产量 × 用量 × (1 + 损耗率),按单位的小数位向上取整。全程用整数,没有误差 */
export function requiredQuantity(p: {
  make: string;
  outputQty: string;
  quantity: string;
  scrapPercent: string;
  decimals: number;
}) {
  const numerator =
    toInteger(p.make, SCALE) *
    toInteger(p.quantity, SCALE) *
    (toInteger('100', 2) + toInteger(p.scrapPercent, 2)) *
    10n ** BigInt(p.decimals);
  const denominator = toInteger(p.outputQty, SCALE) * 10n ** BigInt(SCALE) * toInteger('100', 2);
  return fromInteger((numerator + denominator - 1n) / denominator, p.decimals);
}

/** 结果可以是负数,前面带负号 */
export const subtractDecimal = (a: string, b: string) => {
  const difference = toInteger(a, SCALE) - toInteger(b, SCALE);
  return difference < 0n ? `-${fromInteger(-difference, SCALE)}` : fromInteger(difference, SCALE);
};
export const addDecimal = (a: string, b: string) => fromInteger(toInteger(a, SCALE) + toInteger(b, SCALE), SCALE);

export interface BomProduct {
  id: string;
  code: string;
  nameZh: string;
  nameEn: string;
  spec: string;
  type: string;
  unitCode: string;
  active: boolean;
}

/** 用料展开的一行 */
export interface BomNode {
  /** 从顶层到这一行的路径,在整棵树里唯一 */
  key: string;
  product: BomProduct;
  required: string;
  unitCode: string;
  scrapPercent: string;
  operationName: string;
  /** 往下展开用的是哪个版本;没有再往下一层时为空 */
  revision: number | null;
  /** 半成品但没有生效的 BOM,算不到原料 */
  missingBom: boolean;
  children?: BomNode[];
}
export interface BomTotal {
  product: BomProduct;
  required: string;
  /** 仓库里没有留给订单的合格品和采购在途。没有查看库存的权限时没有 */
  available?: string;
  incoming?: string;
  /** 减去库存还差多少,够用是 0 */
  short?: string;
  /** 缺料时可以用的替代料。required 是补上全部缺口要用多少 */
  substitutes?: { product: BomProduct; required: string; available: string }[];
  unitCode: string;
  missingBom: boolean;
}
export interface BomExplosion {
  tree: BomNode[];
  totals: BomTotal[];
}

/** 按 BOM 估算的单位成本,本位币。missing 或 missingRates 不为空时,cost 是偏低的 */
export interface BomCost {
  revision: number;
  unitCode: string;
  baseCurrencyCode: string;
  cost: string;
  lines: { product: BomProduct; quantity: string; unitCode: string; unitCost: string | null; amount: string; fromBom: boolean }[];
  operations: { id: string; name: string; amount: string | null }[];
  /** 没有参考成本的料 */
  missing: BomProduct[];
  missingRates: string[];
  /** 没填加工费的工序。自己做的可以不填,所以只提醒 */
  noFee: string[];
}
