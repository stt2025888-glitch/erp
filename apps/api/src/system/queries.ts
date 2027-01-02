import { Controller, Get, Query } from '@nestjs/common';
import { can, day, id as idField, isSensitive, visibleAuditEntities } from '@erp/shared';
import { z } from 'zod';
import { toAuditEntry, type Actor } from '../audit.js';
import { CurrentActor, Need, SignedIn } from '../auth/auth.guard.js';
import { Db } from '../db.js';
import { parse } from '../errors.js';
import { canOwnCustomers, ownerRoles } from '../master/registry.js';

const auditQuery = z.object({
  page: z.coerce.number().int().min(1).max(1_000_000).default(1),
  pageSize: z.coerce.number().int().min(1).max(100).default(20),
  entity: z.string().max(50).optional(),
  userId: idField().optional(),
  q: z.string().trim().max(100).optional(),
  from: day().optional(),
  to: day().optional(),
  /** 浏览器所在时区与 UTC 相差的分钟数(Date.getTimezoneOffset) */
  tz: z.coerce.number().int().min(-900).max(900).default(0),
});

@Controller()
export class QueriesController {
  constructor(private readonly db: Db) {}

  /** 下拉选项。包含已停用的,这样旧资料仍能显示名称;新选时前端只列启用的 */
  @SignedIn() // 每个页面都要用;只有名称,没有敏感内容
  @Get('lookups')
  async lookups(@CurrentActor() actor: Actor) {
    const orderBy = { code: 'asc' } as const;
    const named = { id: true, code: true, nameZh: true, nameEn: true, active: true } as const;
    const [currencies, units, ports, paymentTerms, warehouses, departments, defectTypes, productCategories, workCenters, users, roles] = await Promise.all([
      this.db.currency.findMany({ orderBy, select: { ...named, decimals: true, symbol: true } }),
      this.db.unit.findMany({ orderBy, select: { ...named, decimals: true } }),
      this.db.port.findMany({ orderBy, select: { ...named, country: true } }),
      this.db.paymentTerm.findMany({ orderBy, select: named }),
      this.db.warehouse.findMany({ orderBy, select: { ...named, type: true } }),
      this.db.department.findMany({ orderBy, select: named }),
      this.db.defectType.findMany({ orderBy, select: named }),
      this.db.productCategory.findMany({ orderBy, select: named }),
      this.db.workCenter.findMany({ orderBy, select: named }),
      this.db.user
        .findMany({
          orderBy: { name: 'asc' },
          select: { id: true, name: true, active: true, departmentId: true, ...ownerRoles },
        })
        .then((rows) => rows.map(({ roles, ...u }) => ({ ...u, canOwnCustomers: canOwnCustomers({ roles }) }))),
      can(actor.permissions, 'user.view')
        ? this.db.role
            .findMany({ orderBy: { createdAt: 'asc' }, select: { ...named, permissions: true } })
            .then((rows) => rows.map(({ permissions, ...r }) => ({ ...r, restricted: permissions.some(isSensitive) })))
        : Promise.resolve([]),
    ]);
    return { currencies, units, ports, paymentTerms, warehouses, departments, defectTypes, productCategories, workCenters, users, roles };
  }

  /** 首页用:每种启用的外币最新的一条汇率和它的上一条 */
  @Need('rate.view')
  @Get('current-rates')
  currentRates() {
    return this.db.$queryRaw`
      SELECT code AS "currencyCode", date::text, trim_scale(rate)::text AS rate, trim_scale(previous)::text AS previous FROM (
        SELECT c.code, r.date, r.rate,
               lead(r.rate) OVER w AS previous, row_number() OVER w AS n
        FROM "ExchangeRate" r
        JOIN "Currency" c ON c.code = r."currencyCode" AND c.active
        JOIN "Company" b ON b."baseCurrencyCode" = r."baseCurrencyCode"
        WHERE r.active
        WINDOW w AS (PARTITION BY c.code ORDER BY r.date DESC)
      ) latest WHERE n = 1 ORDER BY date DESC, code`;
  }

  /** 只列出这个人有权限看的那些资料的记录,登记在 shared/audit.ts */
  @Need('audit.view')
  @Get('audit')
  async audit(@CurrentActor() actor: Actor, @Query() query: unknown) {
    const { page, pageSize, entity, userId, q, from, to, tz } = parse(auditQuery, query);
    const localMidnight = (d: string) => new Date(Date.parse(`${d}T00:00:00Z`) + tz * 60_000);
    const where = {
      AND: [{ entity }, actor.isBoss ? {} : { entity: { in: visibleAuditEntities((p) => can(actor.permissions, p)) } }],
      userId,
      ...(q && { label: { contains: q, mode: 'insensitive' as const } }),
      ...((from || to) && {
        at: {
          ...(from && { gte: localMidnight(from) }),
          ...(to && { lt: new Date(localMidnight(to).getTime() + 86_400_000) }),
        },
      }),
    };
    const [rows, total] = await Promise.all([
      this.db.auditLog.findMany({ where, orderBy: { id: 'desc' }, skip: (page - 1) * pageSize, take: pageSize }),
      this.db.auditLog.count({ where }),
    ]);
    return { items: rows.map(toAuditEntry), total };
  }
}
