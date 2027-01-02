import { Body, Controller, Get, HttpCode, Injectable, Param, Patch, Post, Query } from '@nestjs/common';
import {
  addDecimal,
  BOM_ACTIONS,
  BOM_PRODUCT_TYPES,
  BOM_STATUSES,
  bomFeesSchema,
  bomReplaceSchema,
  bomSchema,
  can,
  decimal,
  id as idField,
  isZero,
  requiredQuantity,
  type BomCost,
  type BomExplosion,
  type BomNode,
  type BomProduct,
  type BomReplaceResult,
  type BomTotal,
  type OperationTime,
} from '@erp/shared';
import { z } from 'zod';
import { diff, toAuditEntry, writeAudit, type Actor } from '../audit.js';
import { CurrentActor, Need } from '../auth/auth.guard.js';
import { incomingByProduct } from '../purchase/progress.js';
import { stockTotals } from '../stock/ledger.js';
import { substitutesOf } from './substitutes.js';
import { D } from '../decimal.js';
import { Db, type Tx } from '../db.js';
import { AppError, conflict, fieldError, notFound, parse } from '../errors.js';
import { hourlyRates, laborPerUnit } from '../production/times.js';
import { Prisma } from '../generated/prisma/client.js';

// 物料清单。业务规则见 docs/bom.md,字段和算法在 @erp/shared 的 bom.ts

export const BOM = 'boms';
/** 加工费的操作记录单独一类,没有 bom.cost 权限的人看不到 */
export const BOM_FEES = 'bom-fees';

const versionInput = z.object({ version: z.number().int().min(1) });
const newIdInput = z.object({ id: idField() });
const statusInput = versionInput.extend({ action: z.enum(BOM_ACTIONS) });
const listQuery = z.object({
  page: z.coerce.number().int().min(1).max(1_000_000).default(1),
  pageSize: z.coerce.number().int().min(1).max(100).default(20),
  q: z.string().trim().max(100).default(''),
  /** 默认只看草稿和生效的 */
  status: z.enum([...BOM_STATUSES, 'all']).optional(),
  /** 用到这种料的 BOM */
  componentId: idField().optional(),
  /** 做这个产品的 BOM */
  productId: idField().optional(),
});
const productQuery = z.object({
  q: z.string().trim().max(100).default(''),
  makeable: z.enum(['true', 'false']).default('false'),
  /** 只查这一个(停用的也返回),用来显示已选产品的名称 */
  id: idField().optional(),
});
const quantityQuery = z.object({ quantity: decimal(18, 4).refine((v) => !isZero(v), 'positive') });

const productFields = {
  id: true,
  code: true,
  nameZh: true,
  nameEn: true,
  spec: true,
  type: true,
  imageId: true,
  unitCode: true,
  active: true,
} as const;
const full = {
  product: { select: productFields },
  lines: { orderBy: { position: 'asc' }, include: { product: { select: productFields } } },
  operations: {
    orderBy: { position: 'asc' },
    include: { supplier: { select: { id: true, code: true, name: true, active: true } } },
  },
} as const satisfies Prisma.BomInclude;
type FullBom = Prisma.BomGetPayload<{ include: typeof full }>;
type BomInput = z.output<typeof bomSchema>;

/** 展开后超过这么多行就不再计算,避免一次请求拖慢整个系统 */
const MAX_NODES = 5000;

const label = (b: { product: { code: string; nameZh: string }; revision: number }) =>
  `${b.product.code} ${b.product.nameZh} V${b.revision}`;

/** 操作记录里写编号、名称和用量,不写内部 id */
const describe = (b: FullBom) => ({
  productId: `${b.product.code} ${b.product.nameZh}`,
  revision: b.revision,
  outputQty: `${b.outputQty.toFixed()} ${b.unitCode}`,
  remark: b.remark,
  lines: b.lines.map((l) => {
    const operation = b.operations.find((o) => o.id === l.operationId);
    return [
      `${l.product.code} ${l.product.nameZh} × ${l.quantity.toFixed()} ${l.unitCode}`,
      !l.scrapPercent.isZero() && `+${l.scrapPercent.toFixed()}%`,
      operation && `@${operation.name}`,
      l.remark && `(${l.remark})`,
    ]
      .filter(Boolean)
      .join(' ');
  }),
  operations: b.operations.map((o) => ({
    name: `${o.position}. ${o.name}`,
    type: o.type,
    supplier: o.supplier ? `${o.supplier.code} ${o.supplier.name}` : '',
    remark: o.remark,
  })),
});
const describeFees = (operations: FullBom['operations']) => ({
  fees: operations
    .filter((o) => o.unitFee !== null)
    .map((o) => `${o.position}. ${o.name}: ${o.unitFee!.toFixed()} ${o.currencyCode}`),
});

function serialize(b: FullBom, actor: Actor) {
  const showCost = can(actor.permissions, 'bom.cost');
  return {
    ...b,
    outputQty: b.outputQty.toFixed(),
    lines: b.lines.map(({ bomId: _, position: __, ...l }) => ({
      ...l,
      quantity: l.quantity.toFixed(),
      scrapPercent: l.scrapPercent.toFixed(),
    })),
    operations: b.operations.map(({ bomId: _, position: __, unitFee, currencyCode, ...o }) => ({
      ...o,
      ...(showCost && { unitFee: unitFee?.toFixed() ?? null, currencyCode }),
    })),
  };
}

@Injectable()
export class BomService {
  constructor(private readonly db: Db) {}

  async list(query: unknown) {
    const { page, pageSize, q, status, componentId, productId } = parse(listQuery, query);
    const contains = { contains: q, mode: 'insensitive' as const };
    const where: Prisma.BomWhereInput = {
      ...(status === undefined ? { status: { in: ['DRAFT', 'ACTIVE'] } } : status !== 'all' && { status }),
      productId,
      ...(componentId && { lines: { some: { productId: componentId } } }),
      ...(q && { product: { OR: [{ code: contains }, { nameZh: contains }, { nameEn: contains }, { spec: contains }] } }),
    };
    const [rows, total] = await Promise.all([
      this.db.bom.findMany({
        where,
        include: { product: { select: productFields }, _count: { select: { lines: true, operations: true } } },
        orderBy: [{ product: { code: 'asc' } }, { revision: 'desc' }],
        skip: (page - 1) * pageSize,
        take: pageSize,
      }),
      this.db.bom.count({ where }),
    ]);
    return { items: rows.map((b) => ({ ...b, outputQty: b.outputQty.toFixed() })), total };
  }

  async get(actor: Actor, id: string) {
    return serialize(await this.find(this.db, id), actor);
  }

  async history(actor: Actor, id: string) {
    await this.find(this.db, id);
    const entity = can(actor.permissions, 'bom.cost') ? { in: [BOM, BOM_FEES] } : BOM;
    const rows = await this.db.auditLog.findMany({
      where: { entity, entityId: id },
      orderBy: { id: 'desc' },
      take: 200,
    });
    return rows.map(toAuditEntry);
  }

  /** 选产品和加工厂用。单独提供,这样不需要另外给“产品”或“供应商”的查看权限 */
  products(query: unknown) {
    const { q, makeable, id } = parse(productQuery, query);
    if (id) return this.db.product.findMany({ where: { id }, select: productFields });
    const contains = { contains: q, mode: 'insensitive' as const };
    return this.db.product.findMany({
      where: {
        active: true,
        ...(makeable === 'true' && { type: { in: [...BOM_PRODUCT_TYPES] } }),
        ...(q && { OR: [{ code: contains }, { nameZh: contains }, { nameEn: contains }, { spec: contains }] }),
      },
      select: productFields,
      orderBy: { code: 'asc' },
      take: 30,
    });
  }

  suppliers() {
    return this.db.supplier.findMany({
      where: { isSubcontract: true },
      select: { id: true, code: true, name: true, active: true },
      orderBy: { code: 'asc' },
    });
  }

  async create(actor: Actor, body: unknown) {
    const { id } = parse(newIdInput, body);
    const input = parse(bomSchema, body);
    return this.db.$transaction(async (tx) => {
      const products = await this.lockProducts(tx, input);
      // 产品那一行已锁住,同一张表单重复提交时后到的会在这里看到先建好的
      const created = await this.alreadyCreated(tx, actor, id);
      if (created) return created;
      const { units, revision } = await this.prepareNew(tx, input.productId, products);
      await this.checkInput(tx, input, products, units, null);
      await tx.bom.create({
        data: {
          id,
          productId: input.productId,
          revision,
          outputQty: input.outputQty,
          unitCode: products.get(input.productId)!.unitCode,
          remark: input.remark,
          createdById: actor.id,
        },
      });
      await this.writeContent(tx, id, input, products, new Map());
      return this.audited(tx, actor, id, 'CREATE', null);
    });
  }

  /** 从任何一个没作废的版本复制出一份草稿,加工费一起复制 */
  async copy(actor: Actor, sourceId: string, body: unknown) {
    return this.copyAs(actor, sourceId, parse(newIdInput, body).id);
  }

  /** 批量换料。每张 BOM 一个事务:换不了的说明原因,不影响其他的 */
  async replace(actor: Actor, body: unknown): Promise<BomReplaceResult[]> {
    const { fromId, toId, ratio, boms } = parse(bomReplaceSchema, body);
    const results: BomReplaceResult[] = [];
    for (const { id, draftId } of boms) {
      try {
        await this.copyAs(actor, id, draftId, { fromId, toId, ratio });
        results.push({ id, draftId, error: null });
      } catch (e) {
        if (!(e instanceof AppError)) throw e;
        results.push({ id, draftId: null, error: e.fields?.[0]?.code ?? e.code });
      }
    }
    return results;
  }

  private async copyAs(actor: Actor, sourceId: string, id: string, swap?: { fromId: string; toId: string; ratio: string }) {
    return this.db.$transaction(async (tx) => {
      const original = await this.find(tx, sourceId);
      if (original.status === 'VOID' || (swap && original.status !== 'ACTIVE')) throw new AppError(422, 'bomStatus');
      const source = swap
        ? {
            ...original,
            lines: original.lines.map((l) =>
              l.productId === swap.fromId
                ? { ...l, productId: swap.toId, quantity: l.quantity.times(swap.ratio).toDecimalPlaces(6, Prisma.Decimal.ROUND_UP) }
                : l,
            ),
          }
        : original;
      const products = await this.lockProducts(tx, source);
      const created = await this.alreadyCreated(tx, actor, id);
      if (created) return created;
      const { units, revision } = await this.prepareNew(tx, source.productId, products);
      if (swap) {
        if (!original.lines.some((l) => l.productId === swap.fromId)) throw fieldError('fromId', 'bomNotUsed');
        // 换完以后和手工修改一样检查:新料要启用、不能重复、不能绕圈
        const input = parse(bomSchema, {
          ...source,
          outputQty: source.outputQty.toFixed(),
          lines: source.lines.map((l) => ({ ...l, quantity: l.quantity.toFixed(), scrapPercent: l.scrapPercent.toFixed() })),
        });
        await this.checkInput(tx, input, products, units, original);
      }
      await tx.bom.create({
        data: {
          id,
          productId: source.productId,
          revision,
          outputQty: source.outputQty,
          unitCode: products.get(source.productId)!.unitCode,
          remark: source.remark,
          createdById: actor.id,
        },
      });
      await this.writeContent(tx, id, source, products, new Map(source.operations.map((o) => [o.id, o])));
      const copy = await this.find(tx, id);
      const { fees } = describeFees(copy.operations);
      if (fees.length) {
        await writeAudit(tx, actor, {
          entity: BOM_FEES,
          entityId: id,
          label: label(copy),
          action: 'CREATE',
          changes: diff(null, { fees }),
        });
      }
      return this.audited(tx, actor, id, 'CREATE', null);
    });
  }

  /** 只有草稿能改。只传要改的字段,没传的保留原值 */
  async update(actor: Actor, id: string, body: unknown) {
    const { version } = parse(versionInput, body);
    return this.db.$transaction(async (tx) => {
      const existing = await this.find(tx, id);
      if (version !== existing.version) throw conflict();
      if (existing.status !== 'DRAFT') throw new AppError(422, 'bomStatus');
      const input = parse(bomSchema, {
        productId: existing.productId,
        outputQty: existing.outputQty.toFixed(),
        remark: existing.remark,
        operations: existing.operations,
        lines: existing.lines.map((l) => ({
          ...l,
          quantity: l.quantity.toFixed(),
          scrapPercent: l.scrapPercent.toFixed(),
        })),
        ...(body as object),
      });
      if (input.productId !== existing.productId) throw fieldError('productId', 'immutable');
      const products = await this.lockProducts(tx, input);
      const units = await this.units(tx, products);
      await this.checkInput(tx, input, products, units, existing);

      // 先占住版本号,再动明细;别人先保存过的话这里就会停下
      await this.bump(tx, existing, { outputQty: input.outputQty, remark: input.remark });
      await tx.bomLine.deleteMany({ where: { bomId: id } });
      await tx.bomOperation.deleteMany({ where: { bomId: id } });
      await this.writeContent(tx, id, input, products, new Map(existing.operations.map((o) => [o.id, o])));

      const changes = diff(describe(existing), describe(await this.find(tx, id)));
      if (Object.keys(changes).length === 0) {
        // 没有实际改动:版本号退回去,也不写记录
        await tx.bom.update({ where: { id }, data: { version: existing.version, updatedAt: existing.updatedAt } });
        return serialize(existing, actor);
      }
      return this.audited(tx, actor, id, 'UPDATE', existing);
    });
  }

  async setStatus(actor: Actor, id: string, body: unknown) {
    const { version, action } = parse(statusInput, body);
    return this.db.$transaction(async (tx) => {
      // 生效要检查整张用料网有没有绕圈,所以同一时间只处理一个
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(2)`;
      const bom = await this.find(tx, id);
      if (version !== bom.version) throw conflict();
      const from = { ACTIVATE: ['DRAFT', 'RETIRED'], RETIRE: ['ACTIVE'], VOID: ['DRAFT'] }[action];
      if (!from.includes(bom.status)) throw new AppError(422, 'bomStatus');

      if (action === 'ACTIVATE') {
        await this.lockProducts(tx, bom);
        await this.checkActivation(tx, await this.find(tx, id));
        const previous = await tx.bom.findFirst({
          where: { productId: bom.productId, status: 'ACTIVE' },
          include: { product: { select: productFields } },
        });
        if (previous) {
          await this.bump(tx, previous, { status: 'RETIRED' });
          await writeAudit(tx, actor, {
            entity: BOM,
            entityId: previous.id,
            label: label(previous),
            action: 'RETIRE',
          });
        }
      }
      await this.bump(tx, bom, { status: { ACTIVATE: 'ACTIVE', RETIRE: 'RETIRED', VOID: 'VOID' }[action] });
      await writeAudit(tx, actor, {
        entity: BOM,
        entityId: id,
        label: label(bom),
        action: { ACTIVATE: 'EFFECTIVE', RETIRE: 'RETIRE', VOID: 'VOID' }[action],
      });
      return serialize(await this.find(tx, id), actor);
    });
  }

  /** 加工费和 BOM 内容分开保存:会改价的人不一定能改用料,反过来也一样 */
  async setFees(actor: Actor, id: string, body: unknown) {
    const { version } = parse(versionInput, body);
    const { fees } = parse(bomFeesSchema, body);
    return this.db.$transaction(async (tx) => {
      const existing = await this.find(tx, id);
      if (version !== existing.version) throw conflict();
      if (existing.status === 'VOID') throw new AppError(422, 'bomStatus');
      const currencies = await tx.currency.findMany({
        where: { code: { in: fees.flatMap((f) => f.currencyCode ?? []) } },
        select: { code: true, active: true },
      });
      const next = existing.operations.map((o) => ({ ...o }));
      fees.forEach((fee, i) => {
        const operation = next.find((o) => o.id === fee.id);
        if (!operation) throw fieldError(`fees.${i}.id`, 'reference');
        const currency = currencies.find((c) => c.code === fee.currencyCode);
        if (fee.currencyCode && !currency) throw fieldError(`fees.${i}.currencyCode`, 'reference');
        if (currency && !currency.active && operation.currencyCode !== currency.code) {
          throw fieldError(`fees.${i}.currencyCode`, 'referenceInactive');
        }
        operation.unitFee = fee.unitFee === null ? null : new Prisma.Decimal(fee.unitFee);
        operation.currencyCode = fee.currencyCode;
      });
      const changes = diff(describeFees(existing.operations), describeFees(next));
      if (Object.keys(changes).length === 0) return serialize(existing, actor);

      await this.bump(tx, existing, {});
      for (const { id: operationId, unitFee, currencyCode } of next) {
        await tx.bomOperation.update({
          where: { bomId_id: { bomId: id, id: operationId } },
          data: { unitFee, currencyCode },
        });
      }
      await writeAudit(tx, actor, {
        entity: BOM_FEES,
        entityId: id,
        label: label(existing),
        action: 'UPDATE',
        changes,
      });
      return serialize(await this.find(tx, id), actor);
    });
  }

  /** 做 quantity 个要用多少料,一层一层往下算。顶层用指定的版本,下面各层用生效的版本 */
  async explode(actor: Actor, id: string, query: unknown): Promise<BomExplosion> {
    const { quantity } = parse(quantityQuery, query);
    const root = await this.find(this.db, id);
    const active = await this.loadActive(this.db, root.lines.map((l) => l.productId));
    const units = await this.db.unit.findMany({ select: { code: true, decimals: true } });
    const decimals = new Map(units.map((u) => [u.code, u.decimals]));
    if ((quantity.split('.')[1] ?? '').length > decimals.get(root.unitCode)!) throw fieldError('quantity', 'scale');

    const totals = new Map<string, BomTotal>();
    let count = 0;
    const expand = (bom: FullBom, make: string, path: string[], prefix: string): BomNode[] =>
      bom.lines.map((line) => {
        if (path.includes(line.productId)) throw new AppError(422, 'bomCycle');
        if (++count > MAX_NODES) throw new AppError(422, 'bomTooLarge');
        const required = requiredQuantity({
          make,
          outputQty: bom.outputQty.toFixed(),
          quantity: line.quantity.toFixed(),
          scrapPercent: line.scrapPercent.toFixed(),
          decimals: decimals.get(line.unitCode)!,
        });
        const product: BomProduct = line.product;
        const child = active.get(line.productId);
        const missingBom = !child && product.type === 'SEMI';
        const key = `${prefix}/${line.id}`;
        if (!child) {
          const total = totals.get(product.id);
          if (total) total.required = addDecimal(total.required, required);
          else totals.set(product.id, { product, required, unitCode: line.unitCode, missingBom });
        }
        return {
          key,
          product,
          required,
          unitCode: line.unitCode,
          scrapPercent: line.scrapPercent.toFixed(),
          operationName: bom.operations.find((o) => o.id === line.operationId)?.name ?? '',
          revision: child?.revision ?? null,
          missingBom,
          ...(child && { children: expand(child, required, [...path, line.productId], key) }),
        };
      });
    const tree = expand(root, quantity, [root.productId], '');
    if (can(actor.permissions, 'stock.view')) {
      const ids = [...totals.keys()];
      const [stock, incoming] = await Promise.all([stockTotals(this.db, ids), incomingByProduct(this.db, ids)]);
      const free = (from: typeof stock, productId: string) => {
        const s = from.get(productId);
        return s ? D.max(new D(s.usable).minus(s.reserved), 0) : new D(0);
      };
      for (const [productId, total] of totals) {
        const available = free(stock, productId);
        total.available = available.toFixed();
        total.incoming = (incoming.get(productId) ?? new D(0)).toFixed();
        total.short = D.max(new D(total.required).minus(available), 0).toFixed();
      }
      const others = await substitutesOf(this.db, ids.filter((x) => totals.get(x)!.short !== '0'));
      const otherStock = await stockTotals(this.db, others.map((x) => x.substitute.id));
      for (const { materialId, ratio, substitute } of others) {
        const total = totals.get(materialId)!;
        (total.substitutes ??= []).push({
          product: substitute,
          required: ratio.times(total.short!).toDecimalPlaces(decimals.get(substitute.unitCode)!, D.ROUND_UP).toFixed(),
          available: free(otherStock, substitute.id).toFixed(),
        });
      }
    }
    return { tree, totals: [...totals.values()].sort((a, b) => (a.product.code < b.product.code ? -1 : 1)) };
  }

  /**
   * 按生效的 BOM 估算做一个产品的成本,本位币:每一层的用料加上加工费,损耗算进去。
   * 半成品有生效的 BOM 就往下算,没有才用它自己的参考成本。这里不取整,因为算的是平均到每一个的成本。
   */
  async estimate(productId: string): Promise<BomCost> {
    if (!idField().safeParse(productId).success) throw notFound();
    const boms = await this.loadActive(this.db, [productId]);
    const root = boms.get(productId);
    if (!root) throw new AppError(422, 'noActiveBom');
    const { baseCurrencyCode } = await this.db.company.findUniqueOrThrow({ where: { id: 1 } });
    const parts = [...new Set([...boms.values()].flatMap((b) => b.lines.map((l) => l.productId)))];
    const costs = new Map(
      (await this.db.productCost.findMany({ where: { productId: { in: parts }, baseCurrencyCode, cost: { not: null } } })).map((c) => [c.productId, c.cost!]),
    );
    const rates = new Map<string, Prisma.Decimal | null>([[baseCurrencyCode, new Prisma.Decimal(1)]]);
    for (const currencyCode of new Set([...boms.values()].flatMap((b) => b.operations.flatMap((o) => o.currencyCode ?? [])))) {
      if (rates.has(currencyCode)) continue;
      const row = await this.db.exchangeRate.findFirst({ where: { currencyCode, baseCurrencyCode, active: true }, orderBy: { date: 'desc' } });
      rates.set(currencyCode, row?.rate ?? null);
    }

    // 自己做的工序没有写加工费的,按标准工时和工作中心每小时的成本估算(docs/production.md)
    const times = new Map((await this.db.productTime.findMany({ where: { productId: { in: [...boms.keys()] } } })).map((t) => [t.productId, t.operations as OperationTime[]]));
    const labor = await hourlyRates(this.db);
    const laborOf = (bom: FullBom, o: FullBom['operations'][number]) =>
      o.type === 'INHOUSE' ? laborPerUnit(times.get(bom.productId)?.find((t) => t.operationId === o.id), labor) : null;
    const missing = new Map<string, BomProduct>();
    const missingRates = new Set<string>();
    const noFee = new Set<string>();
    const known = new Map<string, Prisma.Decimal>();
    const feeOf = (bom: FullBom, o: FullBom['operations'][number]) => {
      const worked = o.unitFee === null ? laborOf(bom, o) : null;
      if (worked) return worked;
      if (o.unitFee === null) noFee.add(`${bom.product.code} ${o.name}`);
      const rate = o.currencyCode === null ? null : rates.get(o.currencyCode);
      if (o.unitFee !== null && !rate) missingRates.add(o.currencyCode!);
      return o.unitFee === null || !rate ? null : o.unitFee.times(rate);
    };
    const each = (bom: FullBom, l: FullBom['lines'][number]) => l.quantity.times(l.scrapPercent.div(100).plus(1)).div(bom.outputQty);
    const costOf = (product: BomProduct, path: string[]): Prisma.Decimal => {
      const done = known.get(product.id);
      if (done) return done;
      if (path.includes(product.id)) throw new AppError(422, 'bomCycle');
      const bom = boms.get(product.id);
      let cost = new Prisma.Decimal(0);
      if (!bom) {
        const own = costs.get(product.id);
        if (own) cost = own;
        else missing.set(product.id, product);
      } else {
        for (const l of bom.lines) cost = cost.plus(each(bom, l).times(costOf(l.product, [...path, product.id])));
        for (const o of bom.operations) cost = cost.plus(feeOf(bom, o) ?? 0);
      }
      known.set(product.id, cost);
      return cost;
    };
    const cost = costOf(root.product, []);
    return {
      revision: root.revision,
      unitCode: root.unitCode,
      baseCurrencyCode,
      cost: cost.toDecimalPlaces(4).toFixed(),
      lines: root.lines.map((l) => {
        const [quantity, unitCost] = [each(root, l), known.get(l.productId)!];
        return {
          product: l.product,
          quantity: quantity.toDecimalPlaces(6).toFixed(),
          unitCode: l.unitCode,
          unitCost: missing.has(l.productId) ? null : unitCost.toDecimalPlaces(4).toFixed(),
          amount: quantity.times(unitCost).toDecimalPlaces(4).toFixed(),
          fromBom: boms.has(l.productId),
        };
      }),
      operations: root.operations.map((o) => ({ id: o.id, name: o.name, amount: feeOf(root, o)?.toDecimalPlaces(4).toFixed() ?? null })),
      missing: [...missing.values()],
      missingRates: [...missingRates],
      noFee: [...noFee],
    };
  }

  // ───────────── 内部 ─────────────

  private async find(client: Db | Tx, id: string): Promise<FullBom> {
    if (!idField().safeParse(id).success) throw notFound();
    const bom = await client.bom.findUnique({ where: { id }, include: full });
    if (!bom) throw notFound();
    return bom;
  }

  private async alreadyCreated(tx: Tx, actor: Actor, id: string) {
    const row = await tx.bom.findUnique({ where: { id }, include: full });
    if (!row) return null;
    if (row.createdById !== actor.id) throw conflict();
    return serialize(row, actor);
  }

  /** 锁住用到的产品,防止保存期间有人改它们的单位或类型(registry.ts 的 products 规则用同样的锁) */
  private async lockProducts(tx: Tx, bom: { productId: string; lines: { productId: string }[] }) {
    const ids = [...new Set([bom.productId, ...bom.lines.map((l) => l.productId)])];
    await tx.$queryRaw`SELECT id FROM "Product" WHERE id = ANY(${ids}::uuid[]) ORDER BY id FOR NO KEY UPDATE`;
    const rows = await tx.product.findMany({ where: { id: { in: ids } }, select: productFields });
    return new Map(rows.map((p) => [p.id, p]));
  }

  private async units(tx: Tx, products: Map<string, BomProduct>) {
    const codes = [...products.values()].map((p) => p.unitCode);
    const rows = await tx.unit.findMany({ where: { code: { in: codes } }, select: { code: true, decimals: true } });
    return new Map(rows.map((u) => [u.code, u.decimals]));
  }

  /** 新建和复制共用:产品要能建 BOM,而且没有别的草稿 */
  private async prepareNew(tx: Tx, productId: string, products: Map<string, BomProduct>) {
    const product = products.get(productId);
    if (!product) throw fieldError('productId', 'reference');
    if (!product.active) throw fieldError('productId', 'referenceInactive');
    if (!(BOM_PRODUCT_TYPES as readonly string[]).includes(product.type)) throw fieldError('productId', 'bomProductType');
    if (await tx.bom.count({ where: { productId, status: 'DRAFT' } })) throw fieldError('productId', 'bomDraftExists');
    const { _max } = await tx.bom.aggregate({ where: { productId }, _max: { revision: true } });
    return { units: await this.units(tx, products), revision: (_max.revision ?? 0) + 1 };
  }

  /** 引用的资料必须存在;新选的必须启用,原来就选着的可以先留在草稿里(生效时再拦) */
  private async checkInput(
    tx: Tx,
    input: BomInput,
    products: Map<string, BomProduct>,
    units: Map<string, number>,
    existing: FullBom | null,
  ) {
    const decimals = units.get(products.get(input.productId)!.unitCode)!;
    if ((input.outputQty.split('.')[1] ?? '').length > decimals) throw fieldError('outputQty', 'scale');
    input.lines.forEach((l, i) => {
      const product = products.get(l.productId);
      if (!product) throw fieldError(`lines.${i}.productId`, 'reference');
      if (!product.active && !existing?.lines.some((x) => x.productId === l.productId)) {
        throw fieldError(`lines.${i}.productId`, 'referenceInactive');
      }
    });
    const suppliers = await tx.supplier.findMany({
      where: { id: { in: input.operations.flatMap((o) => o.supplierId ?? []) } },
      select: { id: true, active: true, isSubcontract: true },
    });
    input.operations.forEach((o, i) => {
      if (!o.supplierId) return;
      const supplier = suppliers.find((s) => s.id === o.supplierId);
      if (!supplier) throw fieldError(`operations.${i}.supplierId`, 'reference');
      if (existing?.operations.some((x) => x.supplierId === o.supplierId)) return;
      if (!supplier.active) throw fieldError(`operations.${i}.supplierId`, 'referenceInactive');
      if (!supplier.isSubcontract) throw fieldError(`operations.${i}.supplierId`, 'notSubcontractor');
    });
    const cycle = await this.findCycle(tx, input.productId, input.lines);
    if (cycle >= 0) throw fieldError(`lines.${cycle}.productId`, 'bomCycle');
  }

  private async checkActivation(tx: Tx, bom: FullBom) {
    if (bom.lines.length === 0) throw new AppError(422, 'bomNoLines');
    if (!bom.product.active || bom.lines.some((l) => !l.product.active)) throw new AppError(422, 'bomInactiveProduct');
    const ids = [...new Set(bom.operations.flatMap((o) => o.supplierId ?? []))];
    const usable = await tx.supplier.count({ where: { id: { in: ids }, active: true, isSubcontract: true } });
    if (usable !== ids.length) throw new AppError(422, 'bomInactiveSupplier');
    if ((await this.findCycle(tx, bom.productId, bom.lines)) >= 0) throw new AppError(422, 'bomCycle');
  }

  /** 从每种用料沿着生效的 BOM 往下找,返回第一个会绕回这个产品的行号,没有就返回 -1 */
  private async findCycle(tx: Tx, productId: string, lines: { productId: string }[]) {
    const active = await this.loadActive(tx, lines.map((l) => l.productId));
    const reaches = (from: string, seen: Set<string>): boolean => {
      if (from === productId) return true;
      if (seen.has(from)) return false;
      seen.add(from);
      return active.get(from)?.lines.some((l) => reaches(l.productId, seen)) ?? false;
    };
    return lines.findIndex((l) => reaches(l.productId, new Set()));
  }

  /** 读出这些产品以及它们下面各层的生效 BOM */
  private async loadActive(client: Db | Tx, productIds: string[]) {
    const found = new Map<string, FullBom>();
    const seen = new Set<string>();
    let next = [...new Set(productIds)];
    while (next.length) {
      next.forEach((p) => seen.add(p));
      const boms = await client.bom.findMany({ where: { productId: { in: next }, status: 'ACTIVE' }, include: full });
      boms.forEach((b) => found.set(b.productId, b));
      next = [...new Set(boms.flatMap((b) => b.lines.map((l) => l.productId)))].filter((p) => !seen.has(p));
    }
    return found;
  }

  /** 工序的加工费不在输入里,按工序 id 从 fees 带过来 */
  private async writeContent(
    tx: Tx,
    bomId: string,
    input: {
      lines: {
        id: string;
        productId: string;
        quantity: string | Prisma.Decimal;
        scrapPercent: string | Prisma.Decimal;
        operationId: string | null;
        remark: string;
      }[];
      operations: { id: string; name: string; type: string; supplierId: string | null; remark: string }[];
    },
    products: Map<string, BomProduct>,
    fees: Map<string, { unitFee: Prisma.Decimal | null; currencyCode: string | null }>,
  ) {
    await tx.bomOperation.createMany({
      data: input.operations.map((o, i) => ({
        bomId,
        id: o.id,
        position: i + 1,
        name: o.name,
        type: o.type,
        supplierId: o.supplierId,
        remark: o.remark,
        unitFee: fees.get(o.id)?.unitFee ?? null,
        currencyCode: fees.get(o.id)?.currencyCode ?? null,
      })),
    });
    await tx.bomLine.createMany({
      data: input.lines.map((l, i) => ({
        bomId,
        id: l.id,
        position: i + 1,
        productId: l.productId,
        quantity: l.quantity,
        unitCode: products.get(l.productId)!.unitCode,
        scrapPercent: l.scrapPercent,
        operationId: l.operationId,
        remark: l.remark,
      })),
    });
  }

  private async bump(tx: Tx, bom: { id: string; version: number }, data: Prisma.BomUpdateManyMutationInput) {
    const { count } = await tx.bom.updateMany({
      where: { id: bom.id, version: bom.version },
      data: { ...data, version: { increment: 1 } },
    });
    if (count === 0) throw conflict();
  }

  private async audited(tx: Tx, actor: Actor, id: string, action: string, before: FullBom | null) {
    const bom = await this.find(tx, id);
    await writeAudit(tx, actor, {
      entity: BOM,
      entityId: id,
      label: label(bom),
      action,
      changes: diff(before && describe(before), describe(bom)),
    });
    return serialize(bom, actor);
  }
}

@Controller('boms')
export class BomController {
  constructor(private readonly boms: BomService) {}

  @Need('bom.view')
  @Get()
  list(@Query() query: unknown) {
    return this.boms.list(query);
  }

  @Need('bom.view')
  @Get('options/products')
  products(@Query() query: unknown) {
    return this.boms.products(query);
  }

  @Need('bom.view')
  @Get('options/suppliers')
  suppliers() {
    return this.boms.suppliers();
  }

  @Need('bom.edit')
  @Post()
  create(@CurrentActor() actor: Actor, @Body() body: unknown) {
    return this.boms.create(actor, body);
  }

  @Need('bom.edit')
  @Post('replace')
  @HttpCode(200)
  replace(@CurrentActor() actor: Actor, @Body() body: unknown) {
    return this.boms.replace(actor, body);
  }

  @Need('bom.view')
  @Get(':id')
  get(@CurrentActor() actor: Actor, @Param('id') id: string) {
    return this.boms.get(actor, id);
  }

  @Need('bom.view')
  @Get(':id/history')
  history(@CurrentActor() actor: Actor, @Param('id') id: string) {
    return this.boms.history(actor, id);
  }

  @Need('bom.view')
  @Get(':id/explosion')
  explode(@CurrentActor() actor: Actor, @Param('id') id: string, @Query() query: unknown) {
    return this.boms.explode(actor, id, query);
  }

  @Need('bom.edit')
  @Patch(':id')
  update(@CurrentActor() actor: Actor, @Param('id') id: string, @Body() body: unknown) {
    return this.boms.update(actor, id, body);
  }

  @Need('bom.edit')
  @Post(':id/copy')
  copy(@CurrentActor() actor: Actor, @Param('id') id: string, @Body() body: unknown) {
    return this.boms.copy(actor, id, body);
  }

  @Need('bom.edit')
  @Post(':id/status')
  @HttpCode(200)
  setStatus(@CurrentActor() actor: Actor, @Param('id') id: string, @Body() body: unknown) {
    return this.boms.setStatus(actor, id, body);
  }

  @Need('bom.cost')
  @Post(':id/fees')
  @HttpCode(200)
  setFees(@CurrentActor() actor: Actor, @Param('id') id: string, @Body() body: unknown) {
    return this.boms.setFees(actor, id, body);
  }
}
