import { Controller, Get, Query } from '@nestjs/common';
import { can, day, id as idField, type Permission } from '@erp/shared';
import { z } from 'zod';
import { toAuditEntry, type Actor } from '../audit.js';
import { CurrentActor, Need } from '../auth/auth.guard.js';
import { BOM_FEES } from '../bom/bom.js';
import { Db } from '../db.js';
import { parse } from '../errors.js';
import { PRODUCT_COSTS, SALES_SETTINGS } from '../sales/costs.js';

/** 带价格或成本的记录,只给有相应权限的人看 */
const RESTRICTED: [string, Permission][] = [
  [BOM_FEES, 'bom.cost'],
  [PRODUCT_COSTS, 'sales.margin'],
  [SALES_SETTINGS, 'sales.margin'],
  ['quotations', 'quotation.view'],
  ['orders', 'order.view'],
];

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
  @Get('lookups')
  async lookups(@CurrentActor() actor: Actor) {
    const orderBy = { code: 'asc' } as const;
    const named = { id: true, code: true, nameZh: true, nameEn: true, active: true } as const;
    const [currencies, units, ports, paymentTerms, warehouses, users, roles] = await Promise.all([
      this.db.currency.findMany({ orderBy, select: { ...named, decimals: true, symbol: true } }),
      this.db.unit.findMany({ orderBy, select: { ...named, decimals: true } }),
      this.db.port.findMany({ orderBy, select: { ...named, country: true } }),
      this.db.paymentTerm.findMany({ orderBy, select: named }),
      this.db.warehouse.findMany({ orderBy, select: { ...named, type: true } }),
      this.db.user.findMany({ orderBy: { name: 'asc' }, select: { id: true, name: true, active: true } }),
      can(actor.permissions, 'user.view')
        ? this.db.role.findMany({ orderBy: { createdAt: 'asc' }, select: named })
        : Promise.resolve([]),
    ]);
    return { currencies, units, ports, paymentTerms, warehouses, users, roles };
  }

  @Need('audit.view')
  @Get('audit')
  async audit(@CurrentActor() actor: Actor, @Query() query: unknown) {
    const { page, pageSize, entity, userId, q, from, to, tz } = parse(auditQuery, query);
    const localMidnight = (d: string) => new Date(Date.parse(`${d}T00:00:00Z`) + tz * 60_000);
    const where = {
      entity,
      NOT: { entity: { in: RESTRICTED.filter(([, p]) => !can(actor.permissions, p)).map(([e]) => e) } },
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
