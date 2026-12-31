import { Body, Controller, Get, Injectable, Param, Patch, Query } from '@nestjs/common';
import { currencyCode as currencyField, id as idField, priceSchema, type PriceTier } from '@erp/shared';
import { z } from 'zod';
import { diff, writeAudit, type Actor } from '../audit.js';
import { CurrentActor, Need } from '../auth/auth.guard.js';
import { Db } from '../db.js';
import { conflict, fieldError, isUniqueViolation, notFound, parse } from '../errors.js';

// 产品的标准售价,每种币种可以按数量分几档。只给报价时参考,不自动改单据。规则见 docs/sales.md

const PRODUCT_PRICES = 'product-prices';
/** 还没设过的币种 version 是 0 */
const target = z.object({ currencyCode: currencyField(), version: z.number().int().min(0) });
const catalogQuery = z.object({ q: z.string().trim().max(100).default(''), currencyCode: currencyField().optional() });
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
  async catalog(query: unknown) {
    const { q, currencyCode } = parse(catalogQuery, query);
    const contains = { contains: q, mode: 'insensitive' as const };
    const where = {
      active: true,
      type: 'FINISHED',
      ...(q && { OR: [{ code: contains }, { nameZh: contains }, { nameEn: contains }, { spec: contains }, { specEn: contains }] }),
    };
    const [items, total, company] = await Promise.all([
      this.db.product.findMany({
        where,
        select: {
          id: true, code: true, nameZh: true, nameEn: true, spec: true, specEn: true, unitCode: true, imageId: true, qtyPerCarton: true, cartonVolume: true, cartonGrossWeight: true,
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
    return { seller: { ...company, logoId: company.logoId ?? '' }, items: items.map(({ prices, ...p }) => ({ ...p, tiers: prices[0]?.tiers ?? [] })), total };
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
    const describe = (list: PriceTier[]) => list.map((p) => `≥ ${p.minQuantity}: ${p.unitPrice} ${currencyCode}`);
    try {
      return await this.db.$transaction(async (tx) => {
        const product = await tx.product.findUnique({ where: { id: productId } });
        if (!product) throw notFound();
        const key = { productId_currencyCode: { productId, currencyCode } };
        const existing = await tx.productPrice.findUnique({ where: key });
        if (version !== (existing?.version ?? 0)) throw conflict();
        const changes = diff({ prices: describe((existing?.tiers ?? []) as unknown as PriceTier[]) }, { prices: describe(tiers) });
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
  catalog(@Query() query: unknown) {
    return this.prices.catalog(query);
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
