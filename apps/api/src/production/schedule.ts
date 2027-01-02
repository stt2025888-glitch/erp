import { Body, Controller, Get, HttpCode, Injectable, Param, Post, Query } from '@nestjs/common';
import { hourlyRateSchema, id as idField, productTimeSchema, scheduleSchema, type OperationTime, type ScheduledOperation } from '@erp/shared';
import { z } from 'zod';
import { diff, writeAudit, type Actor } from '../audit.js';
import { CurrentActor, Need } from '../auth/auth.guard.js';
import { Db, type Tx } from '../db.js';
import { addDays, D, dayOf, toDate } from '../decimal.js';
import { AppError, conflict, fieldError, isUniqueViolation, notFound, parse } from '../errors.js';
import { stockTotals } from '../stock/ledger.js';
import { orderLabel, ProductionService } from './orders.js';
import { DEFAULT_OUTSIDE_DAYS, planOrders, type PlannedOperation } from './plan.js';
import { countOperations, finishedByOrder, issuedByMaterial } from './progress.js';
import { sameTime, timesOf, type Times } from './times.js';

// 生产排程:工时、每小时成本、急不急,和按现在的进度算出来的排程。规则见 docs/production.md
// 排程不存下来,每次打开都按最新的报工、库存和在途重新算

/** 显示几个星期 */
const WEEKS = 8;
/** 车间看板画最近几天的入库 */
const BOARD_DAYS = 14;
const versionInput = z.object({ version: z.number().int().min(0) });
const workQuery = z.object({ from: z.iso.date(), to: z.iso.date() });
const scheduleQuery = z.object({
  /** 1 是把还没下达的草稿也排进去看看 */
  draft: z.enum(['0', '1']).default('0'),
});
@Injectable()
export class ScheduleService {
  constructor(
    private readonly db: Db,
    private readonly orders: ProductionService,
  ) {}

  async schedule(query: unknown) {
    const { draft } = parse(scheduleQuery, query);
    const today = new Date().toISOString().slice(0, 10);
    const [rows, centers, calendar, totals, arriving] = await Promise.all([
      this.db.productionOrder.findMany({
        where: { status: { in: draft === '1' ? ['EFFECTIVE', 'DRAFT'] : ['EFFECTIVE'] } },
        include: {
          materials: { orderBy: { position: 'asc' } },
          operations: { orderBy: { position: 'asc' }, include: { supplier: { select: { leadTimeDays: true } } } },
          reports: { where: { status: 'VALID' } },
          schedule: true,
          product: { select: { type: true, time: { select: { operations: true } } } },
        },
      }),
      this.db.workCenter.findMany({ orderBy: { code: 'asc' } }),
      this.db.calendarDay.findMany({ where: { active: true } }),
      stockTotals(this.db),
      this.db.$queryRaw<{ productId: string; date: Date | null; quantity: D }[]>`
        SELECT l."productId", o."deliveryDate" AS date, l.quantity - COALESCE(m.received, 0) AS quantity
        FROM "PurchaseLine" l JOIN "PurchaseOrder" o ON o.id = l."orderId" AND o.status = 'EFFECTIVE'
        LEFT JOIN LATERAL (
          SELECT sum(s.quantity) AS received FROM "StockMove" s JOIN "StockDocument" d ON d.id = s."documentId"
          WHERE s."refId" = l.id AND d.kind IN ('PURCHASE', 'PURCHASE_RETURN')
        ) m ON true
        WHERE l.quantity > COALESCE(m.received, 0)`,
    ]);
    const [finished, issued] = await Promise.all([finishedByOrder(this.db, rows.map((r) => r.id)), issuedByMaterial(this.db, rows.flatMap((r) => r.materials.map((m) => m.id)))]);
    const stock = new Map([...totals].map(([id, t]) => [id, new D(t.usable).minus(t.reserved)]));
    const incoming = new Map<string, { date: string; quantity: D }[]>();
    for (const a of arriving) {
      // 交货日已经过了还没到的,当作今天到
      const date = dayOf(a.date);
      incoming.set(a.productId, [...(incoming.get(a.productId) ?? []), { date: date && date > today ? date : today, quantity: new D(a.quantity) }]);
    }

    // 急单在前,再按交期;草稿排在最后
    const sorted = rows
      .map((r) => ({ ...r, priority: r.schedule?.priority ?? 0, due: dayOf(r.dueDate) }))
      .sort(
        (a, b) =>
          Number(a.status === 'DRAFT') - Number(b.status === 'DRAFT') || b.priority - a.priority || (a.due ?? '9').localeCompare(b.due ?? '9') || a.code.localeCompare(b.code),
      );
    const details = new Map<string, { remaining: D; time: ScheduledOperation }>();
    const input = sorted.map((r) => {
      const counts = countOperations(r.quantity, r.operations, r.reports);
      const times = timesOf(r, r.schedule?.operations, r.product.time?.operations);
      return {
        id: r.id,
        productId: r.productId,
        remaining: D.max(new D(r.quantity).minus(finished.get(r.id) ?? 0), 0),
        operations: r.operations.map((o): PlannedOperation => {
          const c = counts.get(o.id)!;
          const time = times.get(o.id)!;
          const remaining = D.max(new D(r.quantity).minus(c.good), 0);
          details.set(o.id, { remaining, time });
          const sends = r.reports.filter((x) => x.operationId === o.id && x.kind === 'SEND').map((x) => dayOf(x.date)!);
          return {
            id: o.id,
            outsourced: o.type === 'OUTSOURCED',
            remaining,
            started: !c.good.plus(c.scrap).isZero(),
            outside: D.max(c.sent.minus(c.good).minus(c.scrap), 0),
            sentOn: sends.sort().at(-1) ?? null,
            dueDate: dayOf(o.dueDate),
            centerId: time.workCenterId,
            unitMinutes: time.unitMinutes ? new D(time.unitMinutes) : null,
            setupMinutes: new D(time.setupMinutes),
            outsideDays: time.outsideDays ?? o.supplier?.leadTimeDays ?? null,
            notBefore: time.notBefore,
          };
        }),
        materials: r.materials.map((m) => ({ id: m.id, productId: m.productId, left: D.max(new D(m.required).minus(issued.get(m.id)?.quantity ?? 0), 0), operationId: m.operationId })),
      };
    });
    const capacity = new Map(centers.filter((c) => c.active).map((c) => [c.id, { id: c.id, minutes: Number(c.dailyHours.times(60).floor().toFixed(0)), rest: c.rest }]));
    const { results, booked, working } = planOrders(input, capacity, new Map(calendar.map((c) => [dayOf(c.date)!, c.kind])), stock, incoming, today);

    const monday = addDays(today, -((new Date(`${today}T00:00:00Z`).getUTCDay() + 6) % 7));
    const daysLate = (end: string, due: string | null) => (due && end > due ? Math.round((Date.parse(end) - Date.parse(due)) / 86_400_000) : 0);
    return {
      today,
      monday,
      weeks: WEEKS,
      orders: sorted.map((r) => {
        const result = results.get(r.id)!;
        return {
          id: r.id,
          code: r.code,
          status: r.status,
          type: r.product.type,
          productCode: r.productCode,
          nameZh: r.nameZh,
          nameEn: r.nameEn,
          spec: r.spec,
          unitCode: r.unitCode,
          quantity: r.quantity.toFixed(),
          finished: (finished.get(r.id) ?? new D(0)).toFixed(),
          salesOrderCode: r.salesOrderCode,
          dueDate: r.due,
          priority: r.priority,
          start: result.start,
          end: result.end,
          late: daysLate(result.end, r.due),
          materialsOn: result.materialsOn,
          short: result.short.map((s) => {
            const m = r.materials.find((x) => x.id === s.materialId)!;
            return { productCode: m.productCode, nameZh: m.nameZh, nameEn: m.nameEn, unitCode: m.unitCode, quantity: s.quantity.toFixed() };
          }),
          operations: r.operations.map((o) => {
            const { remaining, time } = details.get(o.id)!;
            const at = result.operations.find((x) => x.id === o.id);
            return {
              id: o.id,
              name: o.name,
              type: o.type,
              supplierName: o.supplierName,
              workCenterId: time.workCenterId,
              remaining: remaining.toFixed(),
              /** 做完了的没有日期 */
              start: at?.start ?? null,
              end: at?.end ?? null,
              minutes: at?.minutes ?? 0,
              days: at?.days ?? [],
              guess: at?.guess ?? false,
            };
          }),
        };
      }),
      centers: centers
        .filter((c) => c.active || booked.has(c.id))
        .map((c) => {
          const taken = booked.get(c.id) ?? new Map<string, number>();
          const minutes = capacity.get(c.id)?.minutes ?? 0;
          let freeOn = today;
          while (minutes > 0 && (!working(freeOn, c.rest) || (taken.get(freeOn) ?? 0) >= minutes) && freeOn < addDays(today, 730)) freeOn = addDays(freeOn, 1);
          return {
            id: c.id,
            code: c.code,
            nameZh: c.nameZh,
            nameEn: c.nameEn,
            dailyHours: c.dailyHours.toFixed(),
            /** 最早哪天还有空 */
            freeOn,
            weeks: Array.from({ length: WEEKS }, (_, i) => {
              const days = Array.from({ length: 7 }, (_, d) => addDays(monday, i * 7 + d)).filter((d) => d >= today);
              return {
                from: addDays(monday, i * 7),
                capacity: days.filter((d) => working(d, c.rest)).length * minutes,
                booked: days.reduce((s, d) => s + (taken.get(d) ?? 0), 0),
              };
            }),
          };
        }),
    };
  }

  /** 车间看板:挂在电视上看的,没有客户、没有价格 */
  async board() {
    const plan = await this.schedule({});
    const from = addDays(plan.today, -(BOARD_DAYS - 1));
    const [reports, doneToday, people, finished] = await Promise.all([
      this.db.productionReport.findMany({
        where: { status: 'VALID' },
        orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
        take: 7,
        select: { id: true, kind: true, date: true, quantity: true, scrap: true, worker: true, createdAt: true, operation: { select: { name: true } }, order: { select: { code: true, nameZh: true, nameEn: true, unitCode: true } } },
      }),
      this.db.productionReport.groupBy({ by: ['operationId'], where: { status: 'VALID', kind: { not: 'SEND' }, date: toDate(plan.today) }, _sum: { quantity: true } }),
      this.db.productionReport.groupBy({ by: ['worker'], where: { status: 'VALID', kind: 'REPORT', date: toDate(plan.today), worker: { not: '' } } }),
      // 冲回的是负数,加起来就抵掉了
      this.db.$queryRaw<{ date: Date; unitCode: string; quantity: D }[]>`
        SELECT d.date, o."unitCode", sum(m.quantity) AS quantity FROM "StockMove" m JOIN "StockDocument" d ON d.id = m."documentId" JOIN "ProductionOrder" o ON o.id = m."refId"
        WHERE d.kind = 'FINISH' AND d.date BETWEEN ${toDate(from)} AND ${toDate(plan.today)} GROUP BY 1, 2`,
    ]);
    // 不同单位不能加在一起,画入库最多的那种单位
    const units = new Map<string, D>();
    for (const f of finished) units.set(f.unitCode, (units.get(f.unitCode) ?? new D(0)).plus(f.quantity));
    const unitCode = [...units].sort((a, b) => b[1].comparedTo(a[1]))[0]?.[0] ?? '';
    const on = (date: string) => finished.filter((f) => f.unitCode === unitCode && dayOf(f.date) === date).reduce((s, f) => s.plus(f.quantity), new D(0)).toFixed();
    const today = new Map(doneToday.map((r) => [r.operationId, r._sum.quantity?.toFixed() ?? '0']));
    return {
      today: plan.today,
      orders: plan.orders.map((o) => ({
        id: o.id, code: o.code, type: o.type, productCode: o.productCode, nameZh: o.nameZh, nameEn: o.nameEn, unitCode: o.unitCode, quantity: o.quantity, finished: o.finished, dueDate: o.dueDate, priority: o.priority, late: o.late, short: o.short.length,
        operations: o.operations.map((p) => ({ id: p.id, name: p.name, good: new D(o.quantity).minus(p.remaining).toFixed(), today: today.get(p.id) ?? '0' })),
      })),
      people: people.length,
      unitCode,
      days: Array.from({ length: BOARD_DAYS }, (_, i) => addDays(from, i)).map((date) => ({ date, quantity: on(date) })),
      centers: plan.centers.map((c) => ({ id: c.id, nameZh: c.nameZh, nameEn: c.nameEn, freeOn: c.freeOn, capacity: c.weeks[0]!.capacity, booked: c.weeks[0]!.booked })),
      reports: reports.map((r) => ({ id: r.id, kind: r.kind, at: r.createdAt, quantity: r.quantity.toFixed(), scrap: r.scrap.toFixed(), worker: r.kind === 'REPORT' ? r.worker : '', operation: r.operation.name, ...r.order })),
    };
  }

  // ───────────── 一张生产单的设置 ─────────────

  async get(id: string) {
    if (!idField().safeParse(id).success) throw notFound();
    const order = await this.db.productionOrder.findUnique({
      where: { id },
      include: { operations: { orderBy: { position: 'asc' }, include: { supplier: { select: { leadTimeDays: true } } } }, schedule: true, product: { select: { time: true } } },
    });
    if (!order) throw notFound();
    const times = timesOf(order, order.schedule?.operations, order.product.time?.operations);
    return {
      version: order.schedule?.version ?? 0,
      priority: order.schedule?.priority ?? 0,
      operations: order.operations.map((o) => ({
        ...times.get(o.id)!,
        name: o.name,
        type: o.type,
        supplierName: o.supplierName,
        /** 没填天数时按这个算 */
        usualDays: o.supplier?.leadTimeDays ?? DEFAULT_OUTSIDE_DAYS,
      })),
    };
  }

  async set(actor: Actor, id: string, body: unknown) {
    const { version } = parse(versionInput, body);
    const input = parse(scheduleSchema, body);
    await this.db.$transaction(async (tx) => {
      const order = await this.orders.lock(tx, id);
      if (!['DRAFT', 'EFFECTIVE'].includes(order.status)) throw new AppError(422, 'salesStatus');
      const existing = await tx.productionSchedule.findUnique({ where: { orderId: id } });
      if ((existing?.version ?? 0) !== version) throw conflict();
      const time = await tx.productTime.findUnique({ where: { productId: order.productId } });
      const names = await this.centerNames(tx, input.operations);
      const before = timesOf(order, existing?.operations, time?.operations);
      const next = input.operations.map((o, i) => {
        const operation = order.operations.find((x) => x.id === o.operationId);
        if (!operation) throw fieldError(`operations.${i}.operationId`, 'reference');
        return { ...o, ...(operation.type === 'OUTSOURCED' ? { workCenterId: null, unitMinutes: null, setupMinutes: '0' } : { outsideDays: null }) };
      });
      let usual = (time?.operations ?? []) as OperationTime[];
      if (input.asStandard) {
        const changed = next.flatMap((o) => {
          const { bomOperationId } = order.operations.find((x) => x.id === o.operationId)!;
          const { notBefore: _, ...rest } = o;
          return bomOperationId ? [{ ...rest, operationId: bomOperationId }] : [];
        });
        usual = [...usual.filter((u) => !changed.some((c) => c.operationId === u.operationId)), ...changed];
        await this.writeTimes(tx, actor, order.productId, `${order.productCode} ${order.nameZh}`, time, usual, new Map(order.operations.map((o) => [o.bomOperationId ?? '', o.name])));
      }
      // 跟标准工时一样的不另外存,以后改了标准工时会跟着变
      const standard = timesOf(order, [], usual);
      const own = next.filter((o) => o.notBefore || !sameTime(o, standard.get(o.operationId)!));
      const data = { priority: input.priority, operations: own, updatedByName: actor.name };
      await tx.productionSchedule.upsert({ where: { orderId: id }, create: { orderId: id, ...data }, update: { ...data, version: { increment: 1 } } });
      const all = new Map([...names, ...(await this.centerNames(tx, [...before.values()], true))]);
      const text = (times: Map<string, ScheduledOperation>) => order.operations.map((o) => [o.name, describeTime(times.get(o.id)!, all)].join(': ')).filter((v) => !v.endsWith(': '));
      const changes = diff(
        { priority: existing?.priority ?? 0, operationTimes: text(before) },
        { priority: input.priority, operationTimes: text(timesOf(order, own, usual)) },
      );
      if (Object.keys(changes).length) await writeAudit(tx, actor, { entity: 'production-orders', entityId: id, label: orderLabel(order), action: 'SCHEDULE', changes });
    });
    return this.get(id);
  }

  // ───────────── 标准工时 ─────────────

  async times(productId: string) {
    if (!idField().safeParse(productId).success) throw notFound();
    const row = await this.db.productTime.findUnique({ where: { productId } });
    return { version: row?.version ?? 0, operations: row?.operations ?? [], updatedByName: row?.updatedByName ?? null, updatedAt: row?.updatedAt ?? null };
  }

  async setTimes(actor: Actor, productId: string, body: unknown) {
    if (!idField().safeParse(productId).success) throw notFound();
    const { version } = parse(versionInput, body);
    const { operations } = parse(productTimeSchema, body);
    try {
      await this.db.$transaction(async (tx) => {
        const product = await tx.product.findUnique({ where: { id: productId } });
        if (!product) throw notFound();
        await tx.$queryRaw`SELECT "productId" FROM "ProductTime" WHERE "productId" = ${productId}::uuid FOR UPDATE`;
        const existing = await tx.productTime.findUnique({ where: { productId } });
        if ((existing?.version ?? 0) !== version) throw conflict();
        const known = await tx.bomOperation.findMany({ where: { id: { in: operations.map((o) => o.operationId) }, bom: { productId } }, select: { id: true, name: true } });
        operations.forEach((o, i) => {
          if (!known.some((k) => k.id === o.operationId)) throw fieldError(`operations.${i}.operationId`, 'reference');
        });
        await this.centerNames(tx, operations);
        // 别的版本里的工序没有显示出来,照旧留着
        const kept = ((existing?.operations ?? []) as OperationTime[]).filter((o) => !operations.some((x) => x.operationId === o.operationId));
        await this.writeTimes(tx, actor, productId, `${product.code} ${product.nameZh}`, existing, [...kept, ...operations], new Map(known.map((k) => [k.id, k.name])));
      });
    } catch (e) {
      throw isUniqueViolation(e) ? conflict() : e;
    }
    return this.times(productId);
  }

  private async writeTimes(tx: Tx, actor: Actor, productId: string, label: string, existing: { operations: unknown } | null, next: OperationTime[], operationNames: Map<string, string>) {
    const before = (existing?.operations ?? []) as OperationTime[];
    const names = await this.centerNames(tx, [...before, ...next], true);
    const text = (list: OperationTime[]) => list.filter((o) => operationNames.has(o.operationId)).map((o) => `${operationNames.get(o.operationId)}: ${describeTime(o, names)}`);
    const changes = diff({ operationTimes: text(before) }, { operationTimes: text(next) });
    if (Object.keys(changes).length === 0) return;
    const data = { operations: next, updatedByName: actor.name };
    // 不用 upsert:两个人同时第一次填时,后一个要报冲突,不能盖掉前一个
    if (existing) await tx.productTime.update({ where: { productId }, data: { ...data, version: { increment: 1 } } });
    else {
      await tx.productTime.create({ data: { productId, ...data } }).catch((e: unknown) => {
        throw isUniqueViolation(e) ? conflict() : e;
      });
    }
    await writeAudit(tx, actor, { entity: 'product-times', entityId: productId, label, action: existing ? 'UPDATE' : 'CREATE', changes });
  }

  /** 工作中心的名称。any 为真时停用的也可以(只用来显示旧内容) */
  private async centerNames(tx: Tx, operations: { workCenterId: string | null }[], any = false) {
    const rows = await tx.workCenter.findMany({ where: { id: { in: operations.flatMap((o) => o.workCenterId ?? []) } } });
    if (!any) {
      operations.forEach((o, i) => {
        if (o.workCenterId && !rows.some((r) => r.id === o.workCenterId)) throw fieldError(`operations.${i}.workCenterId`, 'reference');
      });
    }
    return new Map(rows.map((r) => [r.id, r.nameZh]));
  }

  // ───────────── 报工汇总 ─────────────

  /** 半年里报过工的人。报工时从这里选,名字写法才一样 */
  async workers() {
    const rows = await this.db.productionReport.groupBy({ by: ['worker'], where: { kind: 'REPORT', status: 'VALID', worker: { not: '' }, date: { gte: toDate(addDays(new Date().toISOString().slice(0, 10), -180)) } }, _count: true, orderBy: { _count: { worker: 'desc' } }, take: 300 });
    return rows.map((r) => r.worker);
  }

  /** 一段时间里每个人、每道工序做了多少。标准工时按产品现在的标准工时算,报废的也花了时间 */
  async work(query: unknown) {
    const { from, to } = parse(workQuery, query);
    const rows = await this.db.$queryRaw<{ person: boolean; worker: string | null; name: string | null; reports: number; quantity: D; scrap: D; hours: D | null; standard: D | null; comparableHours: D | null; comparable: D | null }[]>`
      WITH work AS (
        SELECT r.worker, p.name, r.quantity, r.scrap, r.hours,
          (r.quantity + r.scrap) * t.minutes / 60 AS standard
        FROM "ProductionReport" r
        JOIN "ProductionOperation" p ON p.id = r."operationId"
        JOIN "ProductionOrder" o ON o.id = r."orderId"
        LEFT JOIN "ProductTime" pt ON pt."productId" = o."productId"
        LEFT JOIN LATERAL (
          SELECT (x->>'unitMinutes')::numeric AS minutes FROM jsonb_array_elements(pt.operations) x
          WHERE x->>'operationId' = p."bomOperationId"::text LIMIT 1
        ) t ON true
        WHERE r.status = 'VALID' AND r.kind = 'REPORT' AND r.date BETWEEN ${from}::date AND ${to}::date
      )
      SELECT GROUPING(worker) = 0 AS person, worker, name, count(*)::int AS reports, sum(quantity) AS quantity, sum(scrap) AS scrap,
        sum(hours) AS hours, sum(standard) AS standard,
        sum(hours) FILTER (WHERE standard IS NOT NULL) AS "comparableHours",
        sum(standard) FILTER (WHERE hours IS NOT NULL) AS comparable
      FROM work GROUP BY GROUPING SETS ((worker), (name))
      ORDER BY sum(quantity) DESC, worker, name`;
    const view = (r: (typeof rows)[number]) => {
      const made = new D(r.quantity).plus(r.scrap);
      return {
        name: (r.person ? r.worker : r.name) ?? '',
        reports: r.reports,
        quantity: new D(r.quantity).toFixed(),
        scrap: new D(r.scrap).toFixed(),
        scrapRate: made.isZero() ? '0' : new D(r.scrap).div(made).times(100).toDecimalPlaces(1).toFixed(),
        hours: r.hours === null ? null : new D(r.hours).toFixed(),
        standard: r.standard === null ? null : new D(r.standard).toDecimalPlaces(1).toFixed(),
        /** 只比两边都有工时的报工 */
        efficiency: r.comparable === null || r.comparableHours === null ? null : new D(r.comparable).div(r.comparableHours).times(100).toDecimalPlaces(0).toFixed(),
      };
    };
    return { from, to, workers: rows.filter((r) => r.person).map(view), operations: rows.filter((r) => !r.person).map(view) };
  }

  // ───────────── 每小时成本 ─────────────

  async rate(workCenterId: string) {
    if (!idField().safeParse(workCenterId).success) throw notFound();
    const center = await this.db.workCenter.findUnique({ where: { id: workCenterId }, include: { rate: true } });
    if (!center) throw notFound();
    const { baseCurrencyCode } = await this.db.company.findUniqueOrThrow({ where: { id: 1 } });
    return { version: center.rate?.version ?? 0, hourlyRate: center.rate?.hourlyRate.toFixed() ?? null, currencyCode: baseCurrencyCode, updatedByName: center.rate?.updatedByName ?? null };
  }

  async setRate(actor: Actor, workCenterId: string, body: unknown) {
    if (!idField().safeParse(workCenterId).success) throw notFound();
    const { version } = parse(versionInput, body);
    const { hourlyRate } = parse(hourlyRateSchema, body);
    await this.db.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT id FROM "WorkCenter" WHERE id = ${workCenterId}::uuid FOR UPDATE`;
      const center = await tx.workCenter.findUnique({ where: { id: workCenterId }, include: { rate: true } });
      if (!center) throw notFound();
      if ((center.rate?.version ?? 0) !== version) throw conflict();
      const before = center.rate?.hourlyRate.toFixed() ?? null;
      if (before === hourlyRate) return;
      const data = { hourlyRate, updatedByName: actor.name };
      await tx.workCenterRate.upsert({ where: { workCenterId }, create: { workCenterId, ...data }, update: { ...data, version: { increment: 1 } } });
      await writeAudit(tx, actor, { entity: 'work-center-rates', entityId: workCenterId, label: `${center.code} ${center.nameZh}`, action: 'UPDATE', changes: { hourlyRate: [before, hourlyRate] } });
    });
    return this.rate(workCenterId);
  }
}

/** 操作记录里的一行,例:冲压组,每件 2 分钟,准备 30 分钟 */
const describeTime = (o: Times & { notBefore?: string | null }, names: Map<string, string>) =>
  [
    o.workCenterId && names.get(o.workCenterId),
    o.unitMinutes && `${o.unitMinutes} min`,
    o.setupMinutes !== '0' && `+${o.setupMinutes} min`,
    o.outsideDays !== null && `${o.outsideDays} d`,
    o.notBefore && `≥ ${o.notBefore}`,
  ]
    .filter(Boolean)
    .join(' · ');

@Controller('production')
export class ScheduleController {
  constructor(private readonly service: ScheduleService) {}

  @Need('production.view')
  @Get('schedule')
  schedule(@Query() query: unknown) {
    return this.service.schedule(query);
  }

  @Need('production.view')
  @Get('board')
  board() {
    return this.service.board();
  }

  @Need('production.view')
  @Get('workers')
  workers() {
    return this.service.workers();
  }

  @Need('production.view')
  @Get('work')
  work(@Query() query: unknown) {
    return this.service.work(query);
  }

  @Need('production.view')
  @Get('orders/:id/schedule')
  get(@Param('id') id: string) {
    return this.service.get(id);
  }

  @Need('production.edit')
  @Post('orders/:id/schedule')
  @HttpCode(200)
  set(@CurrentActor() actor: Actor, @Param('id') id: string, @Body() body: unknown) {
    return this.service.set(actor, id, body);
  }

  @Need('production.view')
  @Get('times/:productId')
  times(@Param('productId') productId: string) {
    return this.service.times(productId);
  }

  @Need('production.edit')
  @Post('times/:productId')
  @HttpCode(200)
  setTimes(@CurrentActor() actor: Actor, @Param('productId') productId: string, @Body() body: unknown) {
    return this.service.setTimes(actor, productId, body);
  }

  @Need('bom.cost')
  @Get('rates/:id')
  rate(@Param('id') id: string) {
    return this.service.rate(id);
  }

  @Need('bom.cost')
  @Post('rates/:id')
  @HttpCode(200)
  setRate(@CurrentActor() actor: Actor, @Param('id') id: string, @Body() body: unknown) {
    return this.service.setRate(actor, id, body);
  }
}
