import { Controller, Get, Injectable, Param, Query } from '@nestjs/common';
import { day, id as idField } from '@erp/shared';
import { z } from 'zod';
import { toAuditEntry, type Actor } from '../audit.js';
import { CurrentActor, Need } from '../auth/auth.guard.js';
import { ownerScope } from '../auth/scope.js';
import { Db, type Tx } from '../db.js';
import { D, dayOf } from '../decimal.js';
import { notFound, parse } from '../errors.js';
import type { Prisma } from '../generated/prisma/client.js';
import { lockCustomer } from '../shipping/shipping.js';

// 订舱、报关、单证和退税几个模块共用的查询。规则见 docs/customs.md

export const pageQuery = z.object({
  page: z.coerce.number().int().min(1).max(1_000_000).default(1),
  pageSize: z.coerce.number().int().min(1).max(100).default(20),
  q: z.string().trim().max(100).default(''),
});
export const optionQuery = z.object({ q: z.string().trim().max(100).default(''), id: idField().optional() });
export const like = (q: string) => ({ contains: q, mode: 'insensitive' as const });
export const todayOf = (v?: string) => v ?? new Date().toISOString().slice(0, 10);
export const todayQuery = day().optional();

const full = { lines: { orderBy: { position: 'asc' } } } as const satisfies Prisma.ShipmentInclude;

/** 锁住发货单和它的客户,跟出货、退货的处理顺序一样 */
export async function lockShipment(tx: Tx, actor: Actor, id: string) {
  if (!idField().safeParse(id).success) throw notFound();
  const where = { id, customer: ownerScope(actor, 'customer') };
  const found = await tx.shipment.findFirst({ where, select: { customerId: true } });
  if (!found) throw notFound();
  await lockCustomer(tx, found.customerId);
  await tx.$queryRaw`SELECT id FROM "Shipment" WHERE id = ${id}::uuid FOR UPDATE`;
  return tx.shipment.findFirstOrThrow({ where, include: full });
}

export async function historyOf(db: Db, entity: string, entityId: string) {
  const rows = await db.auditLog.findMany({ where: { entity, entityId }, orderBy: { id: 'desc' }, take: 200 });
  return rows.map(toAuditEntry);
}

/** 货代、报关行等,只给编号和名称 */
export async function supplierOptions(client: Db, query: unknown) {
  const { q, id } = parse(optionQuery, query);
  return client.supplier.findMany({
    where: id ? { id } : { active: true, OR: [{ code: like(q) }, { name: like(q) }, { nameEn: like(q) }, { shortName: like(q) }] },
    select: { id: true, code: true, name: true, active: true },
    orderBy: { code: 'asc' },
    take: 30,
  });
}

export interface RateFound {
  hsCode: string;
  nameZh: string;
  vatRate: string;
  refundRate: string;
  effectiveFrom: string;
  unit1: string;
  unit2: string;
  elements: string;
  basis: string;
}
/** 某个海关编码在某一天适用的退税率:编码写得最长的优先,再看日期最近的 */
export async function findRates(client: Db | Tx, items: { hsCode: string; on: string }[]): Promise<(RateFound | null)[]> {
  const prefixes = new Set(items.flatMap(({ hsCode }) => Array.from({ length: Math.max(hsCode.length - 3, 0) }, (_, i) => hsCode.slice(0, i + 4))));
  const rows = prefixes.size ? await client.refundRate.findMany({ where: { active: true, hsCode: { in: [...prefixes] } }, orderBy: { effectiveFrom: 'desc' } }) : [];
  return items.map(({ hsCode, on }) => {
    const best = rows
      .filter((r) => hsCode.startsWith(r.hsCode) && dayOf(r.effectiveFrom)! <= on)
      .sort((a, b) => b.hsCode.length - a.hsCode.length || b.effectiveFrom.getTime() - a.effectiveFrom.getTime())[0];
    return best
      ? {
          hsCode: best.hsCode,
          nameZh: best.nameZh,
          vatRate: new D(best.vatRate).toFixed(),
          refundRate: new D(best.refundRate).toFixed(),
          effectiveFrom: dayOf(best.effectiveFrom)!,
          unit1: best.unit1,
          unit2: best.unit2,
          elements: best.elements,
          basis: best.basis,
        }
      : null;
  });
}

/** 申报退税、退回报关单、作废发票都先拿这把锁,一件一件处理,同一张发票不会配两次 */
export const lockRefunds = (tx: Tx) => tx.$queryRaw`SELECT id FROM "RefundSetting" WHERE id = 1 FOR UPDATE`;

@Injectable()
export class CustomsService {
  constructor(private readonly db: Db) {}

  /** 一票货的订舱、报关和单证放在一起看 */
  async shipment(actor: Actor, id: string) {
    if (!idField().safeParse(id).success) throw notFound();
    const row = await this.db.shipment.findFirst({
      where: { id, customer: ownerScope(actor, 'customer') },
      select: {
        id: true,
        status: true,
        bookings: { select: { id: true, code: true, status: true, mode: true, docCutoff: true, cyCutoff: true, customsCutoff: true }, orderBy: { createdAt: 'desc' } },
        declarations: { select: { id: true, code: true, status: true, declarationNo: true, exportedOn: true, total: true, currencyCode: true, refundable: true }, orderBy: { code: 'asc' } },
      },
    });
    if (!row) throw notFound();
    return { ...row, declarations: row.declarations.map((d) => ({ ...d, exportedOn: dayOf(d.exportedOn), total: d.total.toFixed() })) };
  }
}

@Controller('customs')
export class CustomsController {
  constructor(
    private readonly customs: CustomsService,
    private readonly db: Db,
  ) {}

  @Need('customs.view')
  @Get('shipments/:id')
  shipment(@CurrentActor() actor: Actor, @Param('id') id: string) {
    return this.customs.shipment(actor, id);
  }

  @Need('customs.edit')
  @Get('options/suppliers')
  suppliers(@Query() query: unknown) {
    return supplierOptions(this.db, query);
  }
}
