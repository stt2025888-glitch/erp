import { Body, Controller, Get, HttpCode, Injectable, Param, Patch, Post, Query } from '@nestjs/common';
import {
  day,
  hasScale,
  id as idField,
  SAMPLE_VIEWS,
  SAMPLE_WAITING_DAYS,
  sampleFeedbackSchema,
  sampleSchema,
  sampleSentSchema,
  text,
} from '@erp/shared';
import { z } from 'zod';
import { diff, toAuditEntry, writeAudit, type Actor } from '../audit.js';
import { CurrentActor, Need } from '../auth/auth.guard.js';
import { ownerScope } from '../auth/scope.js';
import { Db, type Tx } from '../db.js';
import { D } from '../decimal.js';
import { AppError, conflict, fieldError, isUniqueViolation, notFound, parse } from '../errors.js';
import type { Prisma, Sample } from '../generated/prisma/client.js';
import { takenBySample } from './sample-stock.js';

// 样品单:准备 → 寄出 → 客户反馈。寄出后寄了什么不能再改。规则见 docs/sales.md

const createInput = z.object({ id: idField(), previousId: idField().optional() });
const versionInput = z.object({ version: z.number().int().min(1) });
const voidInput = versionInput.extend({ reason: text(500) });
const listQuery = z.object({
  page: z.coerce.number().int().min(1).max(1_000_000).default(1),
  pageSize: z.coerce.number().int().min(1).max(100).default(20),
  q: z.string().trim().max(100).default(''),
  status: z.enum(SAMPLE_VIEWS).default('OPEN'),
  customerId: idField().optional(),
  productId: idField().optional(),
  /** 使用者那里的今天 */
  today: day().default(() => new Date().toISOString().slice(0, 10)),
});
const optionQuery = z.object({ q: z.string().trim().max(100).default(''), id: idField().optional() });

export interface SampleItem {
  id: string;
  productId: string | null;
  productCode: string;
  name: string;
  nameEn: string;
  spec: string;
  quantity: string;
  unitCode: string;
  remark: string;
}

const dayOf = (d: Date | null) => d?.toISOString().slice(0, 10) ?? null;
const toDate = (d: string | null) => (d ? new Date(`${d}T00:00:00Z`) : null);
/** 服务器用 UTC,留一天余量给东边的时区 */
const checkPast = (value: string, path: string) => {
  if (toDate(value)!.getTime() > Date.now() + 86_400_000) throw fieldError(path, 'futureDate');
};
const serialize = ({ createdById: _, ...s }: Sample) => ({
  ...s,
  items: s.items as unknown as Item[],
  date: dayOf(s.date)!,
  needBy: dayOf(s.needBy),
  sentDate: dayOf(s.sentDate),
  feedbackDate: dayOf(s.feedbackDate),
});
const describe = (s: ReturnType<typeof serialize>) => ({
  customerId: `${s.customerCode} ${s.customerName}`,
  date: s.date,
  contactName: s.contactName,
  address: s.address,
  needBy: s.needBy,
  samplePayer: s.samplePayer,
  freightPayer: s.freightPayer,
  items: s.items.map((x) => [[x.productCode, x.name].filter(Boolean).join(' '), `× ${x.quantity} ${x.unitCode}`, x.remark && `(${x.remark})`].filter(Boolean).join(' ')),
  remark: s.remark,
  sentDate: s.sentDate,
  courier: s.courier,
  trackingNo: s.trackingNo,
  sampleResult: s.result,
  feedbackDate: s.feedbackDate,
  feedback: s.feedback,
});

/** 选客户:只列自己能看的。样品单和询盘共用 */
export function customerOptions(db: Db, actor: Actor, query: unknown) {
  const { q, id } = parse(optionQuery, query);
  const contains = { contains: q, mode: 'insensitive' as const };
  return db.customer.findMany({
    where: {
      AND: [ownerScope(actor, 'customer'), id ? { id } : { active: true, OR: [{ code: contains }, { name: contains }, { shortName: contains }] }],
    },
    select: { id: true, code: true, name: true, active: true, contacts: true, addresses: true },
    orderBy: { code: 'asc' },
    take: 30,
  });
}

type Item = SampleItem;

@Injectable()
export class SamplesService {
  constructor(private readonly db: Db) {}

  /** take 给导出用:不分页,从头取这么多条 */
  async list(actor: Actor, query: unknown, take?: number) {
    const { page, pageSize, q, status, customerId, productId, today } = parse(listQuery, query);
    const contains = { contains: q, mode: 'insensitive' as const };
    const waitingSince = new Date(toDate(today)!.getTime() - SAMPLE_WAITING_DAYS * 86_400_000);
    const views: Record<(typeof SAMPLE_VIEWS)[number], Prisma.SampleWhereInput> = {
      OPEN: { status: { in: ['PREPARING', 'SENT'] } },
      PREPARING: { status: 'PREPARING' },
      SENT: { status: 'SENT' },
      WAITING: { status: 'SENT', sentDate: { lte: waitingSince } },
      CLOSED: { status: 'CLOSED' },
      VOID: { status: 'VOID' },
      ALL: { status: { not: 'VOID' } },
    };
    // 样品内容存成 JSON,按名称和编号找要用 SQL。看不看得到由下面的条件决定
    const like = `%${q.replace(/[\\%_]/g, '\\$&')}%`;
    const byItem = q
      ? await this.db.$queryRaw<{ id: string }[]>`
          SELECT id FROM "Sample" WHERE EXISTS (
            SELECT 1 FROM jsonb_array_elements(items) x
            WHERE concat_ws(' ', x->>'productCode', x->>'name', x->>'nameEn') ILIKE ${like}
          ) ORDER BY date DESC LIMIT 5000`
      : [];
    const where: Prisma.SampleWhereInput = {
      customer: ownerScope(actor, 'customer'),
      customerId,
      AND: [
        views[status],
        q ? { OR: [{ code: contains }, { customerName: contains }, { customerCode: contains }, { trackingNo: contains }, { id: { in: byItem.map((s) => s.id) } }] } : {},
        productId ? { items: { array_contains: [{ productId }] } } : {},
      ],
    };
    const [rows, total] = await Promise.all([
      this.db.sample.findMany({
        where,
        orderBy: status === 'WAITING' ? [{ sentDate: 'asc' }, { code: 'asc' }] : [{ date: 'desc' }, { code: 'desc' }],
        skip: take ? 0 : (page - 1) * pageSize,
        take: take ?? pageSize,
      }),
      this.db.sample.count({ where }),
    ]);
    return { items: rows.map(serialize), total };
  }

  async get(actor: Actor, id: string) {
    const row = await this.find(this.db, actor, id);
    const [previous, next, company] = await Promise.all([
      row.previousId ? this.db.sample.findUnique({ where: { id: row.previousId }, select: { id: true, code: true } }) : null,
      this.db.sample.findMany({ where: { previousId: id, status: { not: 'VOID' } }, select: { id: true, code: true }, orderBy: { code: 'asc' } }),
      // 打印寄样单的抬头。寄样单不是正式单据,用公司现在的
      this.db.company.findUniqueOrThrow({
        where: { id: 1 },
        select: { nameZh: true, nameEn: true, addressZh: true, addressEn: true, phone: true, email: true, logoId: true },
      }),
    ]);
    const sample = serialize(row);
    const taken = await takenBySample(this.db, sample.items.map((x) => x.id));
    return { ...sample, taken: Object.fromEntries([...taken].map(([item, n]) => [item, n.toFixed()])), previous, next, seller: { ...company, logoId: company.logoId ?? '' } };
  }

  async history(actor: Actor, id: string) {
    await this.find(this.db, actor, id);
    const rows = await this.db.auditLog.findMany({ where: { entity: 'samples', entityId: id }, orderBy: { id: 'desc' }, take: 200 });
    return rows.map(toAuditEntry);
  }

  async create(actor: Actor, body: unknown) {
    const { id, previousId } = parse(createInput, body);
    const input = parse(sampleSchema, body);
    const alreadyCreated = async () => {
      const row = await this.db.sample.findUnique({ where: { id } });
      if (row && row.createdById !== actor.id) throw conflict();
      return row && serialize(row);
    };
    const created = await alreadyCreated();
    if (created) return created;
    try {
      return await this.db.$transaction(async (tx) => {
        const previous = previousId ? await this.find(tx, actor, previousId) : null;
        if (previous && previous.customerId !== input.customerId) throw fieldError('customerId', 'reference');
        const row = await tx.sample.create({
          data: {
            ...(await this.resolve(tx, actor, input, null)),
            id,
            previousId: previousId ?? null,
            code: await this.nextCode(tx, input.date),
            createdById: actor.id,
            createdByName: actor.name,
          },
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

  /** 准备中才能改寄什么、寄给谁 */
  async update(actor: Actor, id: string, body: unknown) {
    const input = parse(sampleSchema, body);
    return this.change(actor, id, body, ['PREPARING'], 'UPDATE', async (tx, row) => {
      const next = await this.resolve(tx, actor, input, row);
      // 仓库已经领出来的行不能去掉、换产品,数量不能比领的少
      const before = (row.items ?? []) as unknown as Item[];
      for (const [itemId, taken] of await takenBySample(tx, before.map((x) => x.id))) {
        if (taken.isZero()) continue;
        const at = input.items.findIndex((x) => x.id === itemId);
        const same = input.items[at]?.productId === before.find((x) => x.id === itemId)!.productId;
        if (!same) throw fieldError(at < 0 ? 'items' : `items.${at}.productId`, 'sampleTaken');
        if (new D(input.items[at]!.quantity).lessThan(taken)) throw fieldError(`items.${at}.quantity`, 'sampleTaken');
      }
      return next;
    });
  }

  /** 登记寄出。寄出后快递单号写错了可以再改 */
  async send(actor: Actor, id: string, body: unknown) {
    const { sentDate, ...input } = parse(sampleSentSchema, body);
    checkPast(sentDate, 'sentDate');
    return this.change(actor, id, body, ['PREPARING', 'SENT'], 'SAMPLE_SENT', async () => ({ ...input, sentDate: toDate(sentDate), status: 'SENT' }));
  }

  /** 登记客户反馈。写错了可以再改 */
  async feedback(actor: Actor, id: string, body: unknown) {
    const { feedbackDate, ...input } = parse(sampleFeedbackSchema, body);
    checkPast(feedbackDate, 'feedbackDate');
    return this.change(actor, id, body, ['SENT', 'CLOSED'], 'SAMPLE_FEEDBACK', async (_, row) => {
      if (feedbackDate < dayOf(row.sentDate)!) throw fieldError('feedbackDate', 'beforeDate');
      return { ...input, feedbackDate: toDate(feedbackDate), status: 'CLOSED' };
    });
  }

  async void(actor: Actor, id: string, body: unknown) {
    const { reason } = parse(voidInput, body);
    return this.change(actor, id, body, ['PREPARING', 'SENT', 'CLOSED'], 'VOID', async (tx, row) => {
      const taken = await takenBySample(tx, ((row.items ?? []) as unknown as Item[]).map((x) => x.id));
      if ([...taken.values()].some((n) => !n.isZero())) throw new AppError(422, 'sampleVoidTaken');
      return { status: 'VOID', voidReason: reason };
    }, { note: [null, reason] });
  }

  customers(actor: Actor, query: unknown) {
    return customerOptions(this.db, actor, query);
  }

  async products(query: unknown) {
    const { q, id } = parse(optionQuery, query);
    const contains = { contains: q, mode: 'insensitive' as const };
    return this.db.product.findMany({
      where: id ? { id } : { active: true, OR: [{ code: contains }, { nameZh: contains }, { nameEn: contains }, { spec: contains }] },
      select: { id: true, code: true, nameZh: true, nameEn: true, spec: true, type: true, unitCode: true, active: true },
      orderBy: { code: 'asc' },
      take: 30,
    });
  }

  /** 把客户和产品当时的名称抄进来。没换过的停用资料可以留着 */
  private async resolve(tx: Tx, actor: Actor, input: z.output<typeof sampleSchema>, before: Sample | null) {
    const customer = await tx.customer.findFirst({ where: { AND: [{ id: input.customerId }, ownerScope(actor, 'customer')] } });
    if (!customer || (!customer.active && before?.customerId !== customer.id)) throw fieldError('customerId', 'reference');
    const old = (before?.items ?? []) as unknown as Item[];
    const products = await tx.product.findMany({
      where: { id: { in: input.items.flatMap((x) => x.productId ?? []) } },
      include: { unit: { select: { decimals: true } } },
    });
    const units = await tx.unit.findMany({ where: { code: { in: input.items.map((x) => x.unitCode) } } });
    const items = input.items.map((x, i): Item => {
      if (x.productId === null) {
        const unit = units.find((u) => u.code === x.unitCode);
        if (!unit || (!unit.active && !old.some((o) => o.unitCode === unit.code))) throw fieldError(`items.${i}.unitCode`, 'reference');
        if (!hasScale(x.quantity, unit.decimals)) throw fieldError(`items.${i}.quantity`, 'scale');
        return { ...x, productCode: '', nameEn: '', spec: '' };
      }
      const p = products.find((row) => row.id === x.productId);
      if (!p || (!p.active && !old.some((o) => o.productId === p.id))) throw fieldError(`items.${i}.productId`, 'reference');
      if (!hasScale(x.quantity, p.unit.decimals)) throw fieldError(`items.${i}.quantity`, 'scale');
      return { ...x, productCode: p.code, name: p.nameZh, nameEn: p.nameEn, spec: p.spec, unitCode: p.unitCode };
    });
    return {
      ...input,
      date: toDate(input.date)!,
      needBy: toDate(input.needBy),
      items: items as unknown as Prisma.InputJsonValue,
      customerCode: customer.code,
      customerName: customer.name,
    };
  }

  private async change(
    actor: Actor,
    id: string,
    body: unknown,
    allowed: string[],
    action: string,
    make: (tx: Tx, row: Sample) => Promise<Prisma.SampleUncheckedUpdateManyInput>,
    extra: Record<string, [unknown, unknown]> = {},
  ) {
    const { version } = parse(versionInput, body);
    return this.db.$transaction(async (tx) => {
      await this.find(tx, actor, id);
      // 和仓库领样品互斥
      await tx.$queryRaw`SELECT id FROM "Sample" WHERE id = ${id}::uuid FOR UPDATE`;
      const row = await this.find(tx, actor, id);
      if (row.version !== version) throw conflict();
      if (!allowed.includes(row.status)) throw new AppError(422, 'salesStatus');
      const data = await make(tx, row);
      const { count } = await tx.sample.updateMany({ where: { id, version }, data: { ...data, version: { increment: 1 } } });
      if (count === 0) throw conflict();
      const saved = await tx.sample.findUniqueOrThrow({ where: { id } });
      const changes = { ...diff(describe(serialize(row)), describe(serialize(saved))), ...extra };
      if (Object.keys(changes).length > 0 || row.status !== saved.status) await this.audit(tx, actor, saved, action, changes);
      return serialize(saved);
    });
  }

  async find(client: Db | Tx, actor: Actor, id: string) {
    if (!idField().safeParse(id).success) throw notFound();
    const row = await client.sample.findFirst({ where: { id, customer: ownerScope(actor, 'customer') } });
    if (!row) throw notFound();
    return row;
  }

  private audit(tx: Tx, actor: Actor, s: Sample, action: string, changes: Record<string, [unknown, unknown]>) {
    return writeAudit(tx, actor, { entity: 'samples', entityId: s.id, label: `${s.code} ${s.customerName}`, action, changes });
  }

  /** 编号按单据日期的年月分段,例:SP202612-001 */
  private async nextCode(tx: Tx, date: string) {
    const prefix = `SP${date.slice(0, 7).replace('-', '')}`;
    const [row] = await tx.$queryRaw<{ last: number }[]>`
      INSERT INTO "NumberSequence" (key, last) VALUES (${prefix}, 1)
      ON CONFLICT (key) DO UPDATE SET last = "NumberSequence".last + 1
      RETURNING last`;
    return `${prefix}-${String(row!.last).padStart(3, '0')}`;
  }
}

@Controller('samples')
export class SamplesController {
  constructor(private readonly samples: SamplesService) {}

  @Need('sample.view')
  @Get()
  list(@CurrentActor() actor: Actor, @Query() query: unknown) {
    return this.samples.list(actor, query);
  }

  @Need('sample.view')
  @Get('options/customers')
  customers(@CurrentActor() actor: Actor, @Query() query: unknown) {
    return this.samples.customers(actor, query);
  }

  @Need('sample.view')
  @Get('options/products')
  products(@Query() query: unknown) {
    return this.samples.products(query);
  }

  @Need('sample.view')
  @Get(':id')
  get(@CurrentActor() actor: Actor, @Param('id') id: string) {
    return this.samples.get(actor, id);
  }

  @Need('sample.view')
  @Get(':id/history')
  history(@CurrentActor() actor: Actor, @Param('id') id: string) {
    return this.samples.history(actor, id);
  }

  @Need('sample.edit')
  @Post()
  create(@CurrentActor() actor: Actor, @Body() body: unknown) {
    return this.samples.create(actor, body);
  }

  @Need('sample.edit')
  @Patch(':id')
  update(@CurrentActor() actor: Actor, @Param('id') id: string, @Body() body: unknown) {
    return this.samples.update(actor, id, body);
  }

  @Need('sample.edit')
  @Post(':id/send')
  @HttpCode(200)
  send(@CurrentActor() actor: Actor, @Param('id') id: string, @Body() body: unknown) {
    return this.samples.send(actor, id, body);
  }

  @Need('sample.edit')
  @Post(':id/feedback')
  @HttpCode(200)
  feedback(@CurrentActor() actor: Actor, @Param('id') id: string, @Body() body: unknown) {
    return this.samples.feedback(actor, id, body);
  }

  @Need('sample.edit')
  @Post(':id/void')
  @HttpCode(200)
  void(@CurrentActor() actor: Actor, @Param('id') id: string, @Body() body: unknown) {
    return this.samples.void(actor, id, body);
  }
}
