import { Body, Controller, Get, HttpCode, Injectable, Param, Patch, Post, Query } from '@nestjs/common';
import { currencyCode as currencyField, id as idField, adjustPrice, can, day, isZero, PRICE_ADJUST_MAX, priceAdjustSchema, priceSchema, type PriceTier } from '@erp/shared';
import { z } from 'zod';
import { diff, writeAudit, type Actor } from '../audit.js';
import { CurrentActor, Need } from '../auth/auth.guard.js';
import { ownerScope } from '../auth/scope.js';
import { Db } from '../db.js';
import { dayOf } from '../decimal.js';
import { AppError, conflict, fieldError, isUniqueViolation, notFound, parse } from '../errors.js';
import { agreedPrices } from './customer-prices.js';

// 产品的标准售价,每种币种可以按数量分几档。只给报价时参考,不自动改单据。规则见 docs/sales.md

const PRODUCT_PRICES = 'product-prices';
/** 还没设过的币种 version 是 0 */
const target = z.object({ currencyCode: currencyField(), version: z.number().int().min(0) });
const catalogQuery = z.object({ q: z.string().trim().max(100).default(''), currencyCode: currencyField().optional(), categoryId: idField().optional(), customerId: idField().optional(), only: z.literal('agreed').optional(), today: day().default(() => dayOf(new Date())!) });
const adjustQuery = z.object({ currencyCode: currencyField() });
const describe = (list: PriceTier[], currencyCode: string) => list.map((p) => `≥ ${p.minQuantity}: ${p.unitPrice} ${currencyCode}`);
/** 一次最多印这么多个产品 */
const CATALOG_MAX = 200;

@Injectable()
export class PricesService {
  constructor(private readonly db: Db) {}

  async get(productId: string) {
    if (!idField().safeParse(productId).success || !(await this.db.product.count({ where: { id: productId } }))) throw notFound();
    return this.db.productPrice.findMany({ where: { productId }, omit: { productId: true }, orderBy: { currencyCode: 'asc' } });
  }

  /** 给客户看的产品目录:启用的成品,加上选的币种的标准售价。不含成本 */
  /** 带客户时是给他的价目表:有协议价的印协议价,没有的印标准价。only 只印有协议价的 */
  async catalog(actor: Actor, query: unknown) {
    const { q, currencyCode, categoryId, customerId, only, today } = parse(catalogQuery, query);
    const customer = customerId && can(actor.permissions, 'customer.view') ? await this.db.customer.findFirst({ where: { id: customerId, ...ownerScope(actor, 'customer') }, select: { id: true, name: true } }) : null;
    if (customerId && !customer) throw notFound();
    const agreed = new Map(customer && currencyCode ? (await agreedPrices(this.db, { customerId: customer.id, currencyCode, date: today })).map((r) => [r.productId, r]) : []);
    const contains = { contains: q, mode: 'insensitive' as const };
    const where = {
      active: true,
      type: 'FINISHED',
      ...(only && { id: { in: [...agreed.keys()] } }),
      ...(categoryId && { categoryId }),
      ...(q && { OR: [{ code: contains }, { nameZh: contains }, { nameEn: contains }, { spec: contains }, { specEn: contains }] }),
    };
    const [items, total, company] = await Promise.all([
      this.db.product.findMany({
        where,
        select: {
          id: true, code: true, nameZh: true, nameEn: true, spec: true, specEn: true, unitCode: true, imageId: true, minOrder: true, qtyPerCarton: true, cartonVolume: true, cartonGrossWeight: true,
          prices: { where: { currencyCode: currencyCode ?? '' }, select: { tiers: true } },
        },
        orderBy: { code: 'asc' },
        take: CATALOG_MAX,
      }),
      this.db.product.count({ where }),
      this.db.company.findUniqueOrThrow({
        where: { id: 1 },
        select: { nameZh: true, nameEn: true, addressZh: true, addressEn: true, phone: true, email: true, logoId: true },
      }),
    ]);
    return { seller: { ...company, logoId: company.logoId ?? '' }, customer: customer?.name ?? null, items: items.map(({ prices, ...p }) => ({ ...p, tiers: agreed.get(p.id)?.tiers ?? prices[0]?.tiers ?? [], agreed: agreed.has(p.id), validTo: agreed.get(p.id)?.validTo ?? null })), total };
  }

  /** 批量调价要选的:启用的产品里,设了这种币种标准售价的 */
  async adjustable(query: unknown) {
    const { currencyCode } = parse(adjustQuery, query);
    const where = { currencyCode, tiers: { not: [] }, product: { active: true } };
    const [items, total] = await Promise.all([
      this.db.productPrice.findMany({
        where,
        select: { tiers: true, version: true, product: { select: { id: true, code: true, nameZh: true, nameEn: true, type: true, unitCode: true, imageId: true } } },
        orderBy: { product: { code: 'asc' } },
        take: PRICE_ADJUST_MAX,
      }),
      this.db.productPrice.count({ where }),
    ]);
    return { items, total };
  }

  /** 要么全部改好,要么都不改。重复提交时 version 已经变了,不会涨两次 */
  async adjust(actor: Actor, body: unknown) {
    const { products, currencyCode, ...rule } = parse(priceAdjustSchema, body);
    return this.db.$transaction(
      async (tx) => {
        // 固定顺序,两个人同时调价时不会互相等
        for (const { productId, version } of products.toSorted((a, b) => (a.productId < b.productId ? -1 : 1))) {
          const row = await tx.productPrice.findUnique({ where: { productId_currencyCode: { productId, currencyCode } }, include: { product: true } });
          if (!row) throw notFound();
          const before = row.tiers as unknown as PriceTier[];
          const tiers = before.map((x) => ({ ...x, unitPrice: adjustPrice(x.unitPrice, rule) }));
          if (tiers.some((x) => isZero(x.unitPrice))) throw new AppError(422, 'priceAdjustZero');
          if (!priceSchema.safeParse({ tiers }).success) throw new AppError(422, 'priceAdjustRange');
          const { count } = await tx.productPrice.updateMany({
            where: { productId, currencyCode, version },
            data: { tiers, updatedByName: actor.name, version: { increment: 1 } },
          });
          if (count === 0) throw conflict();
          const changes = diff({ prices: describe(before, currencyCode) }, { prices: describe(tiers, currencyCode) });
          if (Object.keys(changes).length === 0) continue; // 小数位太少,四舍五入后没变
          await writeAudit(tx, actor, { entity: PRODUCT_PRICES, entityId: productId, label: `${row.product.code} ${row.product.nameZh}`, action: 'UPDATE', changes });
        }
        return { count: products.length };
      },
      { timeout: 30_000 },
    );
  }

  /** 算利润率用的参考成本,和各币种最新的汇率 */
  async cost(productId: string) {
    if (!idField().safeParse(productId).success) throw notFound();
    const { baseCurrencyCode } = await this.db.company.findUniqueOrThrow({ where: { id: 1 } });
    const [cost, rates] = await Promise.all([
      this.db.productCost.findFirst({ where: { productId, baseCurrencyCode } }),
      this.db.exchangeRate.findMany({ where: { baseCurrencyCode, active: true }, distinct: ['currencyCode'], orderBy: { date: 'desc' }, select: { currencyCode: true, rate: true } }),
    ]);
    return {
      baseCurrencyCode,
      cost: cost?.cost?.toFixed() ?? null,
      rates: { ...Object.fromEntries(rates.map((r) => [r.currencyCode, r.rate.toFixed()])), [baseCurrencyCode]: '1' },
    };
  }

  async set(actor: Actor, productId: string, body: unknown) {
    if (!idField().safeParse(productId).success) throw notFound();
    const { currencyCode, version } = parse(target, body);
    const { tiers } = parse(priceSchema, body);
    try {
      return await this.db.$transaction(async (tx) => {
        const product = await tx.product.findUnique({ where: { id: productId } });
        if (!product) throw notFound();
        const key = { productId_currencyCode: { productId, currencyCode } };
        const existing = await tx.productPrice.findUnique({ where: key });
        if (version !== (existing?.version ?? 0)) throw conflict();
        const changes = diff({ prices: describe((existing?.tiers ?? []) as unknown as PriceTier[], currencyCode) }, { prices: describe(tiers, currencyCode) });
        if (Object.keys(changes).length === 0) return { version };
        const data = { tiers, updatedByName: actor.name };
        if (!existing) {
          const currency = await tx.currency.findUnique({ where: { code: currencyCode } });
          if (!currency?.active) throw fieldError('currencyCode', 'reference');
          await tx.productPrice.create({ data: { productId, currencyCode, ...data } });
        } else {
          const { count } = await tx.productPrice.updateMany({ where: { productId, currencyCode, version }, data: { ...data, version: { increment: 1 } } });
          if (count === 0) throw conflict();
        }
        await writeAudit(tx, actor, {
          entity: PRODUCT_PRICES,
          entityId: productId,
          label: `${product.code} ${product.nameZh}`,
          action: 'UPDATE',
          changes,
        });
        return { version: version + 1 };
      });
    } catch (e) {
      // 两个人同时第一次填
      if (isUniqueViolation(e)) throw conflict();
      throw e;
    }
  }
}

@Controller('product-prices')
export class PricesController {
  constructor(private readonly prices: PricesService) {}

  @Need('product.view', 'quotation.view')
  @Get('catalog')
  catalog(@CurrentActor() actor: Actor, @Query() query: unknown) {
    return this.prices.catalog(actor, query);
  }

  @Need('sales.price')
  @Get('adjust')
  adjustable(@Query() query: unknown) {
    return this.prices.adjustable(query);
  }

  @Need('sales.price')
  @Post('adjust')
  @HttpCode(200)
  adjust(@CurrentActor() actor: Actor, @Body() body: unknown) {
    return this.prices.adjust(actor, body);
  }

  @Need('product.view', 'quotation.view')
  @Get(':id')
  get(@Param('id') id: string) {
    return this.prices.get(id);
  }

  @Need('product.view', 'sales.margin')
  @Get(':id/cost')
  cost(@Param('id') id: string) {
    return this.prices.cost(id);
  }

  @Need('sales.price')
  @Patch(':id')
  set(@CurrentActor() actor: Actor, @Param('id') id: string, @Body() body: unknown) {
    return this.prices.set(actor, id, body);
  }
}
