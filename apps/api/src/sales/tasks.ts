import { Body, Controller, Get, HttpCode, Injectable, Param, Patch, Post, Query } from '@nestjs/common';
import { can, day, id as idField, ORDER_TASK_MAX, orderTaskSchema, ref } from '@erp/shared';
import { z } from 'zod';
import { diff, writeAudit, type Actor } from '../audit.js';
import { CurrentActor, Need, SignedIn } from '../auth/auth.guard.js';
import { ownerScope } from '../auth/scope.js';
import { Db, type Tx } from '../db.js';
import { addDays, dayOf } from '../decimal.js';
import { AppError, conflict, forbidden, notFound, parse } from '../errors.js';
import type { OrderTask } from '../generated/prisma/client.js';
import { SalesService } from './sales.js';

// 跟单事项:订单要做的事和日期,到期在首页提醒。规则见 docs/sales.md

const createInput = z.object({ id: idField(), documentId: ref() });
const versionInput = z.object({ version: z.number().int().min(1) });
const statusInput = z.object({ version: z.number().int().min(1), action: z.enum(['DONE', 'REOPEN', 'VOID']), doneDate: day().optional() });
const dueQuery = z.object({ today: day().default(() => dayOf(new Date())!), pageSize: z.coerce.number().int().min(1).max(100).default(5) });
/** 提前几天提醒 */
const AHEAD = 2;

const dateOf = (v: string) => new Date(`${v}T00:00:00Z`);
const describe = (t: Pick<OrderTask, 'title' | 'dueDate' | 'note'>) => ({ taskTitle: t.title, dueDate: dayOf(t.dueDate), note: t.note });
const serialize = ({ createdById: _, updatedAt: __, ...t }: OrderTask) => ({ ...t, dueDate: dayOf(t.dueDate), doneDate: dayOf(t.doneDate) });

@Injectable()
export class TasksService {
  constructor(
    private readonly db: Db,
    private readonly sales: SalesService,
  ) {}

  async ofOrder(actor: Actor, documentId: string) {
    await this.sales.find(this.db, actor, 'orders', documentId);
    const rows = await this.db.orderTask.findMany({ where: { documentId, status: { not: 'VOID' } }, orderBy: [{ dueDate: 'asc' }, { createdAt: 'asc' }] });
    return rows.map(serialize);
  }

  /** 快到日期和过了日期还没做的。只看生效中的订单 */
  async due(actor: Actor, query: unknown) {
    const { today, pageSize } = parse(dueQuery, query);
    const where = { status: 'TODO', dueDate: { lte: dateOf(addDays(today, AHEAD)) }, document: { status: 'EFFECTIVE', customer: ownerScope(actor, 'customer') } };
    const [items, total] = await Promise.all([
      this.db.orderTask.findMany({ where, include: { document: { select: { code: true, customerName: true } } }, orderBy: [{ dueDate: 'asc' }, { id: 'asc' }], take: pageSize }),
      this.db.orderTask.count({ where }),
    ]);
    return { items: items.map(({ document, ...t }) => ({ ...serialize(t), ...document })), total };
  }

  async create(actor: Actor, body: unknown) {
    const { id, documentId } = parse(createInput, body);
    const input = parse(orderTaskSchema, body);
    return this.db.$transaction(async (tx) => {
      const order = await this.lock(tx, actor, documentId);
      const same = await tx.orderTask.findUnique({ where: { id } });
      if (same) {
        if (same.createdById !== actor.id || same.documentId !== documentId) throw conflict();
        return serialize(same);
      }
      if ((await tx.orderTask.count({ where: { documentId, status: { not: 'VOID' } } })) >= ORDER_TASK_MAX) throw new AppError(422, 'orderTaskMax');
      const row = await tx.orderTask.create({ data: { id, documentId, ...input, dueDate: dateOf(input.dueDate), createdById: actor.id, createdByName: actor.name } });
      await this.audit(tx, actor, order, 'TASK_ADD', diff(null, describe(row)));
      return serialize(row);
    });
  }

  async update(actor: Actor, id: string, body: unknown) {
    const { version } = parse(versionInput, body);
    const input = parse(orderTaskSchema, body);
    return this.change(actor, id, version, (row) => {
      if (row.status !== 'TODO') throw conflict();
      return { data: { ...input, dueDate: dateOf(input.dueDate) }, action: 'TASK_UPDATE' };
    });
  }

  async status(actor: Actor, id: string, body: unknown) {
    const { version, action, doneDate } = parse(statusInput, body);
    return this.change(actor, id, version, (row) => {
      if (row.status !== (action === 'REOPEN' ? 'DONE' : 'TODO')) throw conflict();
      if (action === 'DONE') return { data: { status: 'DONE', doneDate: dateOf(doneDate ?? dayOf(new Date())!), doneByName: actor.name }, action: 'TASK_DONE' };
      if (action === 'REOPEN') return { data: { status: 'TODO', doneDate: null, doneByName: '' }, action: 'TASK_REOPEN' };
      return { data: { status: 'VOID' }, action: 'TASK_VOID' };
    });
  }

  private async change(actor: Actor, id: string, version: number, next: (row: OrderTask) => { data: Partial<OrderTask>; action: string }) {
    if (!idField().safeParse(id).success) throw notFound();
    return this.db.$transaction(async (tx) => {
      const found = await tx.orderTask.findUnique({ where: { id } });
      if (!found) throw notFound();
      const order = await this.lock(tx, actor, found.documentId);
      const row = await tx.orderTask.findUniqueOrThrow({ where: { id } });
      if (row.version !== version) throw conflict();
      const { data, action } = next(row);
      const changes = action === 'TASK_UPDATE' ? diff(describe(row), describe({ ...row, ...data })) : { taskTitle: [row.title, row.title] as [unknown, unknown] };
      if (Object.keys(changes).length === 0) return serialize(row);
      const saved = await tx.orderTask.update({ where: { id }, data: { ...data, version: { increment: 1 } } });
      await this.audit(tx, actor, order, action, changes);
      return serialize(saved);
    });
  }

  /** 锁住订单,和作废、完成互斥。业务员和单证都能记 */
  private async lock(tx: Tx, actor: Actor, documentId: string) {
    if (!can(actor.permissions, 'order.edit') && !can(actor.permissions, 'shipment.edit')) throw forbidden();
    await this.sales.find(tx, actor, 'orders', documentId);
    await tx.$queryRaw`SELECT id FROM "SalesDocument" WHERE id = ${documentId}::uuid FOR NO KEY UPDATE`;
    const order = await this.sales.find(tx, actor, 'orders', documentId);
    if (order.status !== 'EFFECTIVE') throw new AppError(422, 'salesStatus');
    return order;
  }

  private audit(tx: Tx, actor: Actor, order: { id: string; code: string; customerName: string }, action: string, changes: Record<string, [unknown, unknown]>) {
    return writeAudit(tx, actor, { entity: 'orders', entityId: order.id, label: `${order.code} ${order.customerName}`, action, changes });
  }
}

@Controller('order-tasks')
export class TasksController {
  constructor(private readonly tasks: TasksService) {}

  @Need('order.view')
  @Get('due')
  due(@CurrentActor() actor: Actor, @Query() query: unknown) {
    return this.tasks.due(actor, query);
  }

  @Need('order.view')
  @Get('order/:id')
  ofOrder(@CurrentActor() actor: Actor, @Param('id') id: string) {
    return this.tasks.ofOrder(actor, id);
  }

  @SignedIn() // 改订单或做发货单的人,在服务里检查
  @Post()
  create(@CurrentActor() actor: Actor, @Body() body: unknown) {
    return this.tasks.create(actor, body);
  }

  @SignedIn() // 同上
  @Patch(':id')
  update(@CurrentActor() actor: Actor, @Param('id') id: string, @Body() body: unknown) {
    return this.tasks.update(actor, id, body);
  }

  @SignedIn() // 同上
  @Post(':id/status')
  @HttpCode(200)
  status(@CurrentActor() actor: Actor, @Param('id') id: string, @Body() body: unknown) {
    return this.tasks.status(actor, id, body);
  }
}
