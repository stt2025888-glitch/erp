import { Controller, Get, Injectable, Param, Query } from '@nestjs/common';
import { can, day, id as idField, packingOf } from '@erp/shared';
import { z } from 'zod';
import type { Actor } from '../audit.js';
import { CurrentActor, Need, SignedIn } from '../auth/auth.guard.js';
import { ownerScope } from '../auth/scope.js';
import { Db } from '../db.js';
import { addDays, D, dayOf, toDate } from '../decimal.js';
import { forbidden, notFound, parse } from '../errors.js';
import { todayOf } from './common.js';

// 装柜计算要用的纸箱资料、船期一览。都只查不改。规则见 docs/customs.md

const PERMISSION = { shipments: 'shipment.view', orders: 'order.view', quotations: 'quotation.view' } as const;
const kindInput = z.enum(['shipments', 'orders', 'quotations']);
const sailingQuery = z.object({
  today: day().optional(),
  /** 看几个星期 */
  weeks: z.coerce.number().int().min(4).max(16).default(8),
});
/** 一次最多画多少票 */
const MOST = 300;

const packing = { id: true, qtyPerCarton: true, cartonNetWeight: true, cartonGrossWeight: true, cartonVolume: true, cartonLength: true, cartonWidth: true, cartonHeight: true } as const;

@Injectable()
export class PlanningService {
  constructor(private readonly db: Db) {}

  /** 一张发货单、订单或报价有哪些箱子。箱数和重量以发货单上填的为准,没填的按产品的装箱资料算 */
  async cartons(actor: Actor, kindText: string, id: string) {
    const kind = parse(kindInput, kindText);
    if (!can(actor.permissions, PERMISSION[kind])) throw forbidden();
    if (!idField().safeParse(id).success) throw notFound();
    const customer = ownerScope(actor, 'customer');
    const line = { id: true, productId: true, productCode: true, nameZh: true, nameEn: true, unitCode: true, quantity: true } as const;
    const doc =
      kind === 'shipments'
        ? await this.db.shipment.findFirst({ where: { id, customer }, select: { code: true, customerName: true, lines: { select: { ...line, cartons: true, grossWeight: true, volume: true }, orderBy: { position: 'asc' } } } })
        : await this.db.salesDocument.findFirst({ where: { id, kind: kind === 'orders' ? 'ORDER' : 'QUOTATION', customer }, select: { code: true, customerName: true, lines: { select: line, orderBy: { position: 'asc' } } } });
    if (!doc) throw notFound();
    const products = await this.db.product.findMany({ where: { id: { in: doc.lines.map((l) => l.productId) } }, select: packing });
    return {
      code: doc.code,
      customerName: doc.customerName,
      lines: doc.lines.map((l) => {
        const p = products.find((x) => x.id === l.productId)!;
        const text = (v: D | null) => v?.toFixed() ?? null;
        const own = 'cartons' in l ? (l as typeof l & { cartons: number | null; grossWeight: D | null; volume: D | null }) : null;
        const planned = packingOf(l.quantity.toFixed(), { qtyPerCarton: text(p.qtyPerCarton), cartonNetWeight: text(p.cartonNetWeight), cartonGrossWeight: text(p.cartonGrossWeight), cartonVolume: text(p.cartonVolume) });
        const cartons = own?.cartons ?? planned.cartons;
        const each = (total: D | null | undefined, product: D | null, places: number) => (total && own?.cartons ? total.div(own.cartons).toDecimalPlaces(places).toFixed() : text(product));
        return {
          id: l.id,
          productId: l.productId,
          productCode: l.productCode,
          nameZh: l.nameZh,
          nameEn: l.nameEn,
          quantity: l.quantity.toFixed(),
          unitCode: l.unitCode,
          cartons,
          length: text(p.cartonLength),
          width: text(p.cartonWidth),
          height: text(p.cartonHeight),
          weight: each(own?.grossWeight, p.cartonGrossWeight, 3),
          volume: each(own?.volume, p.cartonVolume, 6),
        };
      }),
    };
  }

  /** 从上个星期一开始的几个星期里,要开船、在路上和要到港的货。截止时间在订舱单上 */
  async sailings(actor: Actor, query: unknown) {
    const { today, weeks } = parse(sailingQuery, query);
    const now = todayOf(today);
    const weekday = (new Date(`${now}T00:00:00Z`).getUTCDay() + 6) % 7;
    const from = addDays(now, -weekday - 7);
    const until = addDays(from, weeks * 7);
    const customer = ownerScope(actor, 'customer');
    const range = { gte: toDate(from), lt: toDate(until) };
    const where = { status: { not: 'VOID' }, customer };
    const [rows, undated] = await Promise.all([
      this.db.shipment.findMany({
        where: { ...where, OR: [{ etd: range }, { eta: range }, { etd: { lt: toDate(from) }, eta: { gte: toDate(until) } }] },
        select: {
          id: true, code: true, customerName: true, status: true, loadingPort: true, destinationPort: true, vessel: true, blNo: true, containerNo: true, forwarder: true, etd: true, eta: true,
          bookings: { where: { status: { not: 'VOID' } }, select: { id: true, code: true, status: true, mode: true, containers: true, carrier: true, docCutoff: true, cyCutoff: true, customsCutoff: true }, take: 1 },
          declarations: { where: { status: { not: 'VOID' } }, select: { status: true } },
        },
        orderBy: [{ etd: 'asc' }, { code: 'asc' }],
        take: MOST,
      }),
      // 通知仓库了还没有开船日期的
      this.db.shipment.count({ where: { ...where, status: 'READY', etd: null } }),
    ]);
    return {
      today: now,
      from,
      weeks,
      undated,
      more: rows.length === MOST,
      items: rows.map(({ bookings: [b], declarations, etd, eta, ...s }) => ({
        ...s,
        etd: dayOf(etd),
        eta: dayOf(eta),
        booking: b ?? null,
        declared: declarations.length === 0 ? null : declarations.every((d) => d.status === 'RELEASED') ? 'RELEASED' : 'WAITING',
      })),
    };
  }
}

@Controller()
export class PlanningController {
  constructor(private readonly planning: PlanningService) {}

  /** 三种单据的查看权限不一样,在服务里检查 */
  @SignedIn()
  @Get('container-loading/:kind/:id')
  cartons(@CurrentActor() actor: Actor, @Param('kind') kind: string, @Param('id') id: string) {
    return this.planning.cartons(actor, kind, id);
  }

  @Need('customs.view')
  @Get('sailings')
  sailings(@CurrentActor() actor: Actor, @Query() query: unknown) {
    return this.planning.sailings(actor, query);
  }
}
