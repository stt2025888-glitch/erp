import { Body, Controller, Get, HttpCode, Injectable, Param, Patch, Post, Query } from '@nestjs/common';
import { day, id as idField, INQUIRY_VIEWS, inquiryCloseSchema, inquiryQuoteSchema, inquirySchema, salesSchema, text } from '@erp/shared';
import { z } from 'zod';
import { diff, toAuditEntry, writeAudit, type Actor } from '../audit.js';
import { CurrentActor, Need } from '../auth/auth.guard.js';
import { ownerScope } from '../auth/scope.js';
import { Db, type Tx } from '../db.js';
import { AppError, conflict, fieldError, isUniqueViolation, notFound, parse } from '../errors.js';
import type { Prisma } from '../generated/prisma/client.js';
import { canOwnCustomers, ownerRoles } from '../master/registry.js';
import { SalesService } from './sales.js';
import { customerOptions } from './samples.js';

// 询盘:待处理 → 做成报价单,或写明原因不报价。规则见 docs/sales.md

const createInput = z.object({ id: idField() });
const versionInput = z.object({ version: z.number().int().min(1) });
const voidInput = versionInput.extend({ reason: text(500) });
const listQuery = z.object({
  page: z.coerce.number().int().min(1).max(1_000_000).default(1),
  pageSize: z.coerce.number().int().min(1).max(100).default(20),
  q: z.string().trim().max(100).default(''),
  status: z.enum(INQUIRY_VIEWS).default('OPEN'),
  customerId: idField().optional(),
  /** 使用者那里的今天 */
  today: day().default(() => new Date().toISOString().slice(0, 10)),
});

const full = {
  owner: { select: { name: true } },
  customer: { select: { code: true, owner: { select: { name: true } } } },
  quotation: { select: { id: true, code: true, status: true } },
} as const satisfies Prisma.InquiryInclude;
type FullInquiry = Prisma.InquiryGetPayload<{ include: typeof full }>;

const dayOf = (d: Date) => d.toISOString().slice(0, 10);
const toDate = (d: string) => new Date(`${d}T00:00:00Z`);
const serialize = ({ createdById: _, owner, customer, ...r }: FullInquiry) => ({
  ...r,
  date: dayOf(r.date),
  replyBy: dayOf(r.replyBy),
  ownerName: customer?.owner.name ?? owner.name,
  customerCode: customer?.code ?? null,
});
const describe = (r: ReturnType<typeof serialize>) => ({
  companyName: [r.customerCode, r.companyName].filter(Boolean).join(' '),
  date: r.date,
  replyBy: r.replyBy,
  source: r.source,
  contactName: r.contactName,
  contact: r.contact,
  reference: r.reference,
  need: r.need,
  ownerId: r.ownerName,
  quotationId: r.quotation?.code ?? null,
  closeReason: r.closeReason,
  note: r.note,
});
/** 有客户的跟客户的范围走(客户换人负责时一起换),还没有客户的看询盘自己的负责人 */
const scope = (actor: Actor): Prisma.InquiryWhereInput => ({
  OR: [{ customerId: null, ...ownerScope(actor, 'customer') }, { customer: { is: ownerScope(actor, 'customer') } }],
});

@Injectable()
export class InquiriesService {
  constructor(
    private readonly db: Db,
    private readonly sales: SalesService,
  ) {}

  /** take 给导出用:不分页,从头取这么多条 */
  async list(actor: Actor, query: unknown, take?: number) {
    const { page, pageSize, q, status, customerId, today } = parse(listQuery, query);
    const contains = { contains: q, mode: 'insensitive' as const };
    const where: Prisma.InquiryWhereInput = {
      customerId,
      AND: [
        scope(actor),
        status === 'LATE' ? { status: 'OPEN', replyBy: { lt: toDate(today) } } : status === 'ALL' ? { status: { not: 'VOID' } } : { status },
        q ? { OR: [{ code: contains }, { companyName: contains }, { contactName: contains }, { contact: contains }, { reference: contains }, { need: contains }] } : {},
      ],
    };
    const [rows, total] = await Promise.all([
      this.db.inquiry.findMany({
        where,
        include: full,
        // 待处理的按回复日期,越急的越前面
        orderBy: ['OPEN', 'LATE'].includes(status) ? [{ replyBy: 'asc' }, { code: 'asc' }] : [{ date: 'desc' }, { code: 'desc' }],
        skip: take ? 0 : (page - 1) * pageSize,
        take: take ?? pageSize,
      }),
      this.db.inquiry.count({ where }),
    ]);
    return { items: rows.map(serialize), total };
  }

  async get(actor: Actor, id: string) {
    return serialize(await this.find(this.db, actor, id));
  }

  async history(actor: Actor, id: string) {
    await this.find(this.db, actor, id);
    const rows = await this.db.auditLog.findMany({ where: { entity: 'inquiries', entityId: id }, orderBy: { id: 'desc' }, take: 200 });
    return rows.map(toAuditEntry);
  }

  customers(actor: Actor, query: unknown) {
    return customerOptions(this.db, actor, query);
  }

  async create(actor: Actor, body: unknown) {
    const { id } = parse(createInput, body);
    const input = parse(inquirySchema, body);
    const alreadyCreated = async () => {
      const row = await this.db.inquiry.findUnique({ where: { id }, include: full });
      if (row && row.createdById !== actor.id) throw conflict();
      return row && serialize(row);
    };
    const created = await alreadyCreated();
    if (created) return created;
    try {
      return await this.db.$transaction(async (tx) => {
        const data = await this.resolve(tx, actor, input, null);
        const row = await tx.inquiry.create({
          data: { ...data, id, code: await this.nextCode(tx, input.date), createdById: actor.id, createdByName: actor.name },
          include: full,
        });
        await this.audit(tx, actor, row, 'CREATE', diff(null, describe(serialize(row))));
        return serialize(row);
      });
    } catch (e) {
      const row = isUniqueViolation(e) ? await alreadyCreated() : null;
      if (row) return row;
      throw e;
    }
  }

  async update(actor: Actor, id: string, body: unknown) {
    const input = parse(inquirySchema, body);
    return this.change(actor, id, body, ['OPEN'], 'UPDATE', (tx, row) => this.resolve(tx, actor, input, row));
  }

  async close(actor: Actor, id: string, body: unknown) {
    const input = parse(inquiryCloseSchema, body);
    return this.change(actor, id, body, ['OPEN'], 'INQUIRY_CLOSE', async () => ({ ...input, status: 'CLOSED' }));
  }

  async reopen(actor: Actor, id: string, body: unknown) {
    return this.change(actor, id, body, ['CLOSED'], 'INQUIRY_REOPEN', async () => ({ status: 'OPEN', closeReason: null, note: '' }));
  }

  async void(actor: Actor, id: string, body: unknown) {
    const { reason } = parse(voidInput, body);
    // 做过报价单的有用,只能把报价单标为没成交
    return this.change(actor, id, body, ['OPEN', 'CLOSED'], 'VOID', async () => ({ status: 'VOID', note: reason }));
  }

  /** 做成报价单草稿:客户、付款条件等从客户资料带出,要什么写进内部备注。报价单作废后可以再做一张 */
  async quote(actor: Actor, id: string, body: unknown) {
    const { version } = parse(versionInput, body);
    const { quotationId, date } = parse(inquiryQuoteSchema, body);
    return this.sales.insert(actor, 'quotations', quotationId, async (tx) => {
      const row = await this.find(tx, actor, id);
      if (row.version !== version) throw conflict();
      if (row.status !== 'OPEN' && !(row.status === 'QUOTED' && row.quotation?.status === 'VOID')) throw new AppError(422, 'salesStatus');
      if (!row.customerId) throw new AppError(422, 'inquiryNoCustomer');
      const [c, company] = await Promise.all([
        tx.customer.findUniqueOrThrow({ where: { id: row.customerId } }),
        tx.company.findUniqueOrThrow({ where: { id: 1 } }),
      ]);
      const address = (c.addresses as { consignee?: string; address?: string }[])[0];
      const input = parse(salesSchema, {
        date,
        customerId: c.id,
        currencyCode: c.currencyCode,
        contactName: row.contactName,
        shipTo: address ? [address.consignee, address.address].filter(Boolean).join('\n') : '',
        customerRef: row.reference,
        tradeTerm: c.tradeTerm,
        paymentTermId: c.paymentTermId,
        destinationPortId: c.destinationPortId,
        remark: company.quotationRemark,
        internalNote: `${row.code}\n${row.need}`.slice(0, 2000),
      });
      const after = async () => {
        const { count } = await tx.inquiry.updateMany({ where: { id, version }, data: { status: 'QUOTED', quotationId, version: { increment: 1 } } });
        if (count === 0) throw conflict();
        const saved = await this.find(tx, actor, id);
        await this.audit(tx, actor, saved, 'INQUIRY_QUOTE', diff(describe(serialize(row)), describe(serialize(saved))));
      };
      return { input, source: null, after };
    });
  }

  private async resolve(tx: Tx, actor: Actor, { ownerId, ...input }: z.output<typeof inquirySchema>, before: FullInquiry | null) {
    const dates = { date: toDate(input.date), replyBy: toDate(input.replyBy) };
    if (input.customerId) {
      const c = await tx.customer.findFirst({ where: { AND: [{ id: input.customerId }, ownerScope(actor, 'customer')] } });
      if (!c || (!c.active && before?.customerId !== c.id)) throw fieldError('customerId', 'reference');
      return { ...input, ...dates, companyName: c.name, ownerId: c.ownerId };
    }
    // 和客户资料的负责人一样:业务员只能选自己,主管选本部门的人
    const owner = ownerId ?? before?.ownerId ?? actor.id;
    const allowed = ownerScope(actor, 'customer');
    if (allowed.ownerId && owner !== allowed.ownerId) throw fieldError('ownerId', 'ownCustomersOnly');
    if (owner !== before?.ownerId) {
      const user = await tx.user.findUnique({ where: { id: owner }, select: { active: true, departmentId: true, ...ownerRoles } });
      if (!user?.active) throw fieldError('ownerId', 'reference');
      if (allowed.owner && user.departmentId !== allowed.owner.departmentId) throw fieldError('ownerId', 'departmentCustomersOnly');
      if (!canOwnCustomers(user)) throw fieldError('ownerId', 'ownerNoAccess');
    }
    return { ...input, ...dates, ownerId: owner };
  }

  private async change(
    actor: Actor,
    id: string,
    body: unknown,
    allowed: string[],
    action: string,
    make: (tx: Tx, row: FullInquiry) => Promise<Prisma.InquiryUncheckedUpdateManyInput>,
  ) {
    const { version } = parse(versionInput, body);
    return this.db.$transaction(async (tx) => {
      const row = await this.find(tx, actor, id);
      if (row.version !== version) throw conflict();
      if (!allowed.includes(row.status)) throw new AppError(422, 'salesStatus');
      const { count } = await tx.inquiry.updateMany({ where: { id, version }, data: { ...(await make(tx, row)), version: { increment: 1 } } });
      if (count === 0) throw conflict();
      const saved = await tx.inquiry.findUniqueOrThrow({ where: { id }, include: full });
      const changes = diff(describe(serialize(row)), describe(serialize(saved)));
      if (Object.keys(changes).length > 0 || row.status !== saved.status) await this.audit(tx, actor, saved, action, changes);
      return serialize(saved);
    });
  }

  async find(client: Db | Tx, actor: Actor, id: string) {
    if (!idField().safeParse(id).success) throw notFound();
    const row = await client.inquiry.findFirst({ where: { AND: [{ id }, scope(actor)] }, include: full });
    if (!row) throw notFound();
    return row;
  }

  private audit(tx: Tx, actor: Actor, r: FullInquiry, action: string, changes: Record<string, [unknown, unknown]>) {
    return writeAudit(tx, actor, { entity: 'inquiries', entityId: r.id, label: `${r.code} ${r.companyName}`, action, changes });
  }

  /** 编号按收到日期的年月分段,例:IQ202612-001 */
  private async nextCode(tx: Tx, date: string) {
    const prefix = `IQ${date.slice(0, 7).replace('-', '')}`;
    const [row] = await tx.$queryRaw<{ last: number }[]>`
      INSERT INTO "NumberSequence" (key, last) VALUES (${prefix}, 1)
      ON CONFLICT (key) DO UPDATE SET last = "NumberSequence".last + 1
      RETURNING last`;
    return `${prefix}-${String(row!.last).padStart(3, '0')}`;
  }
}

@Controller('inquiries')
export class InquiriesController {
  constructor(private readonly inquiries: InquiriesService) {}

  @Need('inquiry.view')
  @Get()
  list(@CurrentActor() actor: Actor, @Query() query: unknown) {
    return this.inquiries.list(actor, query);
  }

  @Need('inquiry.view')
  @Get('options/customers')
  customers(@CurrentActor() actor: Actor, @Query() query: unknown) {
    return this.inquiries.customers(actor, query);
  }

  @Need('inquiry.view')
  @Get(':id')
  get(@CurrentActor() actor: Actor, @Param('id') id: string) {
    return this.inquiries.get(actor, id);
  }

  @Need('inquiry.view')
  @Get(':id/history')
  history(@CurrentActor() actor: Actor, @Param('id') id: string) {
    return this.inquiries.history(actor, id);
  }

  @Need('inquiry.edit')
  @Post()
  create(@CurrentActor() actor: Actor, @Body() body: unknown) {
    return this.inquiries.create(actor, body);
  }

  @Need('inquiry.edit')
  @Patch(':id')
  update(@CurrentActor() actor: Actor, @Param('id') id: string, @Body() body: unknown) {
    return this.inquiries.update(actor, id, body);
  }

  @Need('inquiry.edit', 'quotation.edit')
  @Post(':id/quote')
  @HttpCode(200)
  quote(@CurrentActor() actor: Actor, @Param('id') id: string, @Body() body: unknown) {
    return this.inquiries.quote(actor, id, body);
  }

  @Need('inquiry.edit')
  @Post(':id/close')
  @HttpCode(200)
  close(@CurrentActor() actor: Actor, @Param('id') id: string, @Body() body: unknown) {
    return this.inquiries.close(actor, id, body);
  }

  @Need('inquiry.edit')
  @Post(':id/reopen')
  @HttpCode(200)
  reopen(@CurrentActor() actor: Actor, @Param('id') id: string, @Body() body: unknown) {
    return this.inquiries.reopen(actor, id, body);
  }

  @Need('inquiry.edit')
  @Post(':id/void')
  @HttpCode(200)
  void(@CurrentActor() actor: Actor, @Param('id') id: string, @Body() body: unknown) {
    return this.inquiries.void(actor, id, body);
  }
}
