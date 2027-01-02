import { Body, Controller, Get, HttpCode, Injectable, Param, Post, Query } from '@nestjs/common';
import { day, EXPENSE_TYPES, expenseSchema, fitsAmount, hasScale, id as idField, voidSchema } from '@erp/shared';
import { z } from 'zod';
import { toAuditEntry, writeAudit, type Actor } from '../audit.js';
import { CurrentActor, Need } from '../auth/auth.guard.js';
import { Db, type Tx } from '../db.js';
import { D, dayOf, toDate } from '../decimal.js';
import { AppError, conflict, fieldError, isUniqueViolation, notFound, parse } from '../errors.js';
import type { Prisma } from '../generated/prisma/client.js';
import { nextCode } from '../numbering.js';
import { countOperations } from '../production/progress.js';
import { findRate } from '../rates.js';
import { checkOpenDate } from '../stock/ledger.js';
import { lockBaseCurrency } from '../system/company.js';

// 费用:运费、报关费、佣金等。可以算到一张发货单或订单的利润里。规则见 docs/finance.md

const newIdInput = z.object({ id: idField() });
const listQuery = z.object({
  page: z.coerce.number().int().min(1).max(1_000_000).default(1),
  pageSize: z.coerce.number().int().min(1).max(100).default(20),
  q: z.string().trim().max(100).default(''),
  status: z.enum(['VOID', 'all']).optional(),
  type: z.enum(EXPENSE_TYPES).optional(),
  shipmentId: idField().optional(),
  operationId: idField().optional(),
  from: day().optional(),
  to: day().optional(),
});
const optionQuery = z.object({ q: z.string().trim().max(100).default(''), id: idField().optional() });
const full = { payments: { where: { payment: { status: 'VALID' } }, select: { amount: true } } } as const satisfies Prisma.ExpenseInclude;
type Full = Prisma.ExpenseGetPayload<{ include: typeof full }>;

const serialize = (e: Full) => ({
  id: e.id,
  code: e.code,
  status: e.status,
  date: dayOf(e.date),
  type: e.type,
  supplierId: e.supplierId,
  payeeName: e.payeeName,
  currencyCode: e.currencyCode,
  amount: e.amount.toFixed(),
  baseCurrencyCode: e.baseCurrencyCode,
  rate: e.rate.toFixed(),
  baseAmount: e.baseAmount.toFixed(),
  dueDate: dayOf(e.dueDate),
  reference: e.reference,
  shipmentId: e.shipmentId,
  orderId: e.orderId,
  operationId: e.operationId,
  targetCode: e.targetCode,
  remark: e.remark,
  paid: e.payments.reduce((s, p) => s.plus(p.amount), new D(0)).toFixed(),
  version: e.version,
  createdByName: e.createdByName,
  createdAt: e.createdAt,
  voidReason: e.voidReason,
  voidedByName: e.voidedByName,
  voidedAt: e.voidedAt,
});

@Injectable()
export class ExpensesService {
  constructor(private readonly db: Db) {}

  /** take 给导出用:不分页,从头取这么多条 */
  async list(query: unknown, take?: number) {
    const { page, pageSize, q, status, type, shipmentId, operationId, from, to } = parse(listQuery, query);
    const contains = { contains: q, mode: 'insensitive' as const };
    const where: Prisma.ExpenseWhereInput = {
      ...(status === 'all' ? {} : { status: status ?? 'VALID' }),
      type,
      shipmentId,
      operationId,
      ...((from || to) && { date: { ...(from && { gte: toDate(from) }), ...(to && { lte: toDate(to) }) } }),
      ...(q && { OR: [{ code: contains }, { payeeName: contains }, { reference: contains }, { remark: contains }, { targetCode: contains }] }),
    };
    const [rows, total, totals] = await Promise.all([
      this.db.expense.findMany({ where, include: full, orderBy: [{ date: 'desc' }, { code: 'desc' }], skip: take ? 0 : (page - 1) * pageSize, take: take ?? pageSize }),
      this.db.expense.count({ where }),
      this.db.expense.aggregate({ where, _sum: { baseAmount: true } }),
    ]);
    return { items: rows.map(serialize), total, baseTotal: totals._sum.baseAmount?.toFixed() ?? '0' };
  }

  async get(id: string) {
    return serialize(await this.find(this.db, id));
  }

  async history(id: string) {
    await this.find(this.db, id);
    const rows = await this.db.auditLog.findMany({ where: { entity: 'expenses', entityId: id }, orderBy: { id: 'desc' }, take: 50 });
    return rows.map(toAuditEntry);
  }

  /** 算到哪张发货单或订单。只给单号和客户名称,不带金额 */
  async targets(kind: 'shipments' | 'orders', query: unknown) {
    const { q, id } = parse(optionQuery, query);
    const contains = { contains: q, mode: 'insensitive' as const };
    const search = { OR: [{ code: contains }, { customerName: contains }] };
    const args = { select: { id: true, code: true, customerName: true, status: true }, orderBy: { code: 'desc' as const }, take: 30 };
    const rows =
      kind === 'shipments'
        ? await this.db.shipment.findMany({ where: id ? { id } : { status: { in: ['READY', 'SHIPPED'] }, ...search }, ...args })
        : await this.db.salesDocument.findMany({ where: { kind: 'ORDER', ...(id ? { id } : { status: { in: ['EFFECTIVE', 'DONE'] }, ...search }) }, ...args });
    return rows.map(({ status, ...r }) => ({ ...r, active: status !== 'VOID' }));
  }

  /** 等着结的外加工费:收回来了、还没登记过加工费的工序。带出发出、收回和报废的数量,对得上再结 */
  async processing(query: unknown) {
    const { q, id } = parse(optionQuery, query);
    const contains = { contains: q, mode: 'insensitive' as const };
    const rows = await this.db.productionOperation.findMany({
      where: id
        ? { id }
        : {
            type: 'OUTSOURCED',
            order: { status: { in: ['EFFECTIVE', 'DONE'] } },
            reports: { some: { kind: 'RECEIVE', status: 'VALID' } },
            expenses: { none: { status: 'VALID' } },
            OR: [{ name: contains }, { supplierName: contains }, { order: { OR: [{ code: contains }, { productCode: contains }, { nameZh: contains }] } }],
          },
      include: { order: true, reports: true },
      orderBy: { order: { code: 'asc' } },
      take: 50,
    });
    const currencies = await this.db.currency.findMany({ select: { code: true, decimals: true } });
    return rows.map((o) => {
      const c = countOperations(o.order.quantity, [o], o.reports).get(o.id)!;
      const decimals = currencies.find((x) => x.code === o.currencyCode)?.decimals ?? 2;
      return {
        id: o.id,
        name: o.name,
        active: o.order.status !== 'VOID',
        orderId: o.orderId,
        code: o.order.code,
        productCode: o.order.productCode,
        nameZh: o.order.nameZh,
        nameEn: o.order.nameEn,
        unitCode: o.order.unitCode,
        supplierId: o.supplierId,
        supplierName: o.supplierName,
        sent: c.sent.toFixed(),
        good: c.good.toFixed(),
        scrap: c.scrap.toFixed(),
        outside: c.sent.minus(c.good).minus(c.scrap).toFixed(),
        unitFee: o.unitFee?.toFixed() ?? null,
        currencyCode: o.currencyCode,
        amount: o.unitFee ? new D(o.unitFee).times(c.good).toDecimalPlaces(decimals).toFixed() : null,
      };
    });
  }

  /** 收款方。只给编号和名称 */
  async suppliers(query: unknown) {
    const { q, id } = parse(optionQuery, query);
    const contains = { contains: q, mode: 'insensitive' as const };
    return this.db.supplier.findMany({
      where: id ? { id } : { active: true, OR: [{ code: contains }, { name: contains }, { nameEn: contains }, { shortName: contains }] },
      select: { id: true, code: true, name: true, active: true },
      orderBy: { code: 'asc' },
      take: 30,
    });
  }

  async create(actor: Actor, body: unknown) {
    const { id } = parse(newIdInput, body);
    parse(expenseSchema, body);
    const existing = async () => {
      const row = await this.db.expense.findUnique({ where: { id }, include: full });
      if (row && row.createdById !== actor.id) throw conflict();
      return row && serialize(row);
    };
    const created = await existing();
    if (created) return created;
    try {
      return await this.db.$transaction((tx) => this.insert(tx, actor, id, body));
    } catch (e) {
      const row = isUniqueViolation(e) ? await existing() : null;
      if (row) return row;
      throw e;
    }
  }

  /** 在已有的事务里登记一笔费用。货代账单一次录几笔也用它 */
  async insert(tx: Tx, actor: Actor, id: string, body: unknown) {
    const input = parse(expenseSchema, body);
    await checkOpenDate(tx, input.date);
    await lockBaseCurrency(tx);
    const company = await tx.company.findUniqueOrThrow({ where: { id: 1 }, include: { baseCurrency: true } });
    const currency = await tx.currency.findUnique({ where: { code: input.currencyCode } });
    if (!currency) throw fieldError('currencyCode', 'reference');
    if (!hasScale(input.amount, currency.decimals)) throw fieldError('amount', 'scale');
    const supplier = input.supplierId ? await tx.supplier.findUnique({ where: { id: input.supplierId } }) : null;
    if (input.supplierId && !supplier) throw fieldError('supplierId', 'reference');
    if (supplier && !supplier.active) throw fieldError('supplierId', 'referenceInactive');
    const shipment = input.shipmentId ? await tx.shipment.findUnique({ where: { id: input.shipmentId } }) : null;
    if (input.shipmentId && !['READY', 'SHIPPED'].includes(shipment?.status ?? '')) throw fieldError('shipmentId', 'reference');
    const order = input.orderId ? await tx.salesDocument.findFirst({ where: { id: input.orderId, kind: 'ORDER' } }) : null;
    if (input.orderId && !['EFFECTIVE', 'DONE'].includes(order?.status ?? '')) throw fieldError('orderId', 'reference');
    const operation = input.operationId ? await tx.productionOperation.findFirst({ where: { id: input.operationId, type: 'OUTSOURCED' }, include: { order: true } }) : null;
    if (input.operationId && !['EFFECTIVE', 'DONE'].includes(operation?.order.status ?? '')) throw fieldError('operationId', 'reference');
    if (operation?.supplierId && operation.supplierId !== input.supplierId) throw fieldError('supplierId', 'expenseSupplier');
    const rate = input.currencyCode === company.baseCurrencyCode ? '1' : (input.rate ?? (await findRate(tx, input.currencyCode, company.baseCurrencyCode, input.date)).rate);
    if (rate === null) throw fieldError('rate', 'rateMissing');
    const baseAmount = new D(input.amount).times(rate).toDecimalPlaces(company.baseCurrency.decimals);
    if (!fitsAmount(baseAmount.toFixed())) throw new AppError(422, 'salesTooLarge');
    const code = await nextCode(tx, 'EX', input.date);
    const payeeName = supplier?.name ?? input.payeeName;
    const targetCode = shipment?.code ?? order?.code ?? operation?.order.code ?? '';
    const row = await tx.expense.create({
      data: {
        ...input,
        id,
        code,
        date: toDate(input.date),
        dueDate: input.dueDate ? toDate(input.dueDate) : null,
        payeeName,
        baseCurrencyCode: company.baseCurrencyCode,
        rate,
        baseAmount,
        targetCode,
        createdById: actor.id,
        createdByName: actor.name,
      },
      include: full,
    });
    await writeAudit(tx, actor, {
      entity: 'expenses',
      entityId: id,
      label: `${code} ${payeeName}`,
      action: 'CREATE',
      changes: {
        date: [null, input.date],
        expenseType: [null, input.type],
        amount: [null, `${input.amount} ${input.currencyCode}`],
        rate: [null, rate],
        ...(targetCode && { expenseTarget: [null, targetCode] }),
        ...(input.dueDate && { dueDate: [null, input.dueDate] }),
        ...(input.reference && { reference: [null, input.reference] }),
        ...(input.remark && { remark: [null, input.remark] }),
      },
    });
    return serialize(row);
  }

  async void(actor: Actor, id: string, body: unknown) {
    const { version, reason } = parse(voidSchema, body);
    return this.db.$transaction(async (tx) => {
      // 报销单生成的费用要从报销单作废,不然两边对不上
      if (idField().safeParse(id).success && (await tx.expenseClaimLine.count({ where: { expenseId: id } }))) throw new AppError(422, 'expenseFromClaim');
      return this.cancel(tx, actor, id, reason, version);
    });
  }

  /** 在已有的事务里作废一笔费用。作废报销单也用它 */
  async cancel(tx: Tx, actor: Actor, id: string, reason: string, version?: number) {
    if (!idField().safeParse(id).success) throw notFound();
    await tx.$queryRaw`SELECT id FROM "Expense" WHERE id = ${id}::uuid FOR UPDATE`;
    const before = await this.find(tx, id);
    if (before.status === 'VOID') throw new AppError(422, 'salesStatus');
    if (before.payments.length) throw new AppError(422, 'expensePaid');
    await checkOpenDate(tx, dayOf(before.date)!, 'reason');
    const { count } = await tx.expense.updateMany({
      where: { id, version, status: 'VALID' },
      data: { status: 'VOID', version: { increment: 1 }, voidReason: reason, voidedByName: actor.name, voidedAt: new Date() },
    });
    if (count === 0) throw conflict();
    await writeAudit(tx, actor, { entity: 'expenses', entityId: id, label: `${before.code} ${before.payeeName}`, action: 'VOID', changes: { reason: [null, reason] } });
    return serialize(await this.find(tx, id));
  }

  private async find(client: Db | Tx, id: string): Promise<Full> {
    if (!idField().safeParse(id).success) throw notFound();
    const row = await client.expense.findUnique({ where: { id }, include: full });
    if (!row) throw notFound();
    return row;
  }
}

@Controller('finance/expenses')
export class ExpensesController {
  constructor(private readonly expenses: ExpensesService) {}

  @Need('expense.view')
  @Get()
  list(@Query() query: unknown) {
    return this.expenses.list(query);
  }

  @Need('expense.edit')
  @Get('options/shipments')
  shipments(@Query() query: unknown) {
    return this.expenses.targets('shipments', query);
  }

  @Need('expense.edit', 'supplier.view')
  @Get('options/suppliers')
  suppliers(@Query() query: unknown) {
    return this.expenses.suppliers(query);
  }

  @Need('expense.edit', 'bom.cost')
  @Get('options/processing')
  processing(@Query() query: unknown) {
    return this.expenses.processing(query);
  }

  @Need('expense.edit')
  @Get('options/orders')
  orders(@Query() query: unknown) {
    return this.expenses.targets('orders', query);
  }

  @Need('expense.view')
  @Get(':id')
  get(@Param('id') id: string) {
    return this.expenses.get(id);
  }

  @Need('expense.view')
  @Get(':id/history')
  history(@Param('id') id: string) {
    return this.expenses.history(id);
  }

  @Need('expense.edit')
  @Post()
  create(@CurrentActor() actor: Actor, @Body() body: unknown) {
    return this.expenses.create(actor, body);
  }

  @Need('expense.edit')
  @Post(':id/void')
  @HttpCode(200)
  void(@CurrentActor() actor: Actor, @Param('id') id: string, @Body() body: unknown) {
    return this.expenses.void(actor, id, body);
  }
}
