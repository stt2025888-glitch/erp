import { Body, Controller, Get, HttpCode, Injectable, Param, Post, Query } from '@nestjs/common';
import { day, fitsAmount, id as idField, invoiceUsageSchema, TAX_INVOICE_KINDS, TAX_INVOICE_USAGES, taxInvoiceSchema, text } from '@erp/shared';
import { z } from 'zod';
import { writeAudit, type Actor } from '../audit.js';
import { CurrentActor, Need } from '../auth/auth.guard.js';
import { Db, type Tx } from '../db.js';
import { D, dayOf, sum, toDate } from '../decimal.js';
import { AppError, conflict, fieldError, isUniqueViolation, notFound, parse } from '../errors.js';
import { Prisma } from '../generated/prisma/client.js';
import { receivedByLine } from '../purchase/progress.js';
import { lockBaseCurrency } from '../system/company.js';
import { historyOf, like, lockRefunds, optionQuery, pageQuery, supplierOptions } from './common.js';
import { matchInput, matchLines, plain } from './invoice-match.js';

// 进项发票。规则见 docs/customs.md

const newIdInput = z.object({ id: idField() });
const voidInput = z.object({ version: z.number().int().min(1), reason: text(500) });
const listQuery = pageQuery.extend({
  status: z.enum(['VALID', 'VOID', 'all']).default('VALID'),
  kind: z.enum(TAX_INVOICE_KINDS).optional(),
  usage: z.enum(TAX_INVOICE_USAGES).optional(),
  supplierId: idField().optional(),
  from: day().optional(),
  to: day().optional(),
});
const pendingQuery = pageQuery.extend({ supplierId: idField().optional() });
const lineOptions = optionQuery.extend({ supplierId: idField().optional(), orderId: idField().optional() });

const full = { lines: { orderBy: { position: 'asc' } } } as const satisfies Prisma.TaxInvoiceInclude;
type Full = Prisma.TaxInvoiceGetPayload<{ include: typeof full }>;

/** 有效发票按采购明细合计:开了多少数量、多少含税金额 */
const invoicedSql = Prisma.sql`
  SELECT i."purchaseLineId", sum(i.quantity) AS quantity, sum(i.amount + i.tax) AS total
  FROM "TaxInvoiceLine" i JOIN "TaxInvoice" v ON v.id = i."invoiceId" AND v.status = 'VALID'
  WHERE i."purchaseLineId" IS NOT NULL GROUP BY 1`;
async function invoicedByLine(client: Db | Tx, lineIds: string[]) {
  const rows = await client.taxInvoiceLine.groupBy({ by: ['purchaseLineId'], where: { purchaseLineId: { in: lineIds }, invoice: { status: 'VALID' } }, _sum: { quantity: true } });
  return new Map(rows.map((r) => [r.purchaseLineId!, new D(r._sum.quantity ?? 0)]));
}

@Injectable()
export class TaxInvoicesService {
  constructor(private readonly db: Db) {}

  async list(query: unknown, take?: number) {
    const { page, pageSize, q, status, kind, usage, supplierId, from, to } = parse(listQuery, query);
    const where: Prisma.TaxInvoiceWhereInput = {
      status: status === 'all' ? undefined : status,
      kind,
      usage,
      supplierId,
      date: { ...(from && { gte: toDate(from) }), ...(to && { lte: toDate(to) }) },
      OR: q
        ? [
            { invoiceNo: like(q) },
            { supplierName: like(q) },
            { supplierCode: like(q) },
            { lines: { some: { OR: [{ nameZh: like(q) }, { productCode: like(q) }, { purchaseOrderCode: like(q) }] } } },
          ]
        : undefined,
    };
    const [rows, totals] = await Promise.all([
      this.db.taxInvoice.findMany({ where, include: full, orderBy: [{ date: 'desc' }, { createdAt: 'desc' }], skip: take ? 0 : (page - 1) * pageSize, take: take ?? pageSize }),
      this.db.taxInvoice.aggregate({ where, _count: true, _sum: { amount: true, tax: true, total: true } }),
    ]);
    const used = await this.claimed(rows.flatMap((r) => r.lines.map((l) => l.id)));
    return {
      items: rows.map((r) => ({ ...this.head(r), goods: r.lines.slice(0, 2).map((l) => `${l.productCode} ${l.nameZh}`), lineCount: r.lines.length, orders: [...new Set(r.lines.map((l) => l.purchaseOrderCode).filter(Boolean))], claimed: r.lines.some((l) => used.has(l.id)) })),
      total: totals._count,
      sums: { amount: (totals._sum.amount ?? new D(0)).toFixed(), tax: (totals._sum.tax ?? new D(0)).toFixed(), total: (totals._sum.total ?? new D(0)).toFixed() },
    };
  }

  async get(id: string) {
    const r = await this.find(this.db, id);
    const lineIds = r.lines.flatMap((l) => (l.purchaseLineId ? [l.purchaseLineId] : []));
    const [received, invoiced, used, purchased] = await Promise.all([
      receivedByLine(this.db, lineIds),
      invoicedByLine(this.db, lineIds),
      this.claimed(r.lines.map((l) => l.id)),
      this.db.purchaseLine.findMany({ where: { id: { in: lineIds } }, select: { id: true, nameZh: true } }),
    ]);
    return {
      ...this.head(r),
      lines: r.lines.map((l) => ({
        id: l.id,
        purchaseLineId: l.purchaseLineId,
        purchaseOrderCode: l.purchaseOrderCode,
        productId: l.productId,
        productCode: l.productCode,
        nameZh: l.nameZh,
        unitCode: l.unitCode,
        quantity: l.quantity.toFixed(),
        amount: l.amount.toFixed(),
        taxRate: l.taxRate.toFixed(),
        tax: l.tax.toFixed(),
        claimed: (used.get(l.id) ?? new D(0)).toFixed(),
        /** 开票数量比收到的货多 */
        over: l.purchaseLineId !== null && (invoiced.get(l.purchaseLineId) ?? new D(0)).gt(received.get(l.purchaseLineId) ?? 0),
        /** 采购单上的品名,跟发票不一样时提醒 */
        orderedName: purchased.find((p) => p.id === l.purchaseLineId)?.nameZh ?? '',
      })),
    };
  }

  async history(id: string) {
    await this.find(this.db, id);
    return historyOf(this.db, 'tax-invoices', id);
  }

  /** 货收了、发票还没开齐的采购单。只看本位币的采购单,采购价当作含税价 */
  async pending(query: unknown) {
    const { page, pageSize, q, supplierId } = parse(pendingQuery, query);
    const text = `%${q.replace(/[\\%_]/g, '\\$&')}%`;
    const rows = await this.db.$queryRaw<{ id: string; code: string; date: Date; supplierId: string; supplierName: string; currencyCode: string; received: D; invoiced: D; n: number; missing: D }[]>`
      WITH invoiced AS (${invoicedSql}), moved AS (
        SELECT s."refId", sum(s.quantity) AS quantity, max(d.date) AS "lastOn"
        FROM "StockMove" s JOIN "StockDocument" d ON d.id = s."documentId"
        WHERE d.kind IN ('PURCHASE', 'PURCHASE_RETURN') AND s."refId" IS NOT NULL GROUP BY 1
      ), orders AS (
        SELECT o.id, o.code, o.date, o."supplierId", o."supplierName", o."currencyCode",
          round(sum(COALESCE(m.quantity, 0) * l."unitPrice"), 2) AS received,
          COALESCE(sum(i.total), 0) AS invoiced
        FROM "PurchaseOrder" o
        JOIN "PurchaseLine" l ON l."orderId" = o.id
        LEFT JOIN moved m ON m."refId" = l.id
        LEFT JOIN invoiced i ON i."purchaseLineId" = l.id
        WHERE o.status IN ('EFFECTIVE', 'DONE') AND o."currencyCode" = o."baseCurrencyCode"
          ${supplierId ? Prisma.sql`AND o."supplierId" = ${supplierId}::uuid` : Prisma.empty}
          ${q ? Prisma.sql`AND (o.code ILIKE ${text} OR o."supplierName" ILIKE ${text})` : Prisma.empty}
        GROUP BY o.id
      )
      SELECT *, count(*) OVER ()::int AS n, sum(received - invoiced) OVER () AS missing
      FROM orders WHERE received - invoiced > 1
      ORDER BY date, code LIMIT ${pageSize} OFFSET ${(page - 1) * pageSize}`;
    return {
      items: rows.map(({ n: _, missing: __, ...r }) => ({
        ...r,
        date: dayOf(r.date)!,
        received: new D(r.received).toFixed(),
        invoiced: new D(r.invoiced).toFixed(),
        missing: new D(r.received).minus(r.invoiced).toFixed(),
      })),
      total: rows[0]?.n ?? 0,
      missing: new D(rows[0]?.missing ?? 0).toFixed(),
    };
  }

  /** 录发票时选采购单的明细:还没开票的数量 */
  async purchaseLines(query: unknown) {
    const { q, id, supplierId, orderId } = parse(lineOptions, query);
    const rows = await this.db.purchaseLine.findMany({
      where: id ? { id } : { order: { id: orderId, supplierId, status: { in: ['EFFECTIVE', 'DONE'] } }, OR: [{ productCode: like(q) }, { nameZh: like(q) }, { order: { code: like(q) } }] },
      include: { order: { select: { code: true, supplierId: true, supplierName: true, currencyCode: true, baseCurrencyCode: true } } },
      orderBy: [{ order: { code: 'desc' } }, { position: 'asc' }],
      take: orderId ? 200 : 50,
    });
    const ids = rows.map((r) => r.id);
    const [received, invoiced] = await Promise.all([receivedByLine(this.db, ids), invoicedByLine(this.db, ids)]);
    return rows.map((r) => {
      const got = received.get(r.id) ?? new D(0);
      return {
        id: r.id,
        active: true,
        orderCode: r.order.code,
        supplierId: r.order.supplierId,
        supplierName: r.order.supplierName,
        productId: r.productId,
        productCode: r.productCode,
        nameZh: r.nameZh,
        unitCode: r.unitCode,
        /** 含税单价;外币采购的不带价 */
        unitPrice: r.order.currencyCode === r.order.baseCurrencyCode ? r.unitPrice.toFixed() : null,
        received: got.toFixed(),
        left: D.max(got.minus(invoiced.get(r.id) ?? 0), 0).toFixed(),
      };
    });
  }

  /** 从税务平台导入前先对一遍:录过没有、是哪家供应商、每行是哪张采购单的货。只查不改 */
  async match(body: unknown) {
    const { invoices } = parse(matchInput, body);
    const [recorded, suppliers] = await Promise.all([
      this.db.taxInvoice.findMany({ where: { status: 'VALID', invoiceNo: { in: invoices.map((i) => i.invoiceNo) } }, select: { id: true, invoiceNo: true } }),
      this.db.supplier.findMany({ select: { id: true, code: true, name: true, taxNo: true, active: true }, orderBy: [{ active: 'desc' }, { code: 'asc' }] }),
    ]);
    const supplierOf = (i: (typeof invoices)[number]) =>
      i.supplierId
        ? suppliers.find((s) => s.id === i.supplierId)
        : (suppliers.find((s) => s.taxNo && plain(s.taxNo) === plain(i.sellerTaxNo)) ?? suppliers.find((s) => plain(s.name) === plain(i.sellerName)));
    const found = invoices.map((i) => ({ i, recorded: recorded.find((r) => r.invoiceNo === i.invoiceNo), supplier: supplierOf(i) }));
    const open = found.filter((f) => !f.recorded && f.supplier);
    // 收了货还没开完票的采购明细,先下单的在前
    const rows = open.length
      ? await this.db.$queryRaw<{ id: string; supplierId: string; orderCode: string; productId: string; productCode: string; nameZh: string; spec: string; unitCode: string; unitPrice: D | null; left: D }[]>`
        WITH invoiced AS (${invoicedSql}), moved AS (
          SELECT s."refId", sum(s.quantity) AS quantity FROM "StockMove" s JOIN "StockDocument" d ON d.id = s."documentId"
          WHERE d.kind IN ('PURCHASE', 'PURCHASE_RETURN') AND s."refId" IS NOT NULL GROUP BY 1)
        SELECT l.id, o."supplierId", o.code AS "orderCode", l."productId", l."productCode", l."nameZh", l.spec, l."unitCode",
          CASE WHEN o."currencyCode" = o."baseCurrencyCode" THEN l."unitPrice" END AS "unitPrice", m.quantity - COALESCE(i.quantity, 0) AS left
        FROM "PurchaseLine" l JOIN "PurchaseOrder" o ON o.id = l."orderId" JOIN moved m ON m."refId" = l.id LEFT JOIN invoiced i ON i."purchaseLineId" = l.id
        WHERE o.status IN ('EFFECTIVE', 'DONE') AND o."supplierId" = ANY(${[...new Set(open.map((f) => f.supplier!.id))]}::uuid[]) AND m.quantity > COALESCE(i.quantity, 0)
        ORDER BY o.date, o.code, l.position`
      : [];
    const candidates = rows.map((r) => ({ ...r, unitPrice: r.unitPrice && new D(r.unitPrice).toFixed(), left: new D(r.left).toFixed() }));
    // 先开的发票先配
    const queue = open.flatMap((f) => f.i.lines.map((l, at) => ({ ...l, at, invoiceNo: f.i.invoiceNo, date: f.i.date, supplierId: f.supplier!.id }))).sort((a, b) => a.date.localeCompare(b.date) || a.invoiceNo.localeCompare(b.invoiceNo) || a.at - b.at);
    const matched = new Map(matchLines(queue, candidates).map((m, n) => [`${queue[n]!.invoiceNo}|${queue[n]!.at}`, m]));
    return found.map(({ i, recorded: r, supplier: s }) => ({
      invoiceNo: i.invoiceNo,
      recordedId: r?.id ?? null,
      supplier: s ? { id: s.id, code: s.code, name: s.name } : null,
      lines: i.lines.map((_, at) => {
        const m = matched.get(`${i.invoiceNo}|${at}`);
        const c = m && candidates.find((x) => x.id === m.purchaseLineId)!;
        return m && c ? { ...m, productId: c.productId, productCode: c.productCode, orderCode: c.orderCode, nameZh: c.nameZh, unitCode: c.unitCode } : null;
      }),
    }));
  }

  products(query: unknown) {
    const { q, id } = parse(optionQuery, query);
    return this.db.product.findMany({
      where: id ? { id } : { active: true, OR: [{ code: like(q) }, { nameZh: like(q) }] },
      select: { id: true, code: true, nameZh: true, unitCode: true, active: true },
      orderBy: { code: 'asc' },
      take: 30,
    });
  }

  async create(actor: Actor, body: unknown) {
    const { id } = parse(newIdInput, body);
    const input = parse(taxInvoiceSchema, body);
    const existing = async () => {
      const row = await this.db.taxInvoice.findUnique({ where: { id } });
      if (row && row.createdById !== actor.id) throw conflict();
      return row && this.get(id);
    };
    const created = await existing();
    if (created) return created;
    try {
      await this.db.$transaction(async (tx) => {
        await lockBaseCurrency(tx);
        const { baseCurrencyCode } = await tx.company.findUniqueOrThrow({ where: { id: 1 } });
        const supplier = await tx.supplier.findUnique({ where: { id: input.supplierId } });
        if (!supplier) throw fieldError('supplierId', 'reference');
        const bought = await tx.purchaseLine.findMany({
          where: { id: { in: input.lines.flatMap((l) => l.purchaseLineId ?? []) } },
          include: { order: { select: { code: true, supplierId: true, status: true } } },
        });
        const products = await tx.product.findMany({ where: { id: { in: input.lines.map((l) => l.productId) } }, select: { id: true, code: true, unitCode: true } });
        const lines = input.lines.map((l, i) => {
          const product = products.find((p) => p.id === l.productId);
          if (!product) throw fieldError(`lines.${i}.productId`, 'reference');
          const from = l.purchaseLineId ? bought.find((b) => b.id === l.purchaseLineId) : undefined;
          if (l.purchaseLineId && (!from || from.productId !== l.productId || from.order.supplierId !== input.supplierId || !['EFFECTIVE', 'DONE'].includes(from.order.status))) {
            throw fieldError(`lines.${i}.purchaseLineId`, 'reference');
          }
          return { ...l, invoiceId: id, position: i + 1, productCode: product.code, unitCode: from?.unitCode ?? product.unitCode, purchaseOrderCode: from?.order.code ?? '', salesLineId: from?.salesLineId ?? null };
        });
        const amount = sum(input.lines.map((l) => l.amount));
        const tax = sum(input.lines.map((l) => l.tax));
        const total = amount.plus(tax);
        if (!fitsAmount(total.toFixed())) throw new AppError(422, 'salesTooLarge');
        await tx.taxInvoice.create({
          data: {
            id,
            invoiceNo: input.invoiceNo,
            kind: input.kind,
            date: toDate(input.date),
            supplierId: supplier.id,
            supplierCode: supplier.code,
            supplierName: supplier.name,
            baseCurrencyCode,
            amount,
            tax,
            total,
            remark: input.remark,
            createdById: actor.id,
            createdByName: actor.name,
          },
        });
        await tx.taxInvoiceLine.createMany({ data: lines });
        await writeAudit(tx, actor, {
          entity: 'tax-invoices',
          entityId: id,
          label: `${input.invoiceNo} ${supplier.name}`,
          action: 'CREATE',
          changes: {
            invoiceKind: [null, input.kind],
            date: [null, input.date],
            amount: [null, `${amount.toFixed()} ${baseCurrencyCode}`],
            tax: [null, tax.toFixed()],
            invoiceLines: [null, lines.map((l) => `${l.productCode} ${l.nameZh} / ${l.quantity} ${l.unitCode} / ${l.amount} / ${l.taxRate}%${l.purchaseOrderCode && ` / ${l.purchaseOrderCode}`}`)],
            ...(input.remark && { remark: [null, input.remark] }),
          },
        });
      });
    } catch (e) {
      const row = isUniqueViolation(e) ? await existing() : null;
      if (row) return row;
      throw e;
    }
    return this.get(id);
  }

  /** 在税务平台勾选以后标记用途 */
  async mark(actor: Actor, body: unknown) {
    const { items, usage, usageOn } = parse(invoiceUsageSchema, body);
    await this.db.$transaction(async (tx) => {
      await lockRefunds(tx);
      for (const { id, version } of items) {
        const row = await this.find(tx, id);
        if (row.version !== version) throw conflict();
        if (row.status !== 'VALID') throw new AppError(422, 'salesStatus');
        if (row.kind === 'NORMAL' && usage !== 'NONE') throw new AppError(422, 'normalNoRefund');
        if (row.usage === usage && dayOf(row.usageOn) === usageOn) continue;
        if (usage !== 'REFUND') await this.rejectClaimed(tx, row, usage === 'DEDUCT' ? ['DRAFT', 'SUBMITTED', 'APPROVED', 'REFUNDED'] : ['SUBMITTED', 'APPROVED', 'REFUNDED']);
        const { count } = await tx.taxInvoice.updateMany({ where: { id, version }, data: { usage, usageOn: usage === 'NONE' || !usageOn ? null : toDate(usageOn), version: { increment: 1 } } });
        if (count === 0) throw conflict();
        await writeAudit(tx, actor, { entity: 'tax-invoices', entityId: id, label: `${row.invoiceNo} ${row.supplierName}`, action: 'UPDATE', changes: { invoiceUsage: [row.usage, usage], usageOn: [dayOf(row.usageOn), usage === 'NONE' ? null : usageOn] } });
      }
    });
    return { ok: true };
  }

  async void(actor: Actor, id: string, body: unknown) {
    const { version, reason } = parse(voidInput, body);
    await this.db.$transaction(async (tx) => {
      await lockRefunds(tx);
      const row = await this.find(tx, id);
      if (row.version !== version) throw conflict();
      if (row.status !== 'VALID') throw new AppError(422, 'salesStatus');
      await this.rejectClaimed(tx, row, ['DRAFT', 'SUBMITTED', 'APPROVED', 'REFUNDED']);
      const { count } = await tx.taxInvoice.updateMany({ where: { id, version }, data: { status: 'VOID', voidReason: reason, voidedByName: actor.name, voidedAt: new Date(), version: { increment: 1 } } });
      if (count === 0) throw conflict();
      await writeAudit(tx, actor, { entity: 'tax-invoices', entityId: id, label: `${row.invoiceNo} ${row.supplierName}`, action: 'VOID', changes: { note: [null, reason] } });
    });
    return this.get(id);
  }

  // ───────────── 内部 ─────────────

  private async rejectClaimed(tx: Tx, row: Full, statuses: string[]) {
    const line = await tx.refundClaimLine.findFirst({ where: { invoiceLineId: { in: row.lines.map((l) => l.id) }, claim: { status: { in: statuses } } }, select: { id: true } });
    if (line) throw new AppError(422, 'invoiceClaimed');
  }
  /** 每行已经配进退税申报的数量 */
  private async claimed(lineIds: string[]) {
    const rows = await this.db.refundClaimLine.groupBy({ by: ['invoiceLineId'], where: { invoiceLineId: { in: lineIds }, claim: { status: { not: 'VOID' } } }, _sum: { quantity: true } });
    return new Map(rows.map((r) => [r.invoiceLineId!, new D(r._sum.quantity ?? 0)]));
  }
  private head(r: Full) {
    return {
      id: r.id,
      invoiceNo: r.invoiceNo,
      kind: r.kind,
      status: r.status,
      date: dayOf(r.date)!,
      supplierId: r.supplierId,
      supplierCode: r.supplierCode,
      supplierName: r.supplierName,
      baseCurrencyCode: r.baseCurrencyCode,
      amount: r.amount.toFixed(),
      tax: r.tax.toFixed(),
      total: r.total.toFixed(),
      usage: r.usage,
      usageOn: dayOf(r.usageOn),
      remark: r.remark,
      version: r.version,
      createdByName: r.createdByName,
      createdAt: r.createdAt,
      voidReason: r.voidReason,
      voidedByName: r.voidedByName,
      voidedAt: r.voidedAt,
    };
  }
  private async find(client: Db | Tx, id: string): Promise<Full> {
    if (!idField().safeParse(id).success) throw notFound();
    const row = await client.taxInvoice.findUnique({ where: { id }, include: full });
    if (!row) throw notFound();
    return row;
  }
}

@Controller('tax-invoices')
export class TaxInvoicesController {
  constructor(
    private readonly invoices: TaxInvoicesService,
    private readonly db: Db,
  ) {}

  @Need('taxInvoice.view')
  @Get()
  list(@Query() query: unknown) {
    return this.invoices.list(query);
  }

  @Need('taxInvoice.view')
  @Get('pending')
  pending(@Query() query: unknown) {
    return this.invoices.pending(query);
  }

  @Need('taxInvoice.view')
  @Get('options/suppliers')
  suppliers(@Query() query: unknown) {
    return supplierOptions(this.db, query);
  }

  @Need('taxInvoice.edit')
  @Get('options/purchase-lines')
  purchaseLines(@Query() query: unknown) {
    return this.invoices.purchaseLines(query);
  }

  @Need('taxInvoice.edit')
  @Get('options/products')
  products(@Query() query: unknown) {
    return this.invoices.products(query);
  }

  @Need('taxInvoice.view')
  @Get(':id')
  get(@Param('id') id: string) {
    return this.invoices.get(id);
  }

  @Need('taxInvoice.view')
  @Get(':id/history')
  history(@Param('id') id: string) {
    return this.invoices.history(id);
  }

  @Need('taxInvoice.edit')
  @Post()
  create(@CurrentActor() actor: Actor, @Body() body: unknown) {
    return this.invoices.create(actor, body);
  }

  @Need('taxInvoice.edit')
  @Post('match')
  @HttpCode(200)
  match(@Body() body: unknown) {
    return this.invoices.match(body);
  }

  @Need('taxInvoice.edit')
  @Post('usage')
  @HttpCode(200)
  mark(@CurrentActor() actor: Actor, @Body() body: unknown) {
    return this.invoices.mark(actor, body);
  }

  @Need('taxInvoice.edit')
  @Post(':id/void')
  @HttpCode(200)
  void(@CurrentActor() actor: Actor, @Param('id') id: string, @Body() body: unknown) {
    return this.invoices.void(actor, id, body);
  }
}
