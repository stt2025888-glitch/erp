import { Body, Controller, Get, HttpCode, Injectable, Param, Patch, Post, Query } from '@nestjs/common';
import { awardSchema, hasScale, id as idField, multiply, priceRequestSchema, REQUEST_STATUSES, supplierQuoteSchema, text } from '@erp/shared';
import { z } from 'zod';
import { diff, toAuditEntry, writeAudit, type Actor, type Changes } from '../audit.js';
import { CurrentActor, Need } from '../auth/auth.guard.js';
import { Db, type Tx } from '../db.js';
import { addDays, D, dayOf, sum, toDate } from '../decimal.js';
import { AppError, conflict, fieldError, isUniqueViolation, notFound, parse } from '../errors.js';
import { Prisma } from '../generated/prisma/client.js';
import { nextCode } from '../numbering.js';
import { findRate } from '../rates.js';
import { lockBaseCurrency } from '../system/company.js';
import { lastPrices } from './progress.js';
import { PurchaseService } from './purchase.js';

// 采购询价:同一批货问几家,比完生成采购单草稿。规则见 docs/purchase.md

const idInput = z.object({ id: idField() });
const versionInput = z.object({ version: z.number().int().min(1) });
const closeInput = versionInput.extend({ action: z.enum(['CLOSE', 'VOID', 'REOPEN']), reason: text(500).optional() });
const listQuery = z.object({
  page: z.coerce.number().int().min(1).max(1_000_000).default(1),
  pageSize: z.coerce.number().int().min(1).max(100).default(20),
  q: z.string().trim().max(100).default(''),
  status: z.enum([...REQUEST_STATUSES, 'all']).optional(),
});
const full = {
  lines: { orderBy: { position: 'asc' }, include: { order: { select: { code: true, status: true } } } },
  quotes: { orderBy: { createdAt: 'asc' }, include: { lines: true } },
} as const satisfies Prisma.PriceRequestInclude;
type Full = Prisma.PriceRequestGetPayload<{ include: typeof full }>;

const describe = (r: { date: Date; neededOn: Date | null; remark: string; lines: { productCode: string; nameZh: string; quantity: D; unitCode: string; remark: string }[] }) => ({
  date: dayOf(r.date),
  neededOn: dayOf(r.neededOn),
  items: r.lines.map((l) => [`${l.productCode} ${l.nameZh} × ${l.quantity.toFixed()} ${l.unitCode}`, l.remark && `(${l.remark})`].filter(Boolean).join(' ')),
  remark: r.remark,
});

@Injectable()
export class PriceRequestsService {
  constructor(
    private readonly db: Db,
    private readonly purchase: PurchaseService,
  ) {}

  async list(query: unknown) {
    const { page, pageSize, q, status } = parse(listQuery, query);
    const contains = { contains: q, mode: 'insensitive' as const };
    const where: Prisma.PriceRequestWhereInput = {
      ...(status === undefined ? { status: { not: 'VOID' } } : status !== 'all' && { status }),
      ...(q && { OR: [{ code: contains }, { quotes: { some: { supplierName: contains } } }, { lines: { some: { OR: [{ productCode: contains }, { nameZh: contains }, { nameEn: contains }] } } }] }),
    };
    const [rows, total] = await Promise.all([
      this.db.priceRequest.findMany({
        where,
        include: { lines: { select: { nameZh: true, nameEn: true }, orderBy: { position: 'asc' } }, quotes: { where: { status: 'VALID' }, select: { supplierName: true }, orderBy: { createdAt: 'asc' } } },
        orderBy: [{ date: 'desc' }, { code: 'desc' }],
        skip: (page - 1) * pageSize,
        take: pageSize,
      }),
      this.db.priceRequest.count({ where }),
    ]);
    return {
      items: rows.map((r) => ({
        id: r.id,
        code: r.code,
        status: r.status,
        date: dayOf(r.date),
        neededOn: dayOf(r.neededOn),
        products: r.lines.slice(0, 2).map((l) => ({ nameZh: l.nameZh, nameEn: l.nameEn })),
        lineCount: r.lines.length,
        suppliers: r.quotes.map((x) => x.supplierName),
        createdByName: r.createdByName,
      })),
      total,
    };
  }

  /** buyer 是打印询价单用的抬头 */
  async get(id: string) {
    const { logoId, ...buyer } = await this.db.company.findUniqueOrThrow({ where: { id: 1 }, select: { nameZh: true, nameEn: true, addressZh: true, addressEn: true, phone: true, email: true, logoId: true } });
    return { ...(await this.shape(this.db, await this.find(this.db, id))), buyer: { ...buyer, logoId: logoId ?? '' } };
  }

  async history(id: string) {
    await this.find(this.db, id);
    const rows = await this.db.auditLog.findMany({ where: { entity: 'price-requests', entityId: id }, orderBy: { id: 'desc' }, take: 200 });
    return rows.map(toAuditEntry);
  }

  async create(actor: Actor, body: unknown) {
    const { id } = parse(idInput, body);
    const input = parse(priceRequestSchema, body);
    const existing = async () => {
      const row = await this.db.priceRequest.findUnique({ where: { id }, include: full });
      if (row && row.createdById !== actor.id) throw conflict();
      return row && this.shape(this.db, row);
    };
    const created = await existing();
    if (created) return created;
    try {
      return await this.db.$transaction(async (tx) => {
        const lines = await this.lines(tx, input.lines, []);
        await tx.priceRequest.create({
          data: {
            id, code: await nextCode(tx, 'RQ', input.date), date: toDate(input.date), neededOn: input.neededOn && toDate(input.neededOn), remark: input.remark,
            createdById: actor.id, createdByName: actor.name, lines: { create: lines },
          },
        });
        const row = await this.find(tx, id);
        await this.audit(tx, actor, row, 'CREATE', diff(null, describe(row)));
        return this.shape(tx, row);
      });
    } catch (e) {
      const row = isUniqueViolation(e) ? await existing() : null;
      if (row) return row;
      throw e;
    }
  }

  /** 有人报过价以后,产品和数量就不能改了:报价是按那个数量报的 */
  async update(actor: Actor, id: string, body: unknown) {
    const { version } = parse(versionInput, body);
    const input = parse(priceRequestSchema, body);
    return this.db.$transaction(async (tx) => {
      const before = await this.lock(tx, id, version);
      const content = (l: { id: string; productId: string; quantity: string; remark: string }) => [l.id, l.productId, new D(l.quantity).toFixed(), l.remark].join('|');
      const changed = input.lines.map(content).join() !== before.lines.map((l) => content({ ...l, quantity: l.quantity.toFixed() })).join();
      if (changed) {
        if (before.quotes.length > 0) throw new AppError(422, 'requestQuoted');
        const lines = await this.lines(tx, input.lines, before.lines.map((l) => l.productId));
        // 还没有报价的草稿内容,整份换掉;改了什么在操作记录里
        await tx.priceRequestLine.deleteMany({ where: { requestId: id } });
        await tx.priceRequestLine.createMany({ data: lines.map((l) => ({ ...l, requestId: id })) });
      }
      await this.bump(tx, before, { date: toDate(input.date), neededOn: input.neededOn && toDate(input.neededOn), remark: input.remark });
      const row = await this.find(tx, id);
      const changes = diff(describe(before), describe(row));
      if (Object.keys(changes).length) await this.audit(tx, actor, row, 'UPDATE', changes);
      return this.shape(tx, row);
    });
  }

  /** 录一家的报价。这家以前报过的自动作废,旧的还看得到 */
  async quote(actor: Actor, id: string, body: unknown) {
    const input = parse(supplierQuoteSchema, body);
    return this.db.$transaction(async (tx) => {
      const request = await this.lock(tx, id);
      const same = await tx.supplierQuote.findUnique({ where: { id: input.id } });
      if (same) {
        if (same.requestId !== id || same.createdById !== actor.id) throw conflict();
        return this.shape(tx, request);
      }
      if (request.status !== 'OPEN') throw new AppError(422, 'requestClosed');
      if (input.date > addDays(new Date().toISOString().slice(0, 10), 1)) throw fieldError('date', 'futureDate');
      if (input.validUntil && input.validUntil < input.date) throw fieldError('validUntil', 'beforeDate');
      const supplier = await tx.supplier.findUnique({ where: { id: input.supplierId } });
      if (!supplier) throw fieldError('supplierId', 'reference');
      if (!supplier.active) throw fieldError('supplierId', 'referenceInactive');
      const currency = await tx.currency.findUnique({ where: { code: input.currencyCode } });
      if (!currency?.active) throw fieldError('currencyCode', 'referenceInactive');
      input.lines.forEach((l, i) => {
        if (!request.lines.some((x) => x.id === l.lineId)) throw fieldError(`lines.${i}.lineId`, 'reference');
      });
      const { baseCurrencyCode } = await lockBaseCurrency(tx).then(() => tx.company.findUniqueOrThrow({ where: { id: 1 } }));
      const { rate } = await findRate(tx, input.currencyCode, baseCurrencyCode, input.date);
      if (rate === null) throw fieldError('currencyCode', 'rateMissing');
      await tx.supplierQuote.updateMany({ where: { requestId: id, supplierId: supplier.id, status: 'VALID' }, data: { status: 'VOID', voidedByName: actor.name, voidedAt: new Date() } });
      const { lines, supplierId, ...rest } = input;
      await tx.supplierQuote.create({
        data: {
          ...rest, requestId: id, supplierId, date: toDate(input.date), validUntil: input.validUntil && toDate(input.validUntil), supplierCode: supplier.code, supplierName: supplier.name,
          baseCurrencyCode, rate, createdById: actor.id, createdByName: actor.name, lines: { create: lines },
        },
      });
      await this.bump(tx, request, {});
      const row = await this.find(tx, id);
      await this.audit(tx, actor, row, 'QUOTE', {
        supplierId: [null, `${supplier.code} ${supplier.name}`],
        currencyCode: [null, input.currencyCode],
        items: [null, lines.map((l) => `${request.lines.find((x) => x.id === l.lineId)!.productCode} @ ${l.unitPrice}${l.moq ? ` (MOQ ${l.moq})` : ''}`)],
        ...(input.leadDays !== null && { leadDays: [null, input.leadDays] }),
        ...(input.charges !== '0' && { charges: [null, input.charges] }),
        ...(input.remark && { remark: [null, input.remark] }),
      });
      return this.shape(tx, row);
    });
  }

  async voidQuote(actor: Actor, id: string, quoteId: string, body: unknown) {
    const { version } = parse(versionInput, body);
    return this.db.$transaction(async (tx) => {
      const request = await this.lock(tx, id, version);
      const quote = request.quotes.find((q) => q.id === quoteId);
      if (!quote) throw notFound();
      if (request.status !== 'OPEN') throw new AppError(422, 'requestClosed');
      if (quote.status === 'VOID') return this.shape(tx, request);
      await tx.supplierQuote.update({ where: { id: quoteId }, data: { status: 'VOID', voidedByName: actor.name, voidedAt: new Date() } });
      await this.bump(tx, request, {});
      const row = await this.find(tx, id);
      await this.audit(tx, actor, row, 'QUOTE_VOID', { supplierId: [`${quote.supplierCode} ${quote.supplierName}`, null] });
      return this.shape(tx, row);
    });
  }

  /** 不买了、作废、重新打开 */
  async setStatus(actor: Actor, id: string, body: unknown) {
    const { version, action, reason } = parse(closeInput, body);
    return this.db.$transaction(async (tx) => {
      const request = await this.lock(tx, id, version);
      if (action === 'REOPEN' ? request.status !== 'CLOSED' : request.status !== 'OPEN') throw new AppError(422, 'requestClosed');
      if (action !== 'REOPEN' && !reason) throw fieldError('reason', 'required');
      const status = { CLOSE: 'CLOSED', VOID: 'VOID', REOPEN: 'OPEN' }[action];
      await this.bump(tx, request, action === 'REOPEN' ? { status, reason: '', closedByName: '', closedAt: null } : { status, reason, closedByName: actor.name, closedAt: new Date() });
      const row = await this.find(tx, id);
      await this.audit(tx, actor, row, { CLOSE: 'COMPLETE', VOID: 'VOID', REOPEN: 'REOPEN' }[action], { ...(reason && { reason: [null, reason] }) });
      return this.shape(tx, row);
    });
  }

  /** 定下来:按选中的报价,一家一张采购单草稿,和询价单在同一个事务里 */
  async award(actor: Actor, id: string, body: unknown) {
    const { version } = parse(versionInput, body);
    const input = parse(awardSchema, body);
    const before = await this.find(this.db, id);
    // 同一次提交重复送来
    if (before.status === 'DONE' && input.orders.every((o) => before.lines.some((l) => l.orderId === o.id))) return this.shape(this.db, before);
    // 直接买来卖的产品,只有一张订单要的话就对上那张订单,收货后自动留给它
    const products = [...new Set(before.lines.map((l) => l.productId))];
    const demands = new Map(await Promise.all(products.map(async (p) => [p, await this.purchase.demands(p)] as const)));
    return this.db.$transaction(async (tx) => {
      const request = await this.lock(tx, id, version);
      if (request.status !== 'OPEN') throw new AppError(422, 'requestClosed');
      const done: string[] = [];
      for (const [i, o] of input.orders.entries()) {
        const quote = request.quotes.find((q) => q.id === o.quoteId && q.status === 'VALID');
        if (!quote) throw fieldError(`orders.${i}.quoteId`, 'reference');
        const lines = o.lineIds.map((lineId) => {
          const line = request.lines.find((l) => l.id === lineId);
          const price = quote.lines.find((l) => l.lineId === lineId);
          if (!line || !price) throw fieldError(`orders.${i}.lineIds`, 'reference');
          const wanted = demands.get(line.productId) ?? [];
          const only = request.lines.filter((l) => l.productId === line.productId).length === 1 && wanted.length === 1;
          return { id: crypto.randomUUID(), productId: line.productId, quantity: line.quantity.toFixed(), unitPrice: price.unitPrice.toFixed(), salesLineId: only ? wanted[0]!.id : null, remark: line.remark };
        });
        const supplier = await tx.supplier.findUniqueOrThrow({ where: { id: quote.supplierId }, select: { paymentTermId: true, contacts: true } });
        const contact = (supplier.contacts as { name?: string }[] | null)?.[0]?.name ?? '';
        const needed = dayOf(request.neededOn);
        const order = await this.purchase.insert(tx, actor, o.id, {
          date: input.date,
          supplierId: quote.supplierId,
          currencyCode: quote.currencyCode,
          paymentTermId: supplier.paymentTermId,
          contactName: contact,
          deliveryDate: quote.leadDays !== null ? addDays(input.date, quote.leadDays) : needed && needed >= input.date ? needed : null,
          internalNote: [request.code, !quote.charges.isZero() && `+ ${quote.charges.toFixed()} ${quote.currencyCode}`, quote.remark].filter(Boolean).join(' · '),
          lines,
        });
        await tx.priceRequestLine.updateMany({ where: { id: { in: o.lineIds } }, data: { quoteId: quote.id, orderId: o.id } });
        done.push(`${quote.supplierName} ${order.code}`);
      }
      await this.bump(tx, request, { status: 'DONE', closedByName: actor.name, closedAt: new Date() });
      const row = await this.find(tx, id);
      await this.audit(tx, actor, row, 'CONVERT', { items: [null, done] });
      return this.shape(tx, row);
    });
  }

  // ───────────── 内部 ─────────────

  private async find(client: Db | Tx, id: string): Promise<Full> {
    if (!idField().safeParse(id).success) throw notFound();
    const row = await client.priceRequest.findUnique({ where: { id }, include: full });
    if (!row) throw notFound();
    return row;
  }
  private async lock(tx: Tx, id: string, version?: number) {
    if (!idField().safeParse(id).success) throw notFound();
    await tx.$queryRaw`SELECT id FROM "PriceRequest" WHERE id = ${id}::uuid FOR UPDATE`;
    const row = await this.find(tx, id);
    if (version !== undefined && row.version !== version) throw conflict();
    return row;
  }
  private bump(tx: Tx, row: Full, data: Prisma.PriceRequestUpdateInput) {
    return tx.priceRequest.update({ where: { id: row.id }, data: { ...data, version: { increment: 1 } } });
  }
  private audit(tx: Tx, actor: Actor, row: Full, action: string, changes: Changes) {
    return writeAudit(tx, actor, { entity: 'price-requests', entityId: row.id, label: row.code, action, changes });
  }

  /** 抄下产品当时的名称和规格 */
  private async lines(tx: Tx, lines: z.output<typeof priceRequestSchema>['lines'], known: string[]) {
    const products = await tx.product.findMany({ where: { id: { in: lines.map((l) => l.productId) } }, include: { unit: { select: { decimals: true } } } });
    return lines.map((l, position) => {
      const p = products.find((x) => x.id === l.productId);
      if (!p) throw fieldError(`lines.${position}.productId`, 'reference');
      if (!p.active && !known.includes(p.id)) throw fieldError(`lines.${position}.productId`, 'referenceInactive');
      if (!hasScale(l.quantity, p.unit.decimals)) throw fieldError(`lines.${position}.quantity`, 'scale');
      return { ...l, position, productCode: p.code, nameZh: p.nameZh, nameEn: p.nameEn, spec: p.spec, unitCode: p.unitCode };
    });
  }

  private async shape(client: Db | Tx, r: Full) {
    const last = await lastPrices(client, r.lines.map((l) => l.productId));
    const today = new Date().toISOString().slice(0, 10);
    const quotes = r.quotes.map((q) => {
      const prices = q.lines.map((l) => {
        const line = r.lines.find((x) => x.id === l.lineId)!;
        return {
          lineId: l.lineId,
          unitPrice: l.unitPrice.toFixed(),
          // 折成本位币比价
          basePrice: l.unitPrice.times(q.rate).toDecimalPlaces(6).toFixed(),
          baseAmount: multiply(multiply(l.unitPrice.toFixed(), line.quantity.toFixed(), 6), q.rate.toFixed(), 2),
          moq: l.moq?.toFixed() ?? null,
          belowMoq: l.moq !== null && l.moq.greaterThan(line.quantity),
        };
      });
      return {
        id: q.id, status: q.status, date: dayOf(q.date), supplierId: q.supplierId, supplierCode: q.supplierCode, supplierName: q.supplierName, currencyCode: q.currencyCode, rate: q.rate.toFixed(),
        validUntil: dayOf(q.validUntil), expired: q.validUntil !== null && dayOf(q.validUntil)! < today, leadDays: q.leadDays, charges: q.charges.toFixed(), remark: q.remark,
        baseCharges: q.charges.times(q.rate).toDecimalPlaces(2).toFixed(), createdByName: q.createdByName, prices,
        baseTotal: sum(prices.map((p) => p.baseAmount)).plus(q.charges.times(q.rate).toDecimalPlaces(2)).toFixed(),
      };
    });
    const { baseCurrencyCode } = await client.company.findUniqueOrThrow({ where: { id: 1 }, select: { baseCurrencyCode: true } });
    return {
      id: r.id, code: r.code, status: r.status, version: r.version, date: dayOf(r.date), neededOn: dayOf(r.neededOn), remark: r.remark, reason: r.reason,
      createdByName: r.createdByName, createdAt: r.createdAt, closedByName: r.closedByName, closedAt: r.closedAt, baseCurrencyCode,
      lines: r.lines.map((l) => ({
        id: l.id, productId: l.productId, productCode: l.productCode, nameZh: l.nameZh, nameEn: l.nameEn, spec: l.spec, unitCode: l.unitCode, quantity: l.quantity.toFixed(), remark: l.remark,
        quoteId: l.quoteId, orderId: l.orderId, orderCode: l.order?.code ?? '', last: last.get(l.productId) ?? null,
      })),
      quotes: quotes.filter((q) => q.status === 'VALID'),
      old: quotes.filter((q) => q.status === 'VOID'),
    };
  }
}

@Controller('purchase/requests')
export class PriceRequestsController {
  constructor(private readonly requests: PriceRequestsService) {}

  @Need('purchase.view')
  @Get()
  list(@Query() query: unknown) {
    return this.requests.list(query);
  }
  @Need('purchase.view')
  @Get(':id')
  get(@Param('id') id: string) {
    return this.requests.get(id);
  }
  @Need('purchase.view')
  @Get(':id/history')
  history(@Param('id') id: string) {
    return this.requests.history(id);
  }
  @Need('purchase.edit')
  @Post()
  create(@CurrentActor() actor: Actor, @Body() body: unknown) {
    return this.requests.create(actor, body);
  }
  @Need('purchase.edit')
  @Patch(':id')
  update(@CurrentActor() actor: Actor, @Param('id') id: string, @Body() body: unknown) {
    return this.requests.update(actor, id, body);
  }
  @Need('purchase.edit')
  @Post(':id/quotes')
  quote(@CurrentActor() actor: Actor, @Param('id') id: string, @Body() body: unknown) {
    return this.requests.quote(actor, id, body);
  }
  @Need('purchase.edit')
  @Post(':id/quotes/:quoteId/void')
  @HttpCode(200)
  voidQuote(@CurrentActor() actor: Actor, @Param('id') id: string, @Param('quoteId') quoteId: string, @Body() body: unknown) {
    return this.requests.voidQuote(actor, id, quoteId, body);
  }
  @Need('purchase.edit')
  @Post(':id/status')
  @HttpCode(200)
  setStatus(@CurrentActor() actor: Actor, @Param('id') id: string, @Body() body: unknown) {
    return this.requests.setStatus(actor, id, body);
  }
  @Need('purchase.edit')
  @Post(':id/award')
  @HttpCode(200)
  award(@CurrentActor() actor: Actor, @Param('id') id: string, @Body() body: unknown) {
    return this.requests.award(actor, id, body);
  }
}
