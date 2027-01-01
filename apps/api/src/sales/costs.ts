import { Body, Controller, Get, HttpCode, Injectable, Param, Patch, Post, Query } from '@nestjs/common';
import { can, id as idField, productCostSchema, salesSettingSchema } from '@erp/shared';
import { z } from 'zod';
import { diff, writeAudit, type Actor } from '../audit.js';
import { BomService } from '../bom/bom.js';
import { CurrentActor, Need } from '../auth/auth.guard.js';
import { Db, type Tx } from '../db.js';
import type { Prisma } from '../generated/prisma/client.js';
import { conflict, isUniqueViolation, notFound, parse } from '../errors.js';

// 参考成本和最低利润率,只有 sales.margin 权限能看。规则见 docs/sales.md

export const PRODUCT_COSTS = 'product-costs';
export const SALES_SETTINGS = 'sales-settings';

const listQuery = z.object({
  page: z.coerce.number().int().min(1).max(1_000_000).default(1),
  pageSize: z.coerce.number().int().min(1).max(100).default(20),
  q: z.string().trim().max(100).default(''),
  missing: z.enum(['true', 'false']).default('false'),
});
/** 还没设过成本的产品 version 是 0 */
const versionInput = z.object({ version: z.number().int().min(0) });
/** 一次最多更新这么多个产品 */
const ACTUAL_MAX = 1000;
const costsInput = z.object({ items: z.array(versionInput.extend({ productId: idField(), cost: productCostSchema.shape.cost })).min(1).max(ACTUAL_MAX) });

@Injectable()
export class CostsService {
  constructor(private readonly db: Db) {}

  async list(query: unknown) {
    const { page, pageSize, q, missing } = parse(listQuery, query);
    const baseCurrencyCode = await this.base();
    const contains = { contains: q, mode: 'insensitive' as const };
    const where = {
      active: true,
      OR: [{ code: contains }, { nameZh: contains }, { nameEn: contains }, { spec: contains }],
      ...(missing === 'true' && { NOT: { cost: { is: { baseCurrencyCode, cost: { not: null } } } } }),
    };
    const [rows, total] = await Promise.all([
      this.db.product.findMany({
        where,
        select: { id: true, code: true, nameZh: true, nameEn: true, spec: true, type: true, unitCode: true, imageId: true, cost: true, _count: { select: { boms: { where: { status: 'ACTIVE' } } } } },
        orderBy: { code: 'asc' },
        skip: (page - 1) * pageSize,
        take: pageSize,
      }),
      this.db.product.count({ where }),
    ]);
    return {
      items: rows.map(({ cost, _count, ...p }) => ({
        ...p,
        hasBom: _count.boms > 0,
        cost: cost?.baseCurrencyCode === baseCurrencyCode ? (cost.cost?.toFixed() ?? null) : null,
        version: cost?.version ?? 0,
      })),
      total,
    };
  }

  async setCost(actor: Actor, productId: string, body: unknown) {
    if (!idField().safeParse(productId).success) throw notFound();
    const { version } = parse(versionInput, body);
    const { cost } = parse(productCostSchema, body);
    const baseCurrencyCode = await this.base();
    try {
      return await this.db.$transaction((tx) => this.write(tx, actor, productId, version, cost, baseCurrencyCode));
    } catch (e) {
      // 两个人同时第一次填同一个产品
      if (isUniqueViolation(e)) throw conflict();
      throw e;
    }
  }

  /** 一次更新很多个产品:要么全部改好,要么都不改。重复提交时 version 已经变了,不会再写 */
  async setCosts(actor: Actor, body: unknown) {
    const { items } = parse(costsInput, body);
    const baseCurrencyCode = await this.base();
    try {
      return await this.db.$transaction(
        async (tx) => {
          // 固定顺序,两个人同时更新时不会互相等
          for (const x of items.toSorted((a, b) => (a.productId < b.productId ? -1 : 1))) {
            await this.write(tx, actor, x.productId, x.version, x.cost, baseCurrencyCode);
          }
          return { count: items.length };
        },
        { timeout: 30_000 },
      );
    } catch (e) {
      if (isUniqueViolation(e)) throw conflict();
      throw e;
    }
  }

  private async write(tx: Tx, actor: Actor, productId: string, version: number, cost: string | null, baseCurrencyCode: string) {
    const product = await tx.product.findUnique({ where: { id: productId }, include: { cost: true } });
    if (!product) throw notFound();
    if (version !== (product.cost?.version ?? 0)) throw conflict();
    const text = (value: string | null | undefined, currency: string) => (value ? `${value} ${currency}` : null);
    const changes = diff(
      { unitCost: text(product.cost?.cost?.toFixed(), product.cost?.baseCurrencyCode ?? '') },
      { unitCost: text(cost, baseCurrencyCode) },
    );
    if (Object.keys(changes).length === 0) return { version };
    if (version === 0) await tx.productCost.create({ data: { productId, baseCurrencyCode, cost } });
    else {
      const { count } = await tx.productCost.updateMany({
        where: { productId, version },
        data: { baseCurrencyCode, cost, version: { increment: 1 } },
      });
      if (count === 0) throw conflict();
    }
    await writeAudit(tx, actor, {
      entity: PRODUCT_COSTS,
      entityId: productId,
      label: `${product.code} ${product.nameZh}`,
      action: 'UPDATE',
      changes,
    });
    return { version: version + 1 };
  }

  /**
   * 实际成本和参考成本不一样的产品:有库存的用库存平均成本;没有库存但买过的用最近一次采购价(换成本位币)。
   * 采购价要有看采购单的权限才算进来。差得多的排前面
   */
  async actual(actor: Actor) {
    const base = await this.base();
    const purchases = can(actor.permissions, 'purchase.view');
    const rows = await this.db.$queryRaw<
      { productId: string; code: string; nameZh: string; nameEn: string; type: string; unitCode: string; imageId: string | null; version: number; cost: Prisma.Decimal | null; actual: Prisma.Decimal; source: 'STOCK' | 'PURCHASE' }[]
    >`
      SELECT * FROM (
        SELECT p.id AS "productId", p.code, p."nameZh", p."nameEn", p.type, p."unitCode", p."imageId", coalesce(c.version, 0)::int AS version,
               CASE WHEN c."baseCurrencyCode" = ${base} THEN c.cost END AS cost,
               CASE WHEN v.quantity > 0 THEN 'STOCK' ELSE 'PURCHASE' END AS source,
               round(CASE WHEN v.quantity > 0 THEN v.amount / v.quantity ELSE b.price END, 4) AS actual
        FROM "Product" p
        LEFT JOIN "ProductCost" c ON c."productId" = p.id
        LEFT JOIN "StockValue" v ON v."productId" = p.id
        LEFT JOIN LATERAL (
          SELECT l."unitPrice" * o.rate AS price FROM "PurchaseLine" l JOIN "PurchaseOrder" o ON o.id = l."orderId"
          WHERE ${purchases} AND l."productId" = p.id AND o.status IN ('EFFECTIVE', 'DONE') AND o."baseCurrencyCode" = ${base} AND l."unitPrice" > 0
          ORDER BY o.date DESC, o.code DESC LIMIT 1
        ) b ON true
        WHERE p.active
      ) x
      WHERE actual > 0 AND actual IS DISTINCT FROM cost
      ORDER BY abs(actual - cost) / nullif(cost, 0) DESC NULLS FIRST, code LIMIT ${ACTUAL_MAX}`;
    return rows.map((r) => ({ ...r, cost: r.cost?.toFixed() ?? null, actual: r.actual.toFixed() }));
  }

  async setting() {
    const s = await this.db.salesSetting.findUniqueOrThrow({ where: { id: 1 } });
    return { version: s.version, minMarginPercent: s.minMarginPercent?.toFixed() ?? null, overdueDays: s.overdueDays };
  }

  async setSetting(actor: Actor, body: unknown) {
    const { version } = parse(versionInput, body);
    const input = parse(salesSettingSchema, body);
    await this.db.$transaction(async (tx) => {
      const existing = await tx.salesSetting.findUniqueOrThrow({ where: { id: 1 } });
      if (version !== existing.version) throw conflict();
      const changes = diff({ minMarginPercent: existing.minMarginPercent?.toFixed() ?? null, overdueDays: existing.overdueDays }, input);
      if (Object.keys(changes).length === 0) return;
      const { count } = await tx.salesSetting.updateMany({
        where: { id: 1, version },
        data: { ...input, version: { increment: 1 } },
      });
      if (count === 0) throw conflict();
      await writeAudit(tx, actor, { entity: SALES_SETTINGS, entityId: '1', label: '最低利润率', action: 'UPDATE', changes });
    });
    return this.setting();
  }

  private async base() {
    return (await this.db.company.findUniqueOrThrow({ where: { id: 1 } })).baseCurrencyCode;
  }
}

@Controller('sales-costs')
export class CostsController {
  constructor(
    private readonly costs: CostsService,
    private readonly boms: BomService,
  ) {}

  @Need('sales.margin')
  @Get()
  list(@Query() query: unknown) {
    return this.costs.list(query);
  }

  @Need('sales.margin')
  @Get('setting')
  setting() {
    return this.costs.setting();
  }

  @Need('sales.margin')
  @Patch('setting')
  setSetting(@CurrentActor() actor: Actor, @Body() body: unknown) {
    return this.costs.setSetting(actor, body);
  }

  /** 库存的实际成本,所以两个权限都要有 */
  @Need('sales.margin', 'stock.cost')
  @Get('actual')
  actual(@CurrentActor() actor: Actor) {
    return this.costs.actual(actor);
  }

  @Need('sales.margin')
  @Post('batch')
  @HttpCode(200)
  setCosts(@CurrentActor() actor: Actor, @Body() body: unknown) {
    return this.costs.setCosts(actor, body);
  }

  /** 结果里有加工费,所以两个权限都要有 */
  @Need('sales.margin', 'bom.cost')
  @Get(':productId/estimate')
  estimate(@Param('productId') productId: string) {
    return this.boms.estimate(productId);
  }

  @Need('sales.margin')
  @Patch(':productId')
  setCost(@CurrentActor() actor: Actor, @Param('productId') productId: string, @Body() body: unknown) {
    return this.costs.setCost(actor, productId, body);
  }
}
