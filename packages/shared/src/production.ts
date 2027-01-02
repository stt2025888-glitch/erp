import { z } from 'zod';
import { OPERATION_TYPES } from './bom.js';
import { day, decimal, id, int, isZero, optionalDecimal, optionalRef, optionalText, ref, text } from './fields.js';
import { batchNo, positiveQuantity, serialNos } from './stock.js';

// 生产单、报工、领料和完工的字段,规则见 docs/production.md

export const PRODUCTION_STATUSES = ['DRAFT', 'EFFECTIVE', 'DONE', 'VOID'] as const;
/** 下达、退回草稿、完成、重新打开、作废 */
export const PRODUCTION_ACTIONS = ['RELEASE', 'WITHDRAW', 'COMPLETE', 'REOPEN', 'VOID'] as const;
export type ProductionStatus = (typeof PRODUCTION_STATUSES)[number];
export type ProductionAction = (typeof PRODUCTION_ACTIONS)[number];

const blankDay = () => z.preprocess((v) => v || null, day().nullable());

const material = z.object({
  id: id(),
  productId: ref(),
  /** 整张生产单一共要多少 */
  required: positiveQuantity(),
  operationId: optionalRef(),
  remark: optionalText(200),
});
const operation = z
  .object({
    id: id(),
    name: text(100),
    type: z.enum(OPERATION_TYPES, { error: 'required' }),
    supplierId: optionalRef(),
    dueDate: blankDay(),
    remark: optionalText(500),
    /** 从 BOM 的哪道工序抄来的,加工费跟着它走 */
    bomOperationId: optionalRef(),
  })
  .transform((v) => ({ ...v, supplierId: v.type === 'OUTSOURCED' ? v.supplierId : null }));

export const productionSchema = z
  .object({
    date: day(),
    dueDate: blankDay(),
    productId: ref(),
    quantity: positiveQuantity(),
    salesLineId: optionalRef(),
    bomId: optionalRef(),
    remark: optionalText(1000),
    materials: z.array(material).max(300, 'range').default([]),
    operations: z.array(operation).max(100, 'range').default([]),
  })
  .superRefine((v, ctx) => {
    const fail = (message: string, ...path: (string | number)[]) => ctx.addIssue({ code: 'custom', message, path });
    if (v.dueDate && v.dueDate < v.date) fail('beforeDate', 'dueDate');
    const operations = new Set<string>();
    v.operations.forEach((o, i) => {
      if (operations.has(o.id)) fail('duplicate', 'operations', i, 'id');
      operations.add(o.id);
    });
    const ids = new Set<string>();
    const used = new Set<string>();
    v.materials.forEach((m, i) => {
      if (ids.has(m.id)) fail('duplicate', 'materials', i, 'id');
      ids.add(m.id);
      if (m.productId === v.productId) fail('bomCycle', 'materials', i, 'productId');
      if (m.operationId && !operations.has(m.operationId)) fail('reference', 'materials', i, 'operationId');
      const key = `${m.productId} ${m.operationId}`;
      if (used.has(key)) fail('bomLineDuplicate', 'materials', i, 'productId');
      used.add(key);
    });
  });
export type ProductionInput = z.output<typeof productionSchema>;

export const REPORT_KINDS = ['REPORT', 'SEND', 'RECEIVE'] as const;
export type ReportKind = (typeof REPORT_KINDS)[number];
const zeroIfBlank = z.preprocess((v) => (v === '' || v == null ? '0' : v), decimal(18, 4));

export const reportSchema = z
  .object({
    id: id(),
    operationId: ref(),
    kind: z.enum(REPORT_KINDS, { error: 'required' }),
    date: day(),
    /** 合格的数量;发给加工厂时是发出的数量 */
    quantity: zeroIfBlank,
    scrap: zeroIfBlank,
    worker: optionalText(100),
    /** 实际用了多少工时,几个人加起来 */
    hours: optionalDecimal(8, 2).refine((v) => v === null || !isZero(v), 'positive'),
    remark: optionalText(500),
  })
  .superRefine((v, ctx) => {
    if (isZero(v.quantity) && isZero(v.scrap)) ctx.addIssue({ code: 'custom', message: 'required', path: ['quantity'] });
    if (v.kind === 'SEND' && !isZero(v.scrap)) ctx.addIssue({ code: 'custom', message: 'invalid', path: ['scrap'] });
  });

// ───────────── 排程 ─────────────

/** 急单、普通、可以等 */
export const PRIORITIES = [1, 0, -1] as const;
const operationTime = z.object({
  operationId: ref(),
  workCenterId: optionalRef(),
  /** 每件要几分钟(一个人做) */
  unitMinutes: optionalDecimal(12, 4).refine((v) => v === null || !isZero(v), 'positive'),
  /** 换模、调机等每批一次的时间 */
  setupMinutes: z.preprocess((v) => (v === '' || v == null ? '0' : v), decimal(10, 2)),
  /** 外加工从发出到收回要几天 */
  outsideDays: int(0, 365).nullish().transform((v) => v ?? null),
});
export type OperationTime = z.output<typeof operationTime>;
const once = (rows: { operationId: string }[]) => new Set(rows.map((r) => r.operationId)).size === rows.length;
export const productTimeSchema = z.object({ operations: z.array(operationTime).max(100, 'range').refine(once, 'duplicate') });
export const scheduleSchema = z.object({
  priority: z.union(PRIORITIES.map((p) => z.literal(p)), { error: 'required' }),
  operations: z
    .array(operationTime.extend({ notBefore: blankDay() }))
    .max(100, 'range')
    .refine(once, 'duplicate'),
  /** 顺便存成这个产品的标准工时 */
  asStandard: z.boolean().default(false),
});
export type ScheduledOperation = z.output<typeof scheduleSchema>['operations'][number];
export const hourlyRateSchema = z.object({ hourlyRate: decimal(18, 4) });

const stockLine = z
  .object({ locationId: ref(), batchNo: batchNo(), serials: serialNos(), quantity: optionalDecimal(18, 4) })
  .superRefine((l, ctx) => {
    if (l.serials.length > 0) return;
    if (l.quantity === null) ctx.addIssue({ code: 'custom', message: 'required', path: ['quantity'] });
    else if (isZero(l.quantity)) ctx.addIssue({ code: 'custom', message: 'positive', path: ['quantity'] });
  });

/** 领料和退料 */
export const issueSchema = z.object({
  id: id(),
  date: day(),
  remark: optionalText(500),
  lines: z.array(z.intersection(z.object({ materialId: ref() }), stockLine)).min(1, 'stockNoLines').max(300, 'range'),
});

/** 完工入库 */
export const finishSchema = z.object({
  id: id(),
  date: day(),
  /** 先标为待检,检验合格后才能出货 */
  inspect: z.boolean().default(false),
  remark: optionalText(500),
  lines: z.array(stockLine).min(1, 'stockNoLines').max(100, 'range'),
});
