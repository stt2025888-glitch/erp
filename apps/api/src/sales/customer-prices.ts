import { Body, Controller, Get, HttpCode, Injectable, Param, Post } from '@nestjs/common';
import { customerPriceSchema, id as idField, type PriceTier } from '@erp/shared';
import { writeAudit, type Actor } from '../audit.js';
import { CurrentActor, Need } from '../auth/auth.guard.js';
import { Db, type Tx } from '../db.js';
import { dayOf } from '../decimal.js';
import { conflict, fieldError, notFound, parse } from '../errors.js';
import { MasterService } from '../master/master.service.js';

// 和客户谈好的协议价。只给填单时参考和核对,不拦单据。登记后不能改,停用再登记新的。规则见 docs/sales.md

const toDate = (d: string) => new Date(`${d}T00:00:00Z`);

/** 这一天对这个客户有效的协议价。几份都有效时用开始日期最晚的,同一天开始的用后登记的 */
export async function agreedPrices(client: Db | Tx, p: { customerId: string; currencyCode: string; productIds?: string[]; date: string }) {
  const at = toDate(p.date);
  const rows = await client.customerPrice.findMany({
    where: { customerId: p.customerId, currencyCode: p.currencyCode, productId: { in: p.productIds }, stoppedAt: null, validFrom: { lte: at }, OR: [{ validTo: null }, { validTo: { gte: at } }] },
    distinct: ['productId'],
    orderBy: [{ validFrom: 'desc' }, { createdAt: 'desc' }, { id: 'asc' }],
    select: { productId: true, tiers: true, validTo: true },
  });
  return rows.map((r) => ({ ...r, validTo: dayOf(r.validTo) }));
}

@Injectable()
export class CustomerPricesService {
  constructor(
    private readonly db: Db,
    private readonly master: MasterService,
  ) {}

  /** 包括过期和停用的,给人查以前谈过什么价 */
  async list(actor: Actor, customerId: string) {
    await this.master.get('customers', actor, customerId);
    const rows = await this.db.customerPrice.findMany({
      where: { customerId },
      omit: { customerId: true, createdById: true },
      include: { product: { select: { code: true, nameZh: true, nameEn: true, spec: true, type: true, unitCode: true, imageId: true } } },
      orderBy: [{ product: { code: 'asc' } }, { currencyCode: 'asc' }, { validFrom: 'desc' }, { createdAt: 'desc' }],
      take: 1000,
    });
    return rows.map((r) => ({ ...r, validFrom: dayOf(r.validFrom), validTo: dayOf(r.validTo) }));
  }

  /** 要么全部登记,要么都不登记。重复提交只登记一次 */
  async add(actor: Actor, customerId: string, body: unknown) {
    const { items, currencyCode, validFrom, validTo, note } = parse(customerPriceSchema, body);
    return this.db.$transaction(async (tx) => {
      const customer = await this.lock(tx, actor, customerId);
      const ids = items.map((x) => x.id);
      const same = await tx.customerPrice.findMany({ where: { id: { in: ids } }, select: { customerId: true, createdById: true } });
      if (same.length) {
        if (same.length !== ids.length || same.some((x) => x.customerId !== customerId || x.createdById !== actor.id)) throw conflict();
        return { ids };
      }
      const currency = await tx.currency.findUnique({ where: { code: currencyCode } });
      if (!currency?.active) throw fieldError('currencyCode', 'reference');
      const products = new Map((await tx.product.findMany({ where: { id: { in: items.map((x) => x.productId) }, active: true }, select: { id: true, code: true } })).map((p) => [p.id, p.code]));
      const unknown = items.findIndex((x) => !products.has(x.productId));
      if (unknown >= 0) throw fieldError(`items.${unknown}.productId`, 'reference');
      await tx.customerPrice.createMany({
        data: items.map((x) => ({ ...x, customerId, currencyCode, validFrom: toDate(validFrom), validTo: validTo ? toDate(validTo) : null, note, createdById: actor.id, createdByName: actor.name })),
      });
      await writeAudit(tx, actor, {
        entity: 'customer-prices',
        entityId: customerId,
        label: `${customer.code} ${customer.name}`,
        action: 'CREATE',
        changes: { prices: [null, items.map((x) => describe(products.get(x.productId)!, x.tiers, currencyCode))], validFrom: [null, validFrom], ...(validTo && { validTo: [null, validTo] }), ...(note && { note: [null, note] }) },
      });
      return { ids };
    });
  }

  async stop(actor: Actor, customerId: string, id: string) {
    if (!idField().safeParse(id).success) throw notFound();
    return this.db.$transaction(async (tx) => {
      const customer = await this.lock(tx, actor, customerId);
      const row = await tx.customerPrice.findFirst({ where: { id, customerId }, include: { product: { select: { code: true } } } });
      if (!row) throw notFound();
      if (row.stoppedAt) throw conflict();
      await tx.customerPrice.update({ where: { id }, data: { stoppedAt: new Date(), stoppedByName: actor.name } });
      await writeAudit(tx, actor, {
        entity: 'customer-prices',
        entityId: customerId,
        label: `${customer.code} ${customer.name}`,
        action: 'DEACTIVATE',
        changes: { prices: [describe(row.product.code, row.tiers as unknown as PriceTier[], row.currencyCode), null] },
      });
      return { id };
    });
  }

  private async lock(tx: Tx, actor: Actor, customerId: string) {
    const customer = await this.master.get('customers', actor, customerId, tx);
    await tx.$queryRaw`SELECT id FROM "Customer" WHERE id = ${customerId}::uuid FOR NO KEY UPDATE`;
    return customer;
  }
}

const describe = (code: string, tiers: PriceTier[], currencyCode: string) => `${code}: ${tiers.map((x) => `≥ ${x.minQuantity} ${x.unitPrice} ${currencyCode}`).join(' / ')}`;

@Controller('customer-prices')
export class CustomerPricesController {
  constructor(private readonly prices: CustomerPricesService) {}

  @Need('customer.view', 'quotation.view')
  @Get(':customerId')
  list(@CurrentActor() actor: Actor, @Param('customerId') customerId: string) {
    return this.prices.list(actor, customerId);
  }

  @Need('customer.view', 'sales.price')
  @Post(':customerId')
  add(@CurrentActor() actor: Actor, @Param('customerId') customerId: string, @Body() body: unknown) {
    return this.prices.add(actor, customerId, body);
  }

  @Need('customer.view', 'sales.price')
  @Post(':customerId/:id/stop')
  @HttpCode(200)
  stop(@CurrentActor() actor: Actor, @Param('customerId') customerId: string, @Param('id') id: string) {
    return this.prices.stop(actor, customerId, id);
  }
}
