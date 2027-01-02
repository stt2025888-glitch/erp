import { Body, Controller, Get, HttpCode, Injectable, Param, Post } from '@nestjs/common';
import { finishSchema, hasScale, id as idField, issueSchema, reportSchema, reverseSchema, text } from '@erp/shared';
import { z } from 'zod';
import { writeAudit, type Actor } from '../audit.js';
import { CurrentActor, Need } from '../auth/auth.guard.js';
import { Db, type Tx } from '../db.js';
import { D, dayOf, money4, sum, toDate } from '../decimal.js';
import { AppError, conflict, fieldError, isUniqueViolation, notFound, parse } from '../errors.js';
import { autoReserve, releaseForOut } from '../sales/follow.js';
import { checkOpenDate, lockStock, postOnce, postStock, reverseStock, type NewMove } from '../stock/ledger.js';
import { auditStock, describeMoves, splitSerials } from '../stock/stock.js';
import { costOf, orderLabel, ProductionService, type FullOrder } from './orders.js';
import { countOperations, finishedByOrder, issuedByMaterial } from './progress.js';

// 车间和仓库做的事:报工、外加工发出和收回、领料、退料、完工入库。规则见 docs/production.md

const voidInput = z.object({ reason: text(500) });

@Injectable()
export class FloorService {
  constructor(
    private readonly db: Db,
    private readonly orders: ProductionService,
  ) {}

  // ───────────── 报工 ─────────────

  async report(actor: Actor, id: string, body: unknown) {
    const input = parse(reportSchema, body);
    const done = async () => {
      const row = await this.db.productionReport.findUnique({ where: { id: input.id } });
      if (row && (row.createdById !== actor.id || row.orderId !== id)) throw conflict();
      return row !== null;
    };
    if (await done()) return this.orders.get(actor, id);
    try {
      await this.db.$transaction(async (tx) => {
        const order = await this.open(tx, id);
        const operation = order.operations.find((o) => o.id === input.operationId);
        if (!operation) throw fieldError('operationId', 'reference');
        if ((operation.type === 'OUTSOURCED') !== (input.kind !== 'REPORT')) throw fieldError('kind', 'invalid');
        const unit = await tx.unit.findUniqueOrThrow({ where: { code: order.unitCode } });
        for (const field of ['quantity', 'scrap'] as const) if (!hasScale(input[field], unit.decimals)) throw fieldError(field, 'scale');
        if (input.date < dayOf(order.date)!) throw fieldError('date', 'beforeDate');
        await checkOpenDate(tx, input.date);
        const report = { ...input, orderId: id, date: toDate(input.date) };
        await tx.productionReport.create({ data: { ...report, createdById: actor.id, createdByName: actor.name } });
        await this.check(tx, { ...order, reports: [...order.reports, { ...report, quantity: new D(input.quantity), scrap: new D(input.scrap), status: 'VALID' } as never] }, 'quantity');
        await this.log(tx, actor, order, { REPORT: 'REPORT', SEND: 'SUB_SEND', RECEIVE: 'SUB_RECEIVE' }[input.kind], {
          operationName: [null, `${operation.position}. ${operation.name}`],
          date: [null, input.date],
          goodQuantity: [null, `${input.quantity} ${order.unitCode}`],
          ...(input.scrap !== '0' && { scrapQuantity: [null, input.scrap] }),
          ...(input.worker && { worker: [null, input.worker] }),
          ...(input.hours && { hours: [null, input.hours] }),
          ...(input.remark && { remark: [null, input.remark] }),
        });
      });
    } catch (e) {
      if (!isUniqueViolation(e) || !(await done())) throw e;
    }
    return this.orders.get(actor, id);
  }

  async voidReport(actor: Actor, id: string, reportId: string, body: unknown) {
    const { reason } = parse(voidInput, body);
    await this.db.$transaction(async (tx) => {
      const order = await this.open(tx, id);
      const report = order.reports.find((r) => r.id === reportId);
      if (!report) throw notFound();
      if (report.status === 'VOID') return; // 重复点击
      await checkOpenDate(tx, dayOf(report.date)!, 'reason');
      await tx.productionReport.update({ where: { id: reportId }, data: { status: 'VOID', voidReason: reason, voidedByName: actor.name, voidedAt: new Date() } });
      // 先改再查:正在确认的工资单会先锁住这笔报工
      const paid = await tx.wageLine.findFirst({ where: { reportId, active: true } });
      if (paid) throw new AppError(422, 'reportInWage');
      await this.check(tx, { ...order, reports: order.reports.map((r) => (r.id === reportId ? { ...r, status: 'VOID' } : r)) }, null);
      const operation = order.operations.find((o) => o.id === report.operationId)!;
      await this.log(tx, actor, order, 'VOID_REPORT', {
        operationName: [`${operation.position}. ${operation.name}`, null],
        goodQuantity: [`${report.quantity.toFixed()} ${order.unitCode}`, null],
        reason: [null, reason],
      });
    });
    return this.orders.get(actor, id);
  }

  // ───────────── 领料和退料 ─────────────

  async issue(actor: Actor, id: string, body: unknown) {
    const input = parse(issueSchema, body);
    await postOnce(this.db, actor, input.id, async (tx) => {
      const order = await this.open(tx, id);
      const moves: NewMove[] = [];
      const adding = new Map<string, D>();
      for (const [i, l] of input.lines.entries()) {
        const path = `lines.${i}`;
        const material = this.materialOf(order, l.materialId, path);
        moves.push(...splitSerials({ path, productId: material.productId, locationId: l.locationId, batchNo: l.batchNo, refId: material.id }, l.serials, l.quantity, -1));
        adding.set(material.id, (adding.get(material.id) ?? new D(0)).plus(l.serials.length || l.quantity!));
      }
      const issued = await issuedByMaterial(tx, [...adding.keys()]);
      const over = order.materials.find((m) => adding.get(m.id)?.plus(issued.get(m.id)?.quantity ?? 0).greaterThan(m.required));
      if (over && !input.remark) throw fieldError('remark', 'issueOver');
      const { code } = await postStock(tx, actor, { id: input.id, kind: 'ISSUE', date: input.date, sourceId: order.id, sourceCode: order.code, remark: input.remark }, moves);
      await this.logStock(tx, actor, order, 'ISSUE', input.id, code, input.remark);
    });
    return this.orders.get(actor, id);
  }

  async giveBack(actor: Actor, id: string, body: unknown) {
    const input = parse(issueSchema, body);
    await postOnce(this.db, actor, input.id, async (tx) => {
      const order = await this.open(tx, id);
      const ids = order.materials.map((m) => m.id);
      // 退回来的必须是这张生产单领走的那一批、那一件,追溯才对得上
      const out = new Map((await issuedLots(tx, ids)).map((r) => [`${r.materialId}|${r.batchNo}|${r.serialNo}`, r.quantity]));
      const totals = await issuedByMaterial(tx, ids);
      const moves: NewMove[] = [];
      for (const [i, l] of input.lines.entries()) {
        const path = `lines.${i}`;
        const material = this.materialOf(order, l.materialId, path);
        const total = totals.get(material.id);
        const unitCost = total && !total.quantity.isZero() ? total.amount.div(total.quantity) : new D(0);
        for (const m of splitSerials({ path, productId: material.productId, locationId: l.locationId, batchNo: l.batchNo, refId: material.id, unitCost }, l.serials, l.quantity, 1)) {
          const key = `${material.id}|${l.batchNo}|${m.serialNo ?? ''}`;
          const left = (out.get(key) ?? new D(0)).minus(m.quantity);
          if (left.lessThan(0)) throw fieldError(`${path}.${m.serialNo ? 'serials' : 'quantity'}`, 'overIssued');
          out.set(key, left);
          moves.push(m);
        }
      }
      const { code } = await postStock(tx, actor, { id: input.id, kind: 'MATERIAL_RETURN', date: input.date, sourceId: order.id, sourceCode: order.code, remark: input.remark }, moves);
      await this.logStock(tx, actor, order, 'MATERIAL_RETURN', input.id, code, input.remark);
    });
    return this.orders.get(actor, id);
  }

  /** 这张生产单领走、还没退的货,按批次。退料时从这里选 */
  async issued(id: string) {
    const materials = await this.db.productionMaterial.findMany({ where: { orderId: parse(idField(), id) }, select: { id: true } });
    const lots = new Map<string, { materialId: string; batchNo: string; quantity: D; serials: string[] }>();
    for (const r of await issuedLots(this.db, materials.map((m) => m.id))) {
      const key = `${r.materialId}|${r.batchNo}`;
      const lot = lots.get(key) ?? { materialId: r.materialId, batchNo: r.batchNo, quantity: new D(0), serials: [] };
      lot.quantity = lot.quantity.plus(r.quantity);
      if (r.serialNo) lot.serials.push(r.serialNo);
      lots.set(key, lot);
    }
    return [...lots.values()].map((l) => ({ ...l, quantity: l.quantity.toFixed(), serials: l.serials.sort() }));
  }

  // ───────────── 完工入库 ─────────────

  async finish(actor: Actor, id: string, body: unknown) {
    const input = parse(finishSchema, body);
    await postOnce(this.db, actor, input.id, async (tx) => {
      const order = await this.open(tx, id);
      const quantity = sum(input.lines.map((l) => new D(l.serials.length || l.quantity!)));
      const before = (await finishedByOrder(tx, [id])).get(id) ?? new D(0);
      const field = input.lines[0]!.serials.length ? 'lines.0.serials' : 'lines.0.quantity';
      await this.check(tx, order, field, before.plus(quantity));
      const { issued, material, absorbed } = await costOf(tx, order);
      if (order.materials.length && [...issued.values()].every((i) => i.quantity.isZero())) throw new AppError(422, 'finishNoIssue');

      // 成本:每件按领料的平均价和生产单的用量算,加上每件的加工费;做完最后一批时,剩下的料钱全部算进去
      const unitFee = sum(order.operations.map((o) => new D(o.unitFee ?? 0).times(o.rate ?? 0)));
      const waiting = D.max(material.minus(absorbed.minus(unitFee.times(before))), 0);
      const standard = sum(
        order.materials.map((m) => {
          const i = issued.get(m.id);
          return i && !i.quantity.isZero() ? i.amount.div(i.quantity).times(m.required).div(order.quantity) : new D(0);
        }),
      );
      const last = before.plus(quantity).greaterThanOrEqualTo(order.quantity);
      const total = money4((last ? waiting : D.min(waiting, standard.times(quantity))).plus(unitFee.times(quantity)));

      const moves = input.lines.flatMap((l, i) =>
        splitSerials({ path: `lines.${i}`, productId: order.productId, locationId: l.locationId, batchNo: l.batchNo, refId: order.id }, l.serials, l.quantity, 1),
      );
      let left = total;
      moves.forEach((m, i) => {
        m.amount = i === moves.length - 1 ? left : money4(total.times(m.quantity).div(quantity));
        left = left.minus(m.amount);
      });
      const { code } = await postStock(tx, actor, { id: input.id, kind: 'FINISH', date: input.date, sourceId: order.id, sourceCode: order.code, remark: input.remark }, moves, {
        batchStatus: input.inspect ? 'PENDING' : 'PASSED',
      });
      if (order.salesLineId) await autoReserve(tx, [{ salesLineId: order.salesLineId, quantity }]);
      await this.logStock(tx, actor, order, 'FINISH', input.id, code, input.remark);
    });
    return this.orders.get(actor, id);
  }

  /** 冲回这张生产单的一次领料、退料或入库 */
  async reverse(actor: Actor, id: string, documentId: string, body: unknown) {
    const input = parse(reverseSchema, body);
    if (!idField().safeParse(documentId).success) throw notFound();
    await postOnce(this.db, actor, input.id, async (tx) => {
      const order = await this.open(tx, id);
      const doc = await tx.stockDocument.findFirst({ where: { id: documentId, sourceId: id, kind: { in: ['ISSUE', 'MATERIAL_RETURN', 'FINISH'] } }, include: { moves: true } });
      if (!doc) throw notFound();
      await lockStock(tx, doc.moves.map((m) => m.productId));
      if (doc.kind === 'FINISH' && order.salesLineId) {
        const release = await releaseForOut(tx, [{ salesLineId: order.salesLineId, quantity: sum(doc.moves.map((m) => new D(m.quantity))) }]);
        for (const [salesLineId, quantity] of release) await tx.stockReservation.update({ where: { salesLineId }, data: { quantity: { decrement: quantity } } });
      }
      const { code } = await reverseStock(tx, actor, documentId, input);
      await auditStock(tx, actor, documentId, doc.code, 'REVERSE', input.reason);
      const net = await issuedByMaterial(tx, order.materials.map((m) => m.id));
      if ([...net.values()].some((n) => n.quantity.lessThan(0))) throw new AppError(422, 'overIssued');
      await this.logStock(tx, actor, order, 'REVERSE', input.id, code, input.reason);
    });
    return this.orders.get(actor, id);
  }

  // ───────────── 内部 ─────────────

  private async open(tx: Tx, id: string) {
    const order = await this.orders.lock(tx, id);
    if (order.status !== 'EFFECTIVE') throw new AppError(422, 'productionNotOpen');
    return order;
  }

  private materialOf(order: FullOrder, id: string, path: string) {
    const material = order.materials.find((m) => m.id === id);
    if (!material) throw fieldError(`${path}.materialId`, 'reference');
    if (material.product.unitCode !== material.unitCode) throw new AppError(422, 'unitChanged');
    return material;
  }

  /** 报工、作废报工和完工之后,各道工序的数量还要对得上 */
  private async check(tx: Tx, order: FullOrder, field: string | null, finishing?: D) {
    const fail = (code: string) => (field ? fieldError(field, code) : new AppError(422, code));
    const counts = countOperations(order.quantity, order.operations, order.reports);
    for (const o of order.operations) {
      const c = counts.get(o.id)!;
      if (c.open.lessThan(0)) throw fail(o.position === 1 ? 'reportOverOrder' : 'reportOverPrevious');
      if (o.type === 'OUTSOURCED' && c.good.plus(c.scrap).greaterThan(c.sent)) throw fail('receiveOverSent');
    }
    const finished = finishing ?? (await finishedByOrder(tx, [order.id])).get(order.id) ?? new D(0);
    const last = order.operations.at(-1);
    if (last && finished.greaterThan(counts.get(last.id)!.good)) throw fail('finishOverGood');
    if (finished.greaterThan(order.quantity)) throw fail('finishOverOrder');
  }

  private log(tx: Tx, actor: Actor, order: FullOrder, action: string, changes: Parameters<typeof writeAudit>[2]['changes']) {
    return writeAudit(tx, actor, { entity: 'production-orders', entityId: order.id, label: orderLabel(order), action, changes });
  }

  private async logStock(tx: Tx, actor: Actor, order: FullOrder, action: string, stockId: string, code: string, note: string) {
    await auditStock(tx, actor, stockId, code, 'CREATE', note);
    await this.log(tx, actor, order, action, { stockDocument: [null, code], items: [null, await describeMoves(tx, stockId)], ...(note && { note: [null, note] }) });
  }
}

/** 领走还没退的,按用料、批次和序列号 */
async function issuedLots(client: Db | Tx, materialIds: string[]) {
  const rows = await client.$queryRaw<{ materialId: string; batchNo: string; serialNo: string; quantity: D }[]>`
    SELECT m."refId" AS "materialId", m."batchNo", m."serialNo", -sum(m.quantity) AS quantity
    FROM "StockMove" m JOIN "StockDocument" d ON d.id = m."documentId" AND d.kind IN ('ISSUE', 'MATERIAL_RETURN')
    WHERE m."refId" = ANY(${materialIds}::uuid[])
    GROUP BY 1, 2, 3 HAVING sum(m.quantity) < 0`;
  return rows.map((r) => ({ ...r, quantity: new D(r.quantity) }));
}

@Controller('production/orders/:id')
export class FloorController {
  constructor(private readonly floor: FloorService) {}

  @Need('production.report')
  @Post('reports')
  report(@CurrentActor() actor: Actor, @Param('id') id: string, @Body() body: unknown) {
    return this.floor.report(actor, id, body);
  }

  @Need('production.report')
  @Post('reports/:reportId/void')
  @HttpCode(200)
  voidReport(@CurrentActor() actor: Actor, @Param('id') id: string, @Param('reportId') reportId: string, @Body() body: unknown) {
    return this.floor.voidReport(actor, id, reportId, body);
  }

  @Need('production.stock')
  @Post('issue')
  issue(@CurrentActor() actor: Actor, @Param('id') id: string, @Body() body: unknown) {
    return this.floor.issue(actor, id, body);
  }

  @Need('production.stock')
  @Get('issued')
  issued(@Param('id') id: string) {
    return this.floor.issued(id);
  }

  @Need('production.stock')
  @Post('return')
  giveBack(@CurrentActor() actor: Actor, @Param('id') id: string, @Body() body: unknown) {
    return this.floor.giveBack(actor, id, body);
  }

  @Need('production.stock')
  @Post('finish')
  finish(@CurrentActor() actor: Actor, @Param('id') id: string, @Body() body: unknown) {
    return this.floor.finish(actor, id, body);
  }

  @Need('production.stock')
  @Post('reverse/:documentId')
  reverse(@CurrentActor() actor: Actor, @Param('id') id: string, @Param('documentId') documentId: string, @Body() body: unknown) {
    return this.floor.reverse(actor, id, documentId, body);
  }
}
