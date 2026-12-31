import { Body, Controller, Get, HttpCode, Injectable, Param, Post, Query } from '@nestjs/common';
import { day, followUpSchema, id as idField } from '@erp/shared';
import { z } from 'zod';
import { diff, writeAudit, type Actor } from '../audit.js';
import { CurrentActor, Need } from '../auth/auth.guard.js';
import { ownerScope, ownerScopeSql } from '../auth/scope.js';
import { Db, type Tx } from '../db.js';
import { conflict, fieldError, isUniqueViolation, notFound, parse } from '../errors.js';
import { Prisma, type CustomerFollowUp } from '../generated/prisma/client.js';

// 客户跟进记录。每次联系写一条,写错了作废重写。规则见 docs/phase-1.md

const createInput = z.object({ id: idField(), customerId: idField() });
const voidInput = z.object({ version: z.number().int().min(1) });
const dueQuery = z.object({
  /** 使用者那里的今天 */
  today: day().default(() => new Date().toISOString().slice(0, 10)),
  pageSize: z.coerce.number().int().min(1).max(100).default(20),
});

const listQuery = z.object({
  /** 使用者那里的今天。给了就只列约好的日期已经到了的 */
  dueOn: day().optional(),
  from: day().optional(),
  to: day().optional(),
  q: z.string().trim().max(100).default(''),
  userId: idField().optional(),
  page: z.coerce.number().int().min(1).max(1_000_000).default(1),
  pageSize: z.coerce.number().int().min(1).max(100).default(20),
});

const dayOf = (d: Date | null) => d?.toISOString().slice(0, 10) ?? null;
const toDate = (d: string) => new Date(`${d}T00:00:00Z`);
const serialize = ({ createdById, ...f }: CustomerFollowUp, actor: Actor) => ({
  ...f,
  date: dayOf(f.date),
  nextDate: dayOf(f.nextDate),
  mine: createdById === actor.id,
});

@Injectable()
export class FollowUpsService {
  constructor(private readonly db: Db) {}

  async ofCustomer(actor: Actor, customerId: string) {
    await this.customer(this.db, actor, customerId);
    const rows = await this.db.customerFollowUp.findMany({
      where: { customerId },
      orderBy: [{ date: 'desc' }, { createdAt: 'desc' }],
      take: 200,
    });
    return rows.map((r) => serialize(r, actor));
  }

  /** 该联系了的客户:最近一次跟进里约的日期已经到了。只提醒负责人和写记录的人,不然老板会看到所有人的 */
  async due(actor: Actor, query: unknown) {
    const { today, pageSize } = parse(dueQuery, query);
    const rows = Prisma.sql`SELECT * FROM (${this.dueRows(actor, today)}) all_due WHERE ${actor.id}::uuid IN ("ownerId", "createdById")`;
    const [items, [count]] = await Promise.all([
      this.db.$queryRaw`SELECT id, "customerId", code, name, content, "nextDate"::text FROM (${rows}) d ORDER BY "nextDate", code LIMIT ${pageSize}`,
      this.db.$queryRaw<{ total: number }[]>`SELECT count(*)::int AS total FROM (${rows}) d`,
    ]);
    return { items, total: count!.total };
  }

  /** 看得到的客户里,最近一次跟进约的日期已经到了的 */
  private dueRows(actor: Actor, today: string) {
    return Prisma.sql`
      SELECT * FROM (
        SELECT DISTINCT ON (f."customerId") f.*, c.code, c.name, c."ownerId", u.name AS "ownerName"
        FROM "CustomerFollowUp" f
        JOIN "Customer" c ON c.id = f."customerId" AND c.active
        JOIN "User" u ON u.id = c."ownerId"
        WHERE f.status = 'VALID' AND ${ownerScopeSql(actor, 'customer', Prisma.sql`u`)}
        ORDER BY f."customerId", f.date DESC, f."createdAt" DESC
      ) latest WHERE "nextDate" <= ${today}::date`;
  }

  /** 跟进记录总表:看得到的客户里谁在什么时候联系了谁,以及每个人写了几条、联系了几个客户 */
  async list(actor: Actor, query: unknown) {
    const { dueOn, from, to, q, userId, page, pageSize } = parse(listQuery, query);
    const like = `%${q.replace(/[\\%_]/g, '\\$&')}%`;
    const all = Prisma.sql`
      SELECT f.*, c.code, c.name, u.name AS "ownerName"
      FROM "CustomerFollowUp" f
      JOIN "Customer" c ON c.id = f."customerId"
      JOIN "User" u ON u.id = c."ownerId"
      WHERE f.status = 'VALID' AND ${ownerScopeSql(actor, 'customer', Prisma.sql`u`)}
        ${from ? Prisma.sql`AND f.date >= ${from}::date` : Prisma.empty}
        ${to ? Prisma.sql`AND f.date <= ${to}::date` : Prisma.empty}`;
    const rows = Prisma.sql`
      SELECT * FROM (${dueOn ? this.dueRows(actor, dueOn) : all}) x
      WHERE ${userId ? Prisma.sql`"createdById" = ${userId}::uuid` : Prisma.sql`true`}
        ${q ? Prisma.sql`AND (code ILIKE ${like} OR name ILIKE ${like} OR content ILIKE ${like})` : Prisma.empty}`;
    const [items, [count], people] = await Promise.all([
      this.db.$queryRaw`
        SELECT id, "customerId", code, name, "ownerName", kind, content, date::text, "nextDate"::text, "createdByName" FROM (${rows}) y
        ORDER BY ${dueOn ? Prisma.sql`"nextDate", code` : Prisma.sql`date DESC, "createdAt" DESC, id`} LIMIT ${pageSize} OFFSET ${(page - 1) * pageSize}`,
      this.db.$queryRaw<{ total: number }[]>`SELECT count(*)::int AS total FROM (${rows}) y`,
      this.db.$queryRaw`
        SELECT "createdById" AS id, max("createdByName") AS name, count(*)::int AS count, count(DISTINCT "customerId")::int AS customers
        FROM (${all}) y GROUP BY 1 ORDER BY 3 DESC, 2`,
    ]);
    return { items, total: count!.total, people };
  }

  async create(actor: Actor, body: unknown) {
    const { id, customerId } = parse(createInput, body);
    const input = parse(followUpSchema, body);
    // 服务器用 UTC,留一天余量给东边的时区
    if (toDate(input.date).getTime() > Date.now() + 86_400_000) throw fieldError('date', 'futureDate');
    const alreadyCreated = async (client: Db | Tx) => {
      const row = await client.customerFollowUp.findUnique({ where: { id } });
      if (row && (row.createdById !== actor.id || row.customerId !== customerId)) throw conflict();
      return row && serialize(row, actor);
    };
    try {
      return await this.db.$transaction(async (tx) => {
        const customer = await this.customer(tx, actor, customerId);
        const created = await alreadyCreated(tx);
        if (created) return created;
        const row = await tx.customerFollowUp.create({
          data: {
            ...input,
            id,
            customerId,
            date: toDate(input.date),
            nextDate: input.nextDate && toDate(input.nextDate),
            createdById: actor.id,
            createdByName: actor.name,
          },
        });
        await writeAudit(tx, actor, {
          entity: 'customers',
          entityId: customerId,
          label: `${customer.code} ${customer.name}`,
          action: 'FOLLOW_UP',
          changes: diff(null, { date: input.date, content: input.content, nextDate: input.nextDate }),
        });
        return serialize(row, actor);
      });
    } catch (e) {
      const row = isUniqueViolation(e) ? await alreadyCreated(this.db) : null;
      if (row) return row;
      throw e;
    }
  }

  /** 只能作废自己写的 */
  async void(actor: Actor, id: string, body: unknown) {
    if (!idField().safeParse(id).success) throw notFound();
    const { version } = parse(voidInput, body);
    return this.db.$transaction(async (tx) => {
      const row = await tx.customerFollowUp.findUnique({ where: { id } });
      if (!row) throw notFound();
      const customer = await this.customer(tx, actor, row.customerId);
      if (row.createdById !== actor.id && !actor.isBoss) throw notFound();
      const { count } = await tx.customerFollowUp.updateMany({
        where: { id, version, status: 'VALID' },
        data: { status: 'VOID', version: { increment: 1 }, voidedByName: actor.name, voidedAt: new Date() },
      });
      if (count === 0) throw conflict();
      await writeAudit(tx, actor, {
        entity: 'customers',
        entityId: customer.id,
        label: `${customer.code} ${customer.name}`,
        action: 'FOLLOW_UP_VOID',
        changes: { content: [row.content, null] },
      });
      return serialize(await tx.customerFollowUp.findUniqueOrThrow({ where: { id } }), actor);
    });
  }

  private async customer(client: Db | Tx, actor: Actor, id: string) {
    if (!idField().safeParse(id).success) throw notFound();
    const row = await client.customer.findFirst({ where: { AND: [{ id }, ownerScope(actor, 'customer')] } });
    if (!row) throw notFound();
    return row;
  }
}

@Controller('follow-ups')
export class FollowUpsController {
  constructor(private readonly followUps: FollowUpsService) {}

  @Need('customer.view')
  @Get()
  list(@CurrentActor() actor: Actor, @Query() query: unknown) {
    return this.followUps.list(actor, query);
  }

  @Need('customer.view')
  @Get('due')
  due(@CurrentActor() actor: Actor, @Query() query: unknown) {
    return this.followUps.due(actor, query);
  }

  @Need('customer.view')
  @Get('customer/:id')
  ofCustomer(@CurrentActor() actor: Actor, @Param('id') id: string) {
    return this.followUps.ofCustomer(actor, id);
  }

  @Need('customer.edit')
  @Post()
  create(@CurrentActor() actor: Actor, @Body() body: unknown) {
    return this.followUps.create(actor, body);
  }

  @Need('customer.edit')
  @Post(':id/void')
  @HttpCode(200)
  void(@CurrentActor() actor: Actor, @Param('id') id: string, @Body() body: unknown) {
    return this.followUps.void(actor, id, body);
  }
}
