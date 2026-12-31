import { Body, Controller, Get, Injectable, Param, Patch, Query } from '@nestjs/common';
import { id as idField, productCostSchema, salesSettingSchema } from '@erp/shared';
import { z } from 'zod';
import { diff, writeAudit, type Actor } from '../audit.js';
import { BomService } from '../bom/bom.js';
import { CurrentActor, Need } from '../auth/auth.guard.js';
import { Db } from '../db.js';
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
      return await this.db.$transaction(async (tx) => {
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
      });
    } catch (e) {
      // 两个人同时第一次填同一个产品
      if (isUniqueViolation(e)) throw conflict();
      throw e;
    }
  }

  async setting() {
    const s = await this.db.salesSetting.findUniqueOrThrow({ where: { id: 1 } });
    return { version: s.version, minMarginPercent: s.minMarginPercent?.toFixed() ?? null };
  }

  async setSetting(actor: Actor, body: unknown) {
    const { version } = parse(versionInput, body);
    const input = parse(salesSettingSchema, body);
    await this.db.$transaction(async (tx) => {
      const existing = await tx.salesSetting.findUniqueOrThrow({ where: { id: 1 } });
      if (version !== existing.version) throw conflict();
      const changes = diff({ minMarginPercent: existing.minMarginPercent?.toFixed() ?? null }, input);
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
