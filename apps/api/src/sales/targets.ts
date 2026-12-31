import { Body, Controller, Get, Injectable, Param, Patch, Query } from '@nestjs/common';
import { id as idField, month as monthField, salesTargetSchema } from '@erp/shared';
import { z } from 'zod';
import { diff, writeAudit, type Actor } from '../audit.js';
import { CurrentActor, Need } from '../auth/auth.guard.js';
import { ownerScopeSql } from '../auth/scope.js';
import { Db } from '../db.js';
import { conflict, isUniqueViolation, notFound, parse } from '../errors.js';
import { Prisma } from '../generated/prisma/client.js';
import { canOwnCustomers, ownerRoles } from '../master/registry.js';

// 业务员每个月的销售目标和完成情况。规则见 docs/sales.md

const monthQuery = z.object({ month: monthField() });
/** 还没设过的 version 是 0 */
const versionInput = z.object({ version: z.number().int().min(0) });

@Injectable()
export class TargetsService {
  constructor(private readonly db: Db) {}

  /** 业务员只看到自己的,主管看本部门的,老板和财务看全部 */
  async list(actor: Actor, query: unknown) {
    const { month } = parse(monthQuery, query);
    const { baseCurrencyCode } = await this.db.company.findUniqueOrThrow({ where: { id: 1 } });
    const visible = await this.db.$queryRaw<{ id: string }[]>`SELECT u.id FROM "User" u WHERE ${ownerScopeSql(actor, 'customer', Prisma.sql`u`)}`;
    const [users, targets, done] = await Promise.all([
      this.db.user.findMany({ where: { id: { in: visible.map((u) => u.id) } }, select: { id: true, name: true, active: true, ...ownerRoles }, orderBy: { name: 'asc' } }),
      this.db.salesTarget.findMany({ where: { month } }),
      // 和销售汇总的“按业务员”一样,按单据上抄下的业务员算
      this.db.$queryRaw<{ name: string; count: number; amount: string }[]>`
        SELECT d."ownerName" AS name, count(*)::int AS count, round(sum(d."baseTotal"), 0)::text AS amount
        FROM "SalesDocument" d
        WHERE d.kind = 'ORDER' AND d.status IN ('EFFECTIVE', 'DONE') AND to_char(d.date, 'YYYY-MM') = ${month}
        GROUP BY 1`,
    ]);
    const rows = users.flatMap(({ roles, active, ...u }) => {
      const target = targets.find((x) => x.userId === u.id && x.baseCurrencyCode === baseCurrencyCode);
      const own = done.find((x) => x.name === u.name);
      const amount = target?.amount ?? null;
      if (!amount && !own && !(active && canOwnCustomers({ roles }))) return [];
      return [{ ...u, target: amount?.toFixed() ?? null, version: target?.version ?? 0, count: own?.count ?? 0, done: own?.amount ?? '0', percent: percentOf(own?.amount, amount) }];
    });
    const sum = (key: 'target' | 'done') => rows.reduce((s, r) => s.plus(r[key] ?? 0), new Prisma.Decimal(0));
    const target = sum('target');
    // 合计的完成率只算有目标的人
    const counted = rows.filter((r) => r.target !== null).reduce((s, r) => s.plus(r.done), new Prisma.Decimal(0));
    return { month, baseCurrencyCode, rows, target: target.toFixed(), done: sum('done').toFixed(), percent: percentOf(counted, target) };
  }

  async set(actor: Actor, userId: string, body: unknown, monthText: string) {
    if (!idField().safeParse(userId).success) throw notFound();
    const { month } = parse(monthQuery, { month: monthText });
    const { version } = parse(versionInput, body);
    const { amount } = parse(salesTargetSchema, body);
    try {
      return await this.db.$transaction(async (tx) => {
        const user = await tx.user.findUnique({ where: { id: userId }, select: { name: true } });
        if (!user) throw notFound();
        const { baseCurrencyCode } = await tx.company.findUniqueOrThrow({ where: { id: 1 } });
        const existing = await tx.salesTarget.findUnique({ where: { userId_month: { userId, month } } });
        // 换了本位币,以前的目标不算数,页面上显示成没设过
        if (version !== (existing?.baseCurrencyCode === baseCurrencyCode ? existing.version : 0)) throw conflict();
        const text = (value: string | null | undefined, currency: string) => (value ? `${value} ${currency}` : null);
        const changes = diff(
          { target: text(existing?.amount?.toFixed(), existing?.baseCurrencyCode ?? '') },
          { target: text(amount, baseCurrencyCode) },
        );
        if (Object.keys(changes).length === 0) return { version };
        if (existing) {
          const { count } = await tx.salesTarget.updateMany({
            where: { userId, month, version: existing.version },
            data: { amount, baseCurrencyCode, version: { increment: 1 } },
          });
          if (count === 0) throw conflict();
        } else await tx.salesTarget.create({ data: { userId, month, amount, baseCurrencyCode } });
        await writeAudit(tx, actor, { entity: 'sales-targets', entityId: userId, label: `${user.name} ${month}`, action: 'UPDATE', changes });
        return { version: (existing?.version ?? 0) + 1 };
      });
    } catch (e) {
      // 两个人同时第一次设同一个人
      if (isUniqueViolation(e)) throw conflict();
      throw e;
    }
  }
}

const percentOf = (done: Prisma.Decimal | string | undefined, target: Prisma.Decimal | null) =>
  target && !target.isZero() ? new Prisma.Decimal(done ?? 0).div(target).times(100).toDecimalPlaces(0, Prisma.Decimal.ROUND_DOWN).toFixed() : null;

@Controller('sales-targets')
export class TargetsController {
  constructor(private readonly targets: TargetsService) {}

  @Need('order.view')
  @Get()
  list(@CurrentActor() actor: Actor, @Query() query: unknown) {
    return this.targets.list(actor, query);
  }

  @Need('sales.target')
  @Patch(':month/:userId')
  set(@CurrentActor() actor: Actor, @Param('month') month: string, @Param('userId') userId: string, @Body() body: unknown) {
    return this.targets.set(actor, userId, body, month);
  }
}
