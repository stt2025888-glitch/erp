import { Body, Controller, Get, HttpCode, Injectable, Param, Patch, Post, Query } from '@nestjs/common';
import {
  BOM_PRODUCT_TYPES,
  can,
  decimal,
  hasScale,
  id as idField,
  isZero,
  optionalText,
  PRODUCTION_ACTIONS,
  PRODUCTION_STATUSES,
  productionSchema,
  requiredQuantity,
  type ProductionAction,
  type ProductionInput,
} from '@erp/shared';
import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import { diff, toAuditEntry, writeAudit, type Actor } from '../audit.js';
import { CurrentActor, Need } from '../auth/auth.guard.js';
import { Db, type Tx } from '../db.js';
import { D, dayOf, money4, sum, toDate } from '../decimal.js';
import { AppError, conflict, fieldError, isUniqueViolation, notFound, parse } from '../errors.js';
import type { Prisma } from '../generated/prisma/client.js';
import { nextCode } from '../numbering.js';
import { NeedsService } from '../purchase/needs.js';
import { findRate } from '../rates.js';
import { orderDemand } from '../sales/follow.js';
import { lockStock, postStock, reverseStock, stockTotals } from '../stock/ledger.js';
import { auditStock, productOption } from '../stock/stock.js';
import { countOperations, finishedByOrder, issuedByMaterial } from './progress.js';
import { hourlyRates, laborPerUnit, timesOf } from './times.js';

// 生产单。规则见 docs/production.md。报工、领料和完工在 floor.ts

const versionInput = z.object({ version: z.number().int().min(1) });
const newIdInput = z.object({ id: idField() });
const statusInput = versionInput.extend({ action: z.enum(PRODUCTION_ACTIONS), note: optionalText(500) });
const listQuery = z.object({
  page: z.coerce.number().int().min(1).max(1_000_000).default(1),
  pageSize: z.coerce.number().int().min(1).max(100).default(20),
  q: z.string().trim().max(100).default(''),
  /** OPEN 是草稿和生产中;LATE 是过了交期还没做完的 */
  status: z.enum([...PRODUCTION_STATUSES, 'LATE', 'all']).optional(),
  productId: idField().optional(),
});
const optionQuery = z.object({ q: z.string().trim().max(100).default(''), id: idField().optional() });
const planQuery = z.object({ quantity: decimal(18, 4).refine((v) => !isZero(v), 'positive') });

export const fullOrder = {
  materials: { orderBy: { position: 'asc' }, include: { product: { select: productOption } } },
  operations: { orderBy: { position: 'asc' }, include: { expenses: { where: { status: 'VALID' }, select: { baseAmount: true } } } },
  reports: { orderBy: [{ date: 'asc' }, { createdAt: 'asc' }] },
  product: { select: productOption },
} as const satisfies Prisma.ProductionOrderInclude;
export type FullOrder = Prisma.ProductionOrderGetPayload<{ include: typeof fullOrder }>;

export const orderLabel = (o: { code: string; productCode: string; nameZh: string }) => `${o.code} ${o.productCode} ${o.nameZh}`;

const describe = (o: FullOrder) => ({
  productId: `${o.productCode} ${o.nameZh}`,
  makeQuantity: `${o.quantity.toFixed()} ${o.unitCode}`,
  date: dayOf(o.date),
  dueDate: dayOf(o.dueDate),
  salesLineId: o.salesOrderCode,
  revision: o.bomRevision,
  remark: o.remark,
  lines: o.materials.map((m) => {
    const operation = o.operations.find((x) => x.id === m.operationId);
    return [`${m.productCode} ${m.nameZh} × ${m.required.toFixed()} ${m.unitCode}`, operation && `@${operation.name}`, m.remark && `(${m.remark})`]
      .filter(Boolean)
      .join(' ');
  }),
  operations: o.operations.map((x) => ({ name: `${x.position}. ${x.name}`, type: x.type, supplier: x.supplierName, dueDate: dayOf(x.dueDate) ?? '', remark: x.remark })),
});

@Injectable()
export class ProductionService {
  constructor(private readonly db: Db) {}

  async list(query: unknown) {
    const { page, pageSize, q, status, productId } = parse(listQuery, query);
    const contains = { contains: q, mode: 'insensitive' as const };
    const today = toDate(new Date().toISOString().slice(0, 10));
    const where: Prisma.ProductionOrderWhereInput = {
      productId,
      ...(status === undefined
        ? { status: { in: ['DRAFT', 'EFFECTIVE'] } }
        : status === 'LATE'
          ? { status: 'EFFECTIVE', dueDate: { lt: today } }
          : status !== 'all' && { status }),
      ...(q && {
        OR: [
          { code: contains },
          { productCode: contains },
          { nameZh: contains },
          { nameEn: contains },
          { salesOrderCode: contains },
          { operations: { some: { OR: [{ name: contains }, { supplierName: contains }] } } },
        ],
      }),
    };
    const open = status === undefined || status === 'EFFECTIVE' || status === 'LATE';
    const [rows, total] = await Promise.all([
      this.db.productionOrder.findMany({
        where,
        include: { operations: { select: { id: true, name: true, type: true }, orderBy: { position: 'asc' } }, reports: true, product: { select: { type: true } } },
        orderBy: open ? [{ dueDate: { sort: 'asc', nulls: 'last' } }, { code: 'asc' }] : [{ date: 'desc' }, { code: 'desc' }],
        skip: (page - 1) * pageSize,
        take: pageSize,
      }),
      this.db.productionOrder.count({ where }),
    ]);
    const finished = await finishedByOrder(this.db, rows.map((r) => r.id));
    return {
      items: rows.map((r) => {
        const counts = countOperations(r.quantity, r.operations, r.reports);
        // 现在做到哪道工序:第一道还没做够数量的
        const current = r.operations.find((o) => counts.get(o.id)!.good.lessThan(r.quantity));
        return {
          id: r.id,
          code: r.code,
          status: r.status,
          date: dayOf(r.date),
          dueDate: dayOf(r.dueDate),
          productCode: r.productCode,
          type: r.product.type,
          nameZh: r.nameZh,
          nameEn: r.nameEn,
          spec: r.spec,
          unitCode: r.unitCode,
          quantity: r.quantity.toFixed(),
          finished: (finished.get(r.id) ?? new D(0)).toFixed(),
          salesOrderCode: r.salesOrderCode,
          current: r.status === 'EFFECTIVE' && current ? { name: current.name, type: current.type, good: counts.get(current.id)!.good.toFixed() } : null,
        };
      }),
      total,
    };
  }

  async get(actor: Actor, id: string) {
    return this.serialize(actor, await this.find(this.db, id));
  }

  async history(id: string) {
    await this.find(this.db, id);
    const rows = await this.db.auditLog.findMany({ where: { entity: 'production-orders', entityId: id }, orderBy: { id: 'desc' }, take: 200 });
    return rows.map(toAuditEntry);
  }

  /** 成本:用了多少料、多少加工费、已经算进入库产品多少 */
  async cost(id: string) {
    const order = await this.find(this.db, id);
    const { material, fee, absorbed } = await costOf(this.db, order);
    const issued = await issuedByMaterial(this.db, order.materials.map((m) => m.id));
    const counts = countOperations(order.quantity, order.operations, order.reports);
    const finished = (await finishedByOrder(this.db, [id])).get(id) ?? new D(0);
    const total = material.plus(fee);
    return {
      currencyCode: (await this.db.company.findUniqueOrThrow({ where: { id: 1 } })).baseCurrencyCode,
      material: material.toFixed(2),
      fee: fee.toFixed(2),
      total: total.toFixed(2),
      absorbed: absorbed.toFixed(2),
      left: total.minus(absorbed).toFixed(2),
      finished: finished.toFixed(),
      unitCost: finished.isZero() ? null : absorbed.div(finished).toFixed(4),
      materials: order.materials.map((m) => {
        const i = issued.get(m.id);
        return { id: m.id, productCode: m.productCode, nameZh: m.nameZh, nameEn: m.nameEn, unitCode: m.unitCode, quantity: i?.quantity.toFixed() ?? '0', amount: i?.amount.toFixed(2) ?? '0' };
      }),
      operations: order.operations.map((o) => ({
        id: o.id,
        name: o.name,
        type: o.type,
        supplierName: o.supplierName,
        good: counts.get(o.id)!.good.toFixed(),
        unitFee: o.unitFee?.toFixed() ?? null,
        currencyCode: o.currencyCode,
        amount: feeOf(o, counts.get(o.id)!.good).toFixed(2),
        /** 已经收到加工费账单,用实际金额 */
        actual: o.expenses.length > 0,
      })),
    };
  }

  // ───────────── 填单时的选项 ─────────────

  /** 可以做的产品:成品和半成品 */
  async products(query: unknown, makeable: boolean) {
    const { q, id } = parse(optionQuery, query);
    const contains = { contains: q, mode: 'insensitive' as const };
    return this.db.product.findMany({
      where: id
        ? { id }
        : { active: true, ...(makeable && { type: { in: [...BOM_PRODUCT_TYPES] } }), OR: [{ code: contains }, { nameZh: contains }, { nameEn: contains }, { spec: contains }] },
      select: productOption,
      orderBy: { code: 'asc' },
      take: 30,
    });
  }

  async suppliers(query: unknown) {
    const { q, id } = parse(optionQuery, query);
    const contains = { contains: q, mode: 'insensitive' as const };
    return this.db.supplier.findMany({
      where: id ? { id } : { active: true, isSubcontract: true, OR: [{ code: contains }, { name: contains }, { shortName: contains }] },
      select: { id: true, code: true, name: true, active: true },
      orderBy: { code: 'asc' },
      take: 30,
    });
  }

  /** 选好产品和数量后,按生效的 BOM 算出用料和工序,并列出还缺这个产品的订单 */
  async plan(productId: string, query: unknown) {
    const { quantity } = parse(planQuery, query);
    if (!idField().safeParse(productId).success) throw notFound();
    const bom = await this.db.bom.findFirst({
      where: { productId, status: 'ACTIVE' },
      include: {
        lines: { orderBy: { position: 'asc' }, include: { product: { select: { unit: { select: { decimals: true } } } } } },
        operations: { orderBy: { position: 'asc' } },
      },
    });
    const operations = (bom?.operations ?? []).map((o) => ({
      id: randomUUID() as string,
      name: o.name,
      type: o.type,
      supplierId: o.supplierId,
      dueDate: null,
      remark: o.remark,
      bomOperationId: o.id,
    }));
    return {
      bomId: bom?.id ?? null,
      revision: bom?.revision ?? null,
      operations,
      materials: (bom?.lines ?? []).map((l) => ({
        id: randomUUID() as string,
        productId: l.productId,
        required: requiredQuantity({
          make: quantity,
          outputQty: bom!.outputQty.toFixed(),
          quantity: l.quantity.toFixed(),
          scrapPercent: l.scrapPercent.toFixed(),
          decimals: l.product.unit.decimals,
        }),
        operationId: operations.find((o) => o.bomOperationId === l.operationId)?.id ?? null,
        remark: l.remark,
      })),
    };
  }

  /** 哪些订单还要这个产品。只给单号、交期和数量,不带客户和价格 */
  async demands(productId: string) {
    if (!idField().safeParse(productId).success) throw notFound();
    const lines = await this.db.salesLine.findMany({
      where: { productId, document: { kind: 'ORDER', status: 'EFFECTIVE' } },
      select: { id: true, documentId: true, deliveryDate: true, document: { select: { code: true, deliveryDate: true } } },
      orderBy: { document: { deliveryDate: 'asc' } },
      take: 100,
    });
    const items = [];
    for (const l of lines) {
      const [demand] = await orderDemand(this.db, l.documentId, [l.id]);
      if (demand && demand.remaining !== '0') items.push({ id: l.id, code: l.document.code, deliveryDate: dayOf(l.deliveryDate ?? l.document.deliveryDate), remaining: demand.remaining, unitCode: demand.unitCode });
    }
    return items.sort((a, b) => ((a.deliveryDate ?? '9') < (b.deliveryDate ?? '9') ? -1 : 1));
  }

  // ───────────── 新建、修改、改状态 ─────────────

  async create(actor: Actor, body: unknown) {
    const { id } = parse(newIdInput, body);
    const input = parse(productionSchema, body);
    const existing = async () => {
      const row = await this.db.productionOrder.findUnique({ where: { id }, include: fullOrder });
      if (row && row.createdById !== actor.id) throw conflict();
      return row;
    };
    const created = await existing();
    if (created) return this.serialize(actor, created);
    try {
      await this.db.$transaction(async (tx) => {
        const { order, materials, operations } = await this.resolve(tx, input);
        const code = await nextCode(tx, 'MO', input.date);
        await tx.productionOrder.create({ data: { ...order, id, code, createdById: actor.id, createdByName: actor.name } });
        await tx.productionOperation.createMany({ data: operations.map((o) => ({ ...o, orderId: id })) });
        await tx.productionMaterial.createMany({ data: materials.map((m) => ({ ...m, orderId: id })) });
        const row = await this.find(tx, id);
        await writeAudit(tx, actor, { entity: 'production-orders', entityId: id, label: orderLabel(row), action: 'CREATE', changes: diff(null, describe(row)) });
      });
    } catch (e) {
      if (!isUniqueViolation(e) || !(await existing())) throw e;
    }
    return this.get(actor, id);
  }

  async update(actor: Actor, id: string, body: unknown) {
    const { version } = parse(versionInput, body);
    const input = parse(productionSchema, body);
    await this.db.$transaction(async (tx) => {
      const before = await this.lock(tx, id);
      if (before.status !== 'DRAFT') throw new AppError(422, 'salesStatus');
      if (before.version !== version) throw conflict();
      const { order, materials, operations } = await this.resolve(tx, input);
      await tx.productionMaterial.deleteMany({ where: { orderId: id } });
      await tx.productionOperation.deleteMany({ where: { orderId: id } });
      await tx.productionOrder.update({ where: { id }, data: { ...order, version: { increment: 1 } } });
      await tx.productionOperation.createMany({ data: operations.map((o) => ({ ...o, orderId: id })) });
      await tx.productionMaterial.createMany({ data: materials.map((m) => ({ ...m, orderId: id })) });
      const row = await this.find(tx, id);
      const changes = diff(describe(before), describe(row));
      if (Object.keys(changes).length) await writeAudit(tx, actor, { entity: 'production-orders', entityId: id, label: orderLabel(row), action: 'UPDATE', changes });
    });
    return this.get(actor, id);
  }

  async setStatus(actor: Actor, id: string, body: unknown) {
    const { version, action, note } = parse(statusInput, body);
    await this.db.$transaction(async (tx) => {
      const order = await this.lock(tx, id);
      const next = { RELEASE: 'EFFECTIVE', WITHDRAW: 'DRAFT', COMPLETE: 'DONE', REOPEN: 'EFFECTIVE', VOID: 'VOID' }[action];
      const from = { RELEASE: 'DRAFT', WITHDRAW: 'EFFECTIVE', COMPLETE: 'EFFECTIVE', REOPEN: 'DONE', VOID: 'DRAFT' }[action];
      if (order.status === next && order.version === version + 1) return; // 重复点击
      if (order.status !== from) throw new AppError(422, 'salesStatus');
      if (order.version !== version) throw conflict();
      if (action !== 'RELEASE' && action !== 'COMPLETE' && !note) throw fieldError('note', 'required');
      const today = new Date().toISOString().slice(0, 10);
      await this.before(tx, actor, order, action, today, note);
      await tx.productionOrder.update({
        where: { id },
        data: { status: next, statusNote: note, finishedOn: next === 'DONE' ? toDate(today) : null, version: { increment: 1 } },
      });
      await writeAudit(tx, actor, {
        entity: 'production-orders',
        entityId: id,
        label: orderLabel(order),
        action: action === 'VOID' ? 'VOID' : action,
        changes: note ? { note: [null, note] } : {},
      });
    });
    return this.get(actor, id);
  }

  // ───────────── 内部 ─────────────

  /** 改状态前的检查和跟着要做的事 */
  private async before(tx: Tx, actor: Actor, order: FullOrder, action: ProductionAction, today: string, note: string) {
    if (action === 'RELEASE') {
      // 用料、产品和加工厂可能在草稿期间停用了
      const input = this.inputOf(order);
      await this.resolve(tx, input);
      if (order.materials.length === 0 && order.operations.length === 0) throw new AppError(422, 'productionEmpty');
      const company = await tx.company.findUniqueOrThrow({ where: { id: 1 } });
      const fees = await tx.bomOperation.findMany({ where: { bomId: order.bomId ?? undefined, id: { in: order.operations.flatMap((o) => o.bomOperationId ?? []) } } });
      const time = await tx.productTime.findUnique({ where: { productId: order.productId } });
      const own = await tx.productionSchedule.findUnique({ where: { orderId: order.id } });
      const times = timesOf(order, own?.operations, time?.operations);
      const rates = await hourlyRates(tx);
      for (const o of order.operations) {
        const fee = order.bomId ? fees.find((f) => f.id === o.bomOperationId) : undefined;
        // 自己做的工序没有写加工费,就按工时和工作中心每小时的成本算
        const labor = o.type === 'INHOUSE' && !fee?.unitFee ? laborPerUnit(times.get(o.id), rates, new D(order.quantity)) : null;
        if (labor) {
          await tx.productionOperation.update({ where: { id: o.id }, data: { unitFee: labor, currencyCode: company.baseCurrencyCode, rate: '1' } });
          continue;
        }
        const rate = fee?.currencyCode ? (await findRate(tx, fee.currencyCode, company.baseCurrencyCode, dayOf(order.date)!)).rate : null;
        if (fee?.unitFee && !fee.unitFee.isZero() && rate === null) throw new AppError(422, 'rateMissing');
        await tx.productionOperation.update({ where: { id: o.id }, data: { unitFee: fee?.unitFee ?? null, currencyCode: fee?.currencyCode ?? null, rate } });
      }
      return;
    }
    if (action === 'WITHDRAW') {
      const started =
        order.reports.some((r) => r.status === 'VALID') ||
        (await tx.stockDocument.count({ where: { sourceId: order.id, reversalOfId: null, reversedBy: null } })) > 0 ||
        order.operations.some((o) => o.expenses.length > 0);
      if (started) throw new AppError(422, 'productionStarted');
      return;
    }
    if (action === 'COMPLETE') {
      const counts = countOperations(order.quantity, order.operations, order.reports);
      const outside = order.operations.some((o) => o.type === 'OUTSOURCED' && counts.get(o.id)!.sent.greaterThan(counts.get(o.id)!.good.plus(counts.get(o.id)!.scrap)));
      if (outside) throw new AppError(422, 'productionOutside');
      const finished = (await finishedByOrder(tx, [order.id])).get(order.id) ?? new D(0);
      if (finished.isZero()) throw new AppError(422, 'productionNothing');
      await this.settle(tx, actor, order, finished, today);
      return;
    }
    if (action === 'REOPEN') {
      const adjusted = await tx.stockDocument.findMany({ where: { sourceId: order.id, kind: 'REVALUE', reversalOfId: null, reversedBy: null } });
      for (const doc of adjusted) {
        const back = await reverseStock(tx, actor, doc.id, { id: randomUUID(), date: today, reason: note });
        await auditStock(tx, actor, back.id, back.code, 'CREATE', note, true);
      }
    }
  }

  /** 完成时,实际用掉的料和加工费跟已经算进产品的有差额,就调整产品的库存成本。已经出掉的那部分不调 */
  private async settle(tx: Tx, actor: Actor, order: FullOrder, finished: D, date: string) {
    const { material, fee, absorbed } = await costOf(tx, order);
    await lockStock(tx, [order.productId]);
    const value = await tx.stockValue.findUnique({ where: { productId: order.productId } });
    const inStock = new D(value?.quantity ?? 0);
    const share = D.min(inStock.div(finished), 1);
    const amount = D.max(money4(material.plus(fee).minus(absorbed).times(share)), new D(value?.amount ?? 0).negated());
    if (inStock.isZero() || amount.isZero()) return;
    const posted = await postStock(
      tx,
      actor,
      { id: randomUUID(), kind: 'REVALUE', date, sourceId: order.id, sourceCode: order.code },
      [{ path: 'lines.0', productId: order.productId, locationId: null, quantity: '0', amount, refId: order.id }],
    );
    await auditStock(tx, actor, posted.id, posted.code, 'CREATE', order.code, true);
  }

  private inputOf(o: FullOrder): ProductionInput {
    return {
      date: dayOf(o.date)!,
      dueDate: dayOf(o.dueDate),
      productId: o.productId,
      quantity: o.quantity.toFixed(),
      salesLineId: o.salesLineId,
      bomId: o.bomId,
      remark: o.remark,
      materials: o.materials.map((m) => ({ id: m.id, productId: m.productId, required: m.required.toFixed(), operationId: m.operationId, remark: m.remark })),
      operations: o.operations.map((x) => ({
        id: x.id, name: x.name, type: x.type as 'INHOUSE' | 'OUTSOURCED', supplierId: x.supplierId, dueDate: dayOf(x.dueDate), remark: x.remark, bomOperationId: x.bomOperationId,
      })),
    };
  }

  /** 检查引用的资料,并抄下名称 */
  private async resolve(tx: Tx, input: ProductionInput) {
    const ids = [...new Set([input.productId, ...input.materials.map((m) => m.productId)])];
    // 挡住同时改单位
    await tx.$queryRaw`SELECT id FROM "Product" WHERE id = ANY(${ids.sort()}::uuid[]) ORDER BY id FOR SHARE`;
    const products = new Map((await tx.product.findMany({ where: { id: { in: ids } }, include: { unit: true } })).map((p) => [p.id, p]));
    const copy = (productId: string, quantity: string, path: string, field: string) => {
      const p = products.get(productId);
      if (!p) throw fieldError(`${path}productId`, 'reference');
      if (!p.active) throw fieldError(`${path}productId`, 'referenceInactive');
      if (!hasScale(quantity, p.unit.decimals)) throw fieldError(`${path}${field}`, 'scale');
      return { productId, productCode: p.code, nameZh: p.nameZh, nameEn: p.nameEn, spec: p.spec, unitCode: p.unitCode };
    };
    const product = copy(input.productId, input.quantity, '', 'quantity');
    if (!(BOM_PRODUCT_TYPES as readonly string[]).includes(products.get(input.productId)!.type)) throw fieldError('productId', 'reference');
    const line = input.salesLineId
      ? await tx.salesLine.findFirst({ where: { id: input.salesLineId, productId: input.productId, document: { kind: 'ORDER', status: 'EFFECTIVE' } }, include: { document: { select: { code: true } } } })
      : null;
    if (input.salesLineId && !line) throw fieldError('salesLineId', 'reference');
    const bom = input.bomId ? await tx.bom.findFirst({ where: { id: input.bomId, productId: input.productId, status: { in: ['ACTIVE', 'RETIRED'] } } }) : null;
    if (input.bomId && !bom) throw fieldError('productId', 'reference');
    const suppliers = await tx.supplier.findMany({ where: { id: { in: input.operations.flatMap((o) => o.supplierId ?? []) } } });
    return {
      order: {
        ...product,
        date: toDate(input.date),
        dueDate: input.dueDate ? toDate(input.dueDate) : null,
        quantity: input.quantity,
        salesLineId: input.salesLineId,
        salesOrderCode: line?.document.code ?? '',
        bomId: bom?.id ?? null,
        bomRevision: bom?.revision ?? null,
        remark: input.remark,
      },
      materials: input.materials.map((m, i) => ({
        id: m.id, position: i + 1, ...copy(m.productId, m.required, `materials.${i}.`, 'required'), required: m.required, operationId: m.operationId, remark: m.remark,
      })),
      operations: input.operations.map((o, i) => {
        const supplier = suppliers.find((s) => s.id === o.supplierId);
        if (o.supplierId && !supplier) throw fieldError(`operations.${i}.supplierId`, 'reference');
        if (supplier && !supplier.active) throw fieldError(`operations.${i}.supplierId`, 'referenceInactive');
        if (supplier && !supplier.isSubcontract) throw fieldError(`operations.${i}.supplierId`, 'notSubcontractor');
        return { ...o, position: i + 1, supplierName: supplier?.name ?? '', dueDate: o.dueDate ? toDate(o.dueDate) : null };
      }),
    };
  }

  private async serialize(actor: Actor, o: FullOrder) {
    const showFee = can(actor.permissions, 'bom.cost');
    const counts = countOperations(o.quantity, o.operations, o.reports);
    const finished = (await finishedByOrder(this.db, [o.id])).get(o.id) ?? new D(0);
    const issued = await issuedByMaterial(this.db, o.materials.map((m) => m.id));
    const totals = await stockTotals(this.db, o.materials.map((m) => m.productId));
    const last = o.operations.at(-1);
    const ready = last ? D.min(counts.get(last.id)!.good, o.quantity) : new D(o.quantity);
    return {
      id: o.id,
      code: o.code,
      status: o.status,
      date: dayOf(o.date),
      dueDate: dayOf(o.dueDate),
      productId: o.productId,
      product: o.product,
      productCode: o.productCode,
      nameZh: o.nameZh,
      nameEn: o.nameEn,
      spec: o.spec,
      unitCode: o.unitCode,
      quantity: o.quantity.toFixed(),
      finished: finished.toFixed(),
      /** 现在最多还能完工入库多少 */
      finishable: D.max(ready.minus(finished), 0).toFixed(),
      salesLineId: o.salesLineId,
      salesOrderCode: o.salesOrderCode,
      bomId: o.bomId,
      bomRevision: o.bomRevision,
      remark: o.remark,
      statusNote: o.statusNote,
      finishedOn: dayOf(o.finishedOn),
      version: o.version,
      createdByName: o.createdByName,
      createdAt: o.createdAt,
      materials: o.materials.map((m) => {
        const done = issued.get(m.id)?.quantity ?? new D(0);
        const left = D.max(new D(m.required).minus(done), 0);
        const t = totals.get(m.productId);
        const available = D.max(t ? new D(t.usable).minus(t.reserved) : new D(0), 0);
        return {
          id: m.id,
          productId: m.productId,
          product: m.product,
          productCode: m.productCode,
          nameZh: m.nameZh,
          nameEn: m.nameEn,
          spec: m.spec,
          unitCode: m.unitCode,
          required: m.required.toFixed(),
          operationId: m.operationId,
          remark: m.remark,
          issued: done.toFixed(),
          left: left.toFixed(),
          available: available.toFixed(),
          shortage: D.max(left.minus(available), 0).toFixed(),
        };
      }),
      operations: o.operations.map((x) => {
        const c = counts.get(x.id)!;
        return {
          id: x.id,
          name: x.name,
          type: x.type,
          supplierId: x.supplierId,
          supplierName: x.supplierName,
          dueDate: dayOf(x.dueDate),
          remark: x.remark,
          bomOperationId: x.bomOperationId,
          sent: c.sent.toFixed(),
          good: c.good.toFixed(),
          scrap: c.scrap.toFixed(),
          open: D.max(c.open, 0).toFixed(),
          /** 还在加工厂的 */
          outside: c.sent.minus(c.good).minus(c.scrap).toFixed(),
          charged: x.expenses.length > 0,
          ...(showFee && { unitFee: x.unitFee?.toFixed() ?? null, currencyCode: x.currencyCode }),
        };
      }),
      reports: o.reports
        .map((r) => ({
          id: r.id,
          operationId: r.operationId,
          operation: o.operations.find((x) => x.id === r.operationId)!.name,
          kind: r.kind,
          date: dayOf(r.date),
          quantity: r.quantity.toFixed(),
          scrap: r.scrap.toFixed(),
          worker: r.worker,
          hours: r.hours?.toFixed() ?? null,
          remark: r.remark,
          status: r.status,
          createdByName: r.createdByName,
          voidReason: r.voidReason,
          voidedByName: r.voidedByName,
        }))
        .reverse(),
    };
  }

  private async find(client: Db | Tx, id: string): Promise<FullOrder> {
    if (!idField().safeParse(id).success) throw notFound();
    const row = await client.productionOrder.findUnique({ where: { id }, include: fullOrder });
    if (!row) throw notFound();
    return row;
  }

  async lock(tx: Tx, id: string): Promise<FullOrder> {
    if (!idField().safeParse(id).success) throw notFound();
    await tx.$queryRaw`SELECT id FROM "ProductionOrder" WHERE id = ${id}::uuid FOR UPDATE`;
    return this.find(tx, id);
  }
}

/** 一道工序的加工费,本位币。外加工收到账单后用实际金额 */
export function feeOf(o: FullOrder['operations'][number], good: D) {
  if (o.expenses.length) return sum(o.expenses.map((e) => new D(e.baseAmount)));
  return money4(new D(o.unitFee ?? 0).times(o.rate ?? 0).times(good));
}

/** 这张生产单实际花了多少料、多少加工费,已经算进入库产品多少 */
export async function costOf(client: Db | Tx, order: FullOrder) {
  const issued = await issuedByMaterial(client, order.materials.map((m) => m.id));
  const counts = countOperations(order.quantity, order.operations, order.reports);
  const rows = await client.stockMove.aggregate({ where: { refId: order.id, document: { kind: { in: ['FINISH', 'REVALUE'] }, sourceId: order.id } }, _sum: { amount: true } });
  return {
    issued,
    material: sum([...issued.values()].map((i) => i.amount)),
    fee: sum(order.operations.map((o) => feeOf(o, counts.get(o.id)!.good))),
    absorbed: new D(rows._sum.amount ?? 0),
  };
}

/** 要生产的:跟采购的缺料是同一个算法,去掉采购价 */
@Controller('production/needs')
export class ProductionNeedsController {
  constructor(private readonly needs: NeedsService) {}

  @Need('production.view')
  @Get()
  async list() {
    return (await this.needs.list()).map(({ last: _, ...n }) => n);
  }
}

@Controller('production/orders')
export class ProductionController {
  constructor(private readonly production: ProductionService) {}

  @Need('production.view')
  @Get()
  list(@Query() query: unknown) {
    return this.production.list(query);
  }

  @Need('production.edit')
  @Get('options/products')
  products(@Query() query: unknown) {
    return this.production.products(query, true);
  }

  @Need('production.edit')
  @Get('options/materials')
  materials(@Query() query: unknown) {
    return this.production.products(query, false);
  }

  @Need('production.edit')
  @Get('options/suppliers')
  suppliers(@Query() query: unknown) {
    return this.production.suppliers(query);
  }

  @Need('production.edit')
  @Get('options/plan/:productId')
  plan(@Param('productId') productId: string, @Query() query: unknown) {
    return this.production.plan(productId, query);
  }

  @Need('production.edit')
  @Get('options/demands/:productId')
  demands(@Param('productId') productId: string) {
    return this.production.demands(productId);
  }

  @Need('production.view')
  @Get(':id')
  get(@CurrentActor() actor: Actor, @Param('id') id: string) {
    return this.production.get(actor, id);
  }

  @Need('production.view')
  @Get(':id/history')
  history(@Param('id') id: string) {
    return this.production.history(id);
  }

  @Need('production.view', 'stock.cost', 'bom.cost')
  @Get(':id/cost')
  cost(@Param('id') id: string) {
    return this.production.cost(id);
  }

  @Need('production.edit')
  @Post()
  create(@CurrentActor() actor: Actor, @Body() body: unknown) {
    return this.production.create(actor, body);
  }

  @Need('production.edit')
  @Patch(':id')
  update(@CurrentActor() actor: Actor, @Param('id') id: string, @Body() body: unknown) {
    return this.production.update(actor, id, body);
  }

  @Need('production.edit')
  @Post(':id/status')
  @HttpCode(200)
  setStatus(@CurrentActor() actor: Actor, @Param('id') id: string, @Body() body: unknown) {
    return this.production.setStatus(actor, id, body);
  }
}
