import { Body, Controller, Get, Injectable, Param, Patch, Query } from '@nestjs/common';
import { can, commissionRateSchema, id as idField, month as monthField } from '@erp/shared';
import { z } from 'zod';
import { diff, writeAudit, type Actor } from '../audit.js';
import { CurrentActor, Need } from '../auth/auth.guard.js';
import { Db } from '../db.js';
import { D, sum } from '../decimal.js';
import { conflict, isUniqueViolation, notFound, parse } from '../errors.js';
import { Prisma } from '../generated/prisma/client.js';
import { canOwnCustomers, ownerRoles } from '../master/registry.js';

// 业务提成:当月实际收到的货款(扣掉退款)乘以比例。只算出来给人看,不登记发放。规则见 docs/sales.md

const monthQuery = z.object({ month: monthField() });
const versionInput = z.object({ version: z.number().int().min(0) });

@Injectable()
export class CommissionService {
  constructor(private readonly db: Db) {}

  /** 有权限的人看全部,其他人只看到自己的 */
  async list(actor: Actor, query: unknown) {
    const { month } = parse(monthQuery, query);
    const all = can(actor.permissions, 'sales.commission');
    const { baseCurrencyCode } = await this.db.company.findUniqueOrThrow({ where: { id: 1 } });
    const { decimals } = await this.db.currency.findUniqueOrThrow({ where: { code: baseCurrencyCode } });
    const [users, rates, received] = await Promise.all([
      this.db.user.findMany({ where: all ? {} : { id: actor.id }, select: { id: true, name: true, active: true, ...ownerRoles }, orderBy: { name: 'asc' } }),
      // 每个人到这个月为止最近一次设的比例
      this.db.commissionRate.findMany({ where: { month: { lte: month } }, distinct: ['userId'], orderBy: { month: 'desc' } }),
      this.received(month, baseCurrencyCode),
    ]);
    const rows = users.flatMap(({ roles, active, ...u }) => {
      const rate = rates.find((r) => r.userId === u.id);
      const own = received.filter((r) => r.ownerName === u.name);
      if (!rate && own.length === 0 && !(active && canOwnCustomers({ roles }))) return [];
      const total = sum(own.map((r) => r.amount));
      const percent = rate?.percent ?? null;
      return [
        {
          ...u,
          percent: percent?.toFixed() ?? null,
          since: rate?.month ?? null,
          // 只有这个月就是设比例的那个月时才是改它,否则是新设一条
          version: rate?.month === month ? rate.version : 0,
          received: total.toFixed(),
          commission: percent === null ? null : total.times(percent).div(100).toDecimalPlaces(decimals).toFixed(),
          items: own.map(({ ownerName: _, amount, ...r }) => ({ ...r, amount: amount.toFixed() })),
        },
      ];
    });
    return {
      month,
      baseCurrencyCode,
      canSet: all,
      rows,
      received: sum(rows.map((r) => new D(r.received))).toFixed(),
      commission: sum(rows.map((r) => new D(r.commission ?? 0))).toFixed(),
    };
  }

  /** 那个月收到和退回的每一笔,本位币。按订单上抄下的业务员算,客户后来移交了也不变 */
  private async received(month: string, baseCurrencyCode: string) {
    const rows = await this.db.$queryRaw<{ id: string; documentId: string; ownerName: string; code: string; customerName: string; date: string; amount: D }[]>`
      SELECT m.id, d.id AS "documentId", d."ownerName", d.code, d."customerName", m.date::text, m.amount
      FROM (
        SELECT id, "documentId", date, "baseAmount" AS amount FROM "SalesReceipt" WHERE status = 'VALID' AND "baseCurrencyCode" = ${baseCurrencyCode}
        UNION ALL SELECT id, "documentId", date, -"baseAmount" FROM "SalesRefund" WHERE status = 'VALID' AND "baseCurrencyCode" = ${baseCurrencyCode}
      ) m JOIN "SalesDocument" d ON d.id = m."documentId"
      WHERE m.date >= ${`${month}-01`}::date AND m.date < ${`${month}-01`}::date + interval '1 month'
      ORDER BY m.date, d.code, m.id`;
    return rows.map((r) => ({ ...r, amount: new D(r.amount) }));
  }

  async set(actor: Actor, userId: string, monthText: string, body: unknown) {
    if (!idField().safeParse(userId).success) throw notFound();
    const { month } = parse(monthQuery, { month: monthText });
    const { version } = parse(versionInput, body);
    const { percent } = parse(commissionRateSchema, body);
    try {
      return await this.db.$transaction(async (tx) => {
        const user = await tx.user.findUnique({ where: { id: userId }, select: { name: true } });
        if (!user) throw notFound();
        const existing = await tx.commissionRate.findUnique({ where: { userId_month: { userId, month } } });
        if (version !== (existing?.version ?? 0)) throw conflict();
        const before = existing ?? (await tx.commissionRate.findFirst({ where: { userId, month: { lt: month } }, orderBy: { month: 'desc' } }));
        const changes = diff({ commissionPercent: before?.percent.toFixed() ?? null }, { commissionPercent: new Prisma.Decimal(percent).toFixed() });
        if (Object.keys(changes).length === 0) return { version };
        if (existing) {
          const { count } = await tx.commissionRate.updateMany({ where: { userId, month, version }, data: { percent, version: { increment: 1 } } });
          if (count === 0) throw conflict();
        } else await tx.commissionRate.create({ data: { userId, month, percent } });
        await writeAudit(tx, actor, { entity: 'commission-rates', entityId: userId, label: `${user.name} ${month}`, action: 'UPDATE', changes });
        return { version: version + 1 };
      });
    } catch (e) {
      if (isUniqueViolation(e)) throw conflict();
      throw e;
    }
  }
}

@Controller('sales-commission')
export class CommissionController {
  constructor(private readonly commission: CommissionService) {}

  @Need('order.view')
  @Get()
  list(@CurrentActor() actor: Actor, @Query() query: unknown) {
    return this.commission.list(actor, query);
  }

  @Need('sales.commission')
  @Patch(':month/:userId')
  set(@CurrentActor() actor: Actor, @Param('month') month: string, @Param('userId') userId: string, @Body() body: unknown) {
    return this.commission.set(actor, userId, month, body);
  }
}
