import { Body, Controller, Get, HttpCode, Injectable, Param, Patch, Post, Query } from '@nestjs/common';
import {
  can,
  hasScale,
  id as idField,
  multiply,
  optionalText,
  RETURN_ACTIONS,
  RETURN_STATUSES,
  returnSchema,
  reverseSchema,
  shipSchema,
  type ReturnInput,
} from '@erp/shared';
import { z } from 'zod';
import { diff, toAuditEntry, writeAudit, type Actor, type Changes } from '../audit.js';
import { CurrentActor, Need } from '../auth/auth.guard.js';
import { ownerScope } from '../auth/scope.js';
import { Db, type Tx } from '../db.js';
import { D, dayOf, sum, toDate } from '../decimal.js';
import { AppError, conflict, fieldError, forbidden, isUniqueViolation, notFound, parse } from '../errors.js';
import type { Prisma } from '../generated/prisma/client.js';
import { nextCode } from '../numbering.js';
import { orderDemand } from '../sales/follow.js';
import { checkOpenDate, movedByRef, postOnce, postStock, reverseStock, type NewMove } from '../stock/ledger.js';
import { auditStock, describeMoves, productOption, splitSerials } from '../stock/stock.js';
import { lockCustomer, readyByLine } from './shipping.js';

// 客户退货和扣款。规则见 docs/returns.md

const versionInput = z.object({ version: z.number().int().min(1) });
const newIdInput = z.object({ id: idField() });
const statusInput = versionInput.extend({ action: z.enum(RETURN_ACTIONS), note: optionalText(500) });
const page = {
  page: z.coerce.number().int().min(1).max(1_000_000).default(1),
  pageSize: z.coerce.number().int().min(1).max(100).default(20),
  q: z.string().trim().max(100).default(''),
};
const listQuery = z.object({ ...page, status: z.enum([...RETURN_STATUSES, 'all']).optional(), shipmentId: idField().optional(), orderId: idField().optional(), customerId: idField().optional() });
const receiveQuery = z.object({ ...page, status: z.enum(['DONE', 'all']).optional() });
const shipmentQuery = z.object({ q: z.string().trim().max(100).default(''), id: idField().optional() });

const full = { lines: { orderBy: { position: 'asc' } } } as const satisfies Prisma.CustomerReturnInclude;
type FullReturn = Prisma.CustomerReturnGetPayload<{ include: typeof full }>;
type Content = ReturnType<typeof contentOf>;

const contentOf = (d: FullReturn) => ({
  date: dayOf(d.date)!,
  shipmentId: d.shipmentId,
  goodsBack: d.goodsBack,
  replace: d.replace,
  shipmentCode: d.shipmentCode,
  customerId: d.customerId,
  customerCode: d.customerCode,
  customerName: d.customerName,
  customerCountry: d.customerCountry,
  currencyCode: d.currencyCode,
  currencyDecimals: d.currencyDecimals,
  baseCurrencyCode: d.baseCurrencyCode,
  seller: d.seller as Record<string, string>,
  reason: d.reason,
  remark: d.remark,
  total: d.total.toFixed(),
  baseTotal: d.baseTotal.toFixed(),
  lines: d.lines.map(({ returnId: _, position: __, ...l }) => ({
    ...l,
    rate: l.rate.toFixed(),
    quantity: l.quantity.toFixed(),
    unitPrice: l.unitPrice.toFixed(),
    credit: l.credit.toFixed(),
    baseCredit: l.baseCredit.toFixed(),
  })),
});
/** 操作记录里写名称和金额,不写内部 id */
const describe = (c: Content) => ({
  shipment: `${c.shipmentCode} ${c.customerName}`,
  date: c.date,
  goodsBack: c.goodsBack,
  replace: c.replace,
  reason: c.reason,
  items: c.lines.map((l) => `${l.orderCode} ${l.productCode} ${l.nameZh} × ${l.quantity} ${l.unitCode}: ${l.credit} ${c.currencyCode}`),
  total: `${c.total} ${c.currencyCode}`,
  remark: c.remark,
});
const serialize = (d: FullReturn) => ({
  id: d.id,
  code: d.code,
  status: d.status,
  version: d.version,
  statusNote: d.statusNote,
  doneOn: dayOf(d.doneOn),
  approvedByName: d.approvedByName,
  createdByName: d.createdByName,
  createdAt: d.createdAt,
  ...contentOf(d),
});
const label = (d: { code: string; customerName: string }) => `${d.code} ${d.customerName}`;

@Injectable()
export class ReturnsService {
  constructor(private readonly db: Db) {}

  async list(actor: Actor, query: unknown) {
    const { page, pageSize, q, status, shipmentId, orderId, customerId } = parse(listQuery, query);
    const contains = { contains: q, mode: 'insensitive' as const };
    const where: Prisma.CustomerReturnWhereInput = {
      customer: ownerScope(actor, 'customer'),
      customerId,
      shipmentId,
      ...(orderId && { lines: { some: { orderId } } }),
      status: status === 'all' ? undefined : (status ?? { not: 'VOID' }),
      ...(q && {
        OR: [
          { code: contains },
          { customerName: contains },
          { customerCode: contains },
          { shipmentCode: contains },
          { reason: contains },
          { lines: { some: { OR: [{ orderCode: contains }, { productCode: contains }, { nameZh: contains }, { nameEn: contains }] } } },
        ],
      }),
    };
    const [rows, total] = await Promise.all([
      this.db.customerReturn.findMany({ where, orderBy: [{ date: 'desc' }, { code: 'desc' }], skip: (page - 1) * pageSize, take: pageSize }),
      this.db.customerReturn.count({ where }),
    ]);
    return {
      items: rows.map((r) => ({
        id: r.id,
        code: r.code,
        status: r.status,
        date: dayOf(r.date),
        doneOn: dayOf(r.doneOn),
        customerName: r.customerName,
        shipmentCode: r.shipmentCode,
        goodsBack: r.goodsBack,
        replace: r.replace,
        reason: r.reason,
        currencyCode: r.currencyCode,
        total: r.total.toFixed(),
      })),
      total,
    };
  }

  async get(actor: Actor, id: string) {
    return serialize(await this.find(this.db, actor, id));
  }

  async history(actor: Actor, id: string) {
    await this.find(this.db, actor, id);
    const rows = await this.db.auditLog.findMany({ where: { entity: 'customer-returns', entityId: id }, orderBy: { id: 'desc' }, take: 200 });
    return rows.map(toAuditEntry);
  }

  /** 选哪一张已出货的发货单 */
  async shipments(actor: Actor, query: unknown) {
    const { q, id } = parse(shipmentQuery, query);
    const contains = { contains: q, mode: 'insensitive' as const };
    const rows = await this.db.shipment.findMany({
      where: {
        customer: ownerScope(actor, 'customer'),
        ...(id
          ? { id }
          : { status: 'SHIPPED', OR: [{ code: contains }, { customerName: contains }, { customerCode: contains }, { lines: { some: { orderCode: contains } } }] }),
      },
      select: { id: true, code: true, customerName: true, shippedOn: true },
      orderBy: [{ shippedOn: 'desc' }, { code: 'desc' }],
      take: 30,
    });
    return rows.map((r) => ({ ...r, shippedOn: dayOf(r.shippedOn), active: true }));
  }

  /** 一张发货单里每行出了多少、已经登记退了多少、扣了多少 */
  async lines(actor: Actor, shipmentId: string, except?: string) {
    if (!idField().safeParse(shipmentId).success) throw notFound();
    const s = await this.db.shipment.findFirst({
      where: { id: shipmentId, status: 'SHIPPED', customer: ownerScope(actor, 'customer') },
      include: { lines: { orderBy: { position: 'asc' } } },
    });
    if (!s) throw notFound();
    const used = await this.used(this.db, s.lines.map((l) => l.id), except);
    return {
      id: s.id,
      code: s.code,
      customerName: s.customerName,
      shippedOn: dayOf(s.shippedOn),
      currencyCode: s.currencyCode,
      currencyDecimals: s.currencyDecimals,
      lines: s.lines.map((l) => {
        const u = used(l.id);
        return {
          id: l.id,
          orderCode: l.orderCode,
          productCode: l.productCode,
          nameZh: l.nameZh,
          nameEn: l.nameEn,
          spec: l.spec,
          unitCode: l.unitCode,
          unitPrice: l.unitPrice.toFixed(),
          quantity: l.quantity.toFixed(),
          amount: l.amount.toFixed(),
          returned: u.back.toFixed(),
          credited: u.credit.toFixed(),
        };
      }),
    };
  }

  // ───────────── 登记和修改 ─────────────

  async create(actor: Actor, body: unknown) {
    const { id } = parse(newIdInput, body);
    const input = parse(returnSchema, body);
    const existing = async () => {
      const row = await this.db.customerReturn.findUnique({ where: { id }, include: full });
      if (row && row.createdById !== actor.id) throw conflict();
      return row && serialize(row);
    };
    const created = await existing();
    if (created) return created;
    try {
      return await this.db.$transaction(async (tx) => {
        const { lines, ...content } = await this.resolve(tx, actor, id, input);
        await tx.customerReturn.create({
          data: { ...content, date: toDate(content.date), id, code: await nextCode(tx, 'RT', content.date), createdById: actor.id, createdByName: actor.name },
        });
        await this.writeLines(tx, id, lines);
        const row = await this.find(tx, actor, id);
        await this.audit(tx, actor, row, 'CREATE', diff(null, describe(contentOf(row))));
        return serialize(row);
      });
    } catch (e) {
      const row = isUniqueViolation(e) ? await existing() : null;
      if (row) return row;
      throw e;
    }
  }

  async update(actor: Actor, id: string, body: unknown) {
    const { version } = parse(versionInput, body);
    return this.db.$transaction(async (tx) => {
      const doc = await this.lock(tx, actor, id);
      if (version !== doc.version) throw conflict();
      if (doc.status !== 'PENDING') throw new AppError(422, 'salesStatus');
      const before = contentOf(doc);
      const input = parse(returnSchema, { ...before, ...(body as object) });
      if (input.shipmentId !== doc.shipmentId) throw fieldError('shipmentId', 'immutable');
      const { lines, ...content } = await this.resolve(tx, actor, id, input);
      if (Object.keys(diff({ ...before }, { ...content, lines })).length === 0) return serialize(doc);
      await this.bump(tx, doc, { ...content, date: toDate(content.date) });
      // 还没同意的明细没有别处引用,整份重写
      await tx.customerReturnLine.deleteMany({ where: { returnId: id } });
      await this.writeLines(tx, id, lines);
      const row = await this.find(tx, actor, id);
      await this.audit(tx, actor, row, 'UPDATE', diff(describe(before), describe(contentOf(row))));
      return serialize(row);
    });
  }

  async setStatus(actor: Actor, id: string, body: unknown) {
    const { version, action, note } = parse(statusInput, body);
    const approver = can(actor.permissions, 'return.approve');
    if (action === 'APPROVE' ? !approver : !approver && !can(actor.permissions, 'shipment.edit')) throw forbidden();
    return this.db.$transaction(async (tx) => {
      const doc = await this.lock(tx, actor, id);
      if (version !== doc.version) throw conflict();
      const from = { APPROVE: ['PENDING'], WITHDRAW: ['APPROVED'], VOID: ['PENDING', 'APPROVED', ...(doc.goodsBack ? [] : ['DONE'])] }[action];
      if (!from.includes(doc.status)) throw new AppError(422, 'salesStatus');
      if (action === 'VOID') {
        if (!note) throw fieldError('note', 'required');
        if (doc.status === 'DONE') {
          // 已经算数的扣款,只有能同意的人才能作废
          if (!approver) throw forbidden();
          await checkOpenDate(tx, dayOf(doc.doneOn)!, 'note');
          await this.checkUndo(tx, doc);
        }
        await this.bump(tx, doc, { status: 'VOID', statusNote: note });
      } else if (action === 'WITHDRAW') await this.bump(tx, doc, { status: 'PENDING', statusNote: note, approvedByName: '' });
      else {
        const { lines: _, ...input } = contentOf(doc);
        // 再查一次数量和金额:登记以后可能又有别的退货
        await this.resolve(tx, actor, id, { ...input, lines: contentOf(doc).lines });
        if (doc.replace) await this.checkOrders(tx, doc);
        if (doc.goodsBack) await this.bump(tx, doc, { status: 'APPROVED', approvedByName: actor.name, statusNote: '' });
        else {
          await checkOpenDate(tx, input.date);
          await this.bump(tx, doc, { status: 'DONE', doneOn: toDate(input.date), approvedByName: actor.name, statusNote: '' });
        }
      }
      const row = await this.find(tx, actor, id);
      await this.audit(tx, actor, row, action, note ? { note: [null, note] } : {});
      return serialize(row);
    });
  }

  // ───────────── 仓库收退货,不带售价和金额 ─────────────

  async toReceive(query: unknown) {
    const { page, pageSize, q, status } = parse(receiveQuery, query);
    const contains = { contains: q, mode: 'insensitive' as const };
    const where: Prisma.CustomerReturnWhereInput = {
      goodsBack: true,
      status: status === 'all' ? { in: ['APPROVED', 'DONE'] } : (status ?? 'APPROVED'),
      ...(q && {
        OR: [
          { code: contains },
          { customerName: contains },
          { shipmentCode: contains },
          { lines: { some: { OR: [{ productCode: contains }, { nameZh: contains }, { nameEn: contains }] } } },
        ],
      }),
    };
    const [rows, total] = await Promise.all([
      this.db.customerReturn.findMany({
        where,
        select: {
          id: true, code: true, status: true, date: true, doneOn: true, customerName: true, shipmentCode: true, reason: true,
          lines: { select: { productCode: true, nameZh: true }, orderBy: { position: 'asc' } },
        },
        orderBy: [{ date: status ? 'desc' : 'asc' }, { code: status ? 'desc' : 'asc' }],
        skip: (page - 1) * pageSize,
        take: pageSize,
      }),
      this.db.customerReturn.count({ where }),
    ]);
    return {
      items: rows.map(({ lines, ...r }) => ({
        ...r,
        date: dayOf(r.date),
        doneOn: dayOf(r.doneOn),
        products: lines.slice(0, 2).map((l) => `${l.productCode} ${l.nameZh}`),
        lineCount: lines.length,
      })),
      total,
    };
  }

  async getToReceive(id: string) {
    if (!idField().safeParse(id).success) throw notFound();
    const r = await this.db.customerReturn.findUnique({
      where: { id },
      include: { lines: { orderBy: { position: 'asc' }, include: { product: { select: productOption } } } },
    });
    if (!r || !r.goodsBack || !['APPROVED', 'DONE'].includes(r.status)) throw notFound();
    const shipped = await this.shippedMoves(this.db, r.lines.map((l) => l.shipmentLineId));
    return {
      id: r.id,
      code: r.code,
      status: r.status,
      date: dayOf(r.date),
      doneOn: dayOf(r.doneOn),
      customerName: r.customerName,
      shipmentCode: r.shipmentCode,
      reason: r.reason,
      replace: r.replace,
      lines: r.lines.map((l) => ({
        id: l.id,
        productId: l.productId,
        productCode: l.productCode,
        nameZh: l.nameZh,
        nameEn: l.nameEn,
        spec: l.spec,
        unitCode: l.unitCode,
        product: l.product,
        quantity: l.quantity.toFixed(),
        orderCode: l.orderCode,
        /** 当时出的是哪几批 */
        batches: [...new Set(shipped.filter((m) => m.refId === l.shipmentLineId && m.batchNo).map((m) => m.batchNo))],
      })),
    };
  }

  /** 收到退货。按当时出库的成本进来;管批次的用新批次,先待检 */
  async receive(actor: Actor, id: string, body: unknown) {
    const input = parse(shipSchema, body);
    await postOnce(this.db, actor, input.id, async (tx) => {
      const doc = await this.lockGoods(tx, id, 'APPROVED');
      if (doc.replace) await this.checkOrders(tx, doc);
      const products = await tx.product.findMany({ where: { id: { in: doc.lines.map((l) => l.productId) } }, select: { id: true, unitCode: true } });
      if (doc.lines.some((l) => products.find((p) => p.id === l.productId)?.unitCode !== l.unitCode)) throw new AppError(422, 'unitChanged');
      const refs = doc.lines.map((l) => l.shipmentLineId);
      const out = await movedByRef(tx, refs, ['SHIPMENT']);
      const shipped = await this.shippedMoves(tx, refs);
      const moves: NewMove[] = [];
      const arrived = new Map<string, D[]>();
      for (const [i, l] of input.lines.entries()) {
        const path = `lines.${i}`;
        const line = doc.lines.find((x) => x.id === l.lineId);
        if (!line) throw fieldError(`${path}.lineId`, 'reference');
        if (l.serials.some((s) => !shipped.some((m) => m.refId === line.shipmentLineId && m.serialNo === s))) throw fieldError(`${path}.serials`, 'serialNotShipped');
        arrived.set(line.id, [...(arrived.get(line.id) ?? []), l.serials.length ? new D(l.serials.length) : new D(l.quantity!)]);
        const cost = out.get(line.shipmentLineId)!;
        const unitCost = cost.amount.div(cost.quantity).toDecimalPlaces(10);
        moves.push(...splitSerials({ path, productId: line.productId, locationId: l.locationId, batchNo: l.batchNo, unitCost, refId: line.shipmentLineId }, l.serials, l.quantity, 1));
      }
      for (const line of doc.lines) {
        if (sum(arrived.get(line.id) ?? []).equals(line.quantity)) continue;
        const at = input.lines.findLastIndex((l) => l.lineId === line.id);
        if (at < 0) throw new AppError(422, 'returnMismatch');
        throw fieldError(`lines.${at}.${input.lines[at]!.serials.length ? 'serials' : 'quantity'}`, 'returnMismatch');
      }
      const { code } = await postStock(
        tx,
        actor,
        { id: input.id, kind: 'CUSTOMER_RETURN', date: input.date, partnerName: doc.customerName, sourceId: id, sourceCode: doc.code, remark: input.remark },
        moves,
        { batchStatus: 'PENDING' },
      );
      await this.bump(tx, doc, { status: 'DONE', doneOn: toDate(input.date) });
      await this.auditGoods(tx, actor, doc, 'RECEIVE', input.id, code, input.remark);
    });
    return this.getToReceive(id);
  }

  async reverse(actor: Actor, id: string, body: unknown) {
    const input = parse(reverseSchema, body);
    await postOnce(this.db, actor, input.id, async (tx) => {
      const doc = await this.lockGoods(tx, id, 'DONE');
      await this.checkUndo(tx, doc);
      const stock = await tx.stockDocument.findFirstOrThrow({ where: { sourceId: id, kind: 'CUSTOMER_RETURN', reversalOfId: null, reversedBy: null } });
      const { code } = await reverseStock(tx, actor, stock.id, input);
      await auditStock(tx, actor, stock.id, stock.code, 'REVERSE', input.reason);
      await this.bump(tx, doc, { status: 'APPROVED', doneOn: null, statusNote: input.reason });
      await this.auditGoods(tx, actor, doc, 'REVERSE', input.id, code, input.reason);
    });
    return this.getToReceive(id);
  }

  // ───────────── 内部 ─────────────

  private async find(client: Db | Tx, actor: Actor, id: string): Promise<FullReturn> {
    if (!idField().safeParse(id).success) throw notFound();
    const row = await client.customerReturn.findFirst({ where: { id, customer: ownerScope(actor, 'customer') }, include: full });
    if (!row) throw notFound();
    return row;
  }
  private async lock(tx: Tx, actor: Actor, id: string) {
    const { customerId } = await this.find(tx, actor, id);
    await lockCustomer(tx, customerId);
    return this.find(tx, actor, id);
  }
  /** 仓库的操作不按客户分范围 */
  private async lockGoods(tx: Tx, id: string, status: string): Promise<FullReturn> {
    if (!idField().safeParse(id).success) throw notFound();
    const found = await tx.customerReturn.findFirst({ where: { id, goodsBack: true }, select: { customerId: true } });
    if (!found) throw notFound();
    await lockCustomer(tx, found.customerId);
    const row = await tx.customerReturn.findUniqueOrThrow({ where: { id }, include: full });
    if (row.status !== status) throw new AppError(422, 'returnNotReady');
    return row;
  }

  /** 同一行货在别的退货单里已经退了多少、要补发多少、扣了多少 */
  private async used(client: Db | Tx, shipmentLineIds: string[], except?: string) {
    const rows = await client.customerReturnLine.findMany({
      where: { shipmentLineId: { in: shipmentLineIds }, return: { status: { not: 'VOID' }, ...(except && { id: { not: except } }) } },
      select: { shipmentLineId: true, quantity: true, credit: true, return: { select: { goodsBack: true, replace: true } } },
    });
    return (id: string) => {
      const own = rows.filter((r) => r.shipmentLineId === id);
      return {
        back: sum(own.filter((r) => r.return.goodsBack).map((r) => new D(r.quantity))),
        replace: sum(own.filter((r) => r.return.replace).map((r) => new D(r.quantity))),
        credit: sum(own.map((r) => new D(r.credit))),
      };
    };
  }

  private async resolve(tx: Tx, actor: Actor, id: string, input: ReturnInput) {
    const found = await tx.shipment.findFirst({ where: { id: input.shipmentId, customer: ownerScope(actor, 'customer') }, select: { customerId: true } });
    if (!found) throw fieldError('shipmentId', 'reference');
    await lockCustomer(tx, found.customerId);
    const s = await tx.shipment.findUniqueOrThrow({ where: { id: input.shipmentId }, include: { lines: { include: { salesLine: { include: { unit: { select: { decimals: true } } } } } } } });
    if (s.status !== 'SHIPPED') throw fieldError('shipmentId', 'notShipped');
    if (input.date < dayOf(s.shippedOn)!) throw fieldError('date', 'beforeShipped');
    if (input.date > new Date(Date.now() + 86_400_000).toISOString().slice(0, 10)) throw fieldError('date', 'futureDate');
    const base = await tx.currency.findUniqueOrThrow({ where: { code: s.baseCurrencyCode }, select: { decimals: true } });
    const used = await this.used(tx, s.lines.map((l) => l.id), id);
    const lines = input.lines.map((l, i) => {
      const line = s.lines.find((x) => x.id === l.shipmentLineId);
      if (!line) throw fieldError(`lines.${i}.shipmentLineId`, 'reference');
      if (!hasScale(l.quantity, line.salesLine.unit.decimals)) throw fieldError(`lines.${i}.quantity`, 'scale');
      const u = used(line.id);
      const most = D.min(line.quantity, ...(input.goodsBack ? [new D(line.quantity).minus(u.back)] : []), ...(input.replace ? [new D(line.quantity).minus(u.replace)] : []));
      if (new D(l.quantity).greaterThan(most)) throw fieldError(`lines.${i}.quantity`, 'overReturnedGoods');
      const whole = new D(l.quantity).equals(line.quantity) ? line.amount.toFixed() : multiply(l.quantity, line.unitPrice.toFixed(), s.currencyDecimals);
      const credit = input.replace ? whole : l.credit;
      if (!hasScale(credit, s.currencyDecimals)) throw fieldError(`lines.${i}.credit`, 'scale');
      if (u.credit.plus(credit).greaterThan(line.amount)) throw fieldError(`lines.${i}.${input.replace ? 'quantity' : 'credit'}`, 'overCredited');
      return {
        id: l.id,
        shipmentLineId: line.id,
        salesLineId: line.salesLineId,
        orderId: line.orderId,
        orderCode: line.orderCode,
        customerRef: line.customerRef,
        rate: line.rate.toFixed(),
        productId: line.productId,
        productCode: line.productCode,
        nameZh: line.nameZh,
        nameEn: line.nameEn,
        spec: line.spec,
        specEn: line.specEn,
        unitCode: line.unitCode,
        quantity: l.quantity,
        unitPrice: line.unitPrice.toFixed(),
        credit,
        baseCredit: new D(credit).times(line.rate).toDecimalPlaces(base.decimals).toFixed(),
      };
    });
    const total = sum(lines.map((l) => l.credit));
    // 货不退、不补发、也不扣钱,就没有要登记的
    if (!input.goodsBack && !input.replace && total.isZero()) throw new AppError(422, 'returnNothing');
    return {
      date: input.date,
      shipmentId: s.id,
      goodsBack: input.goodsBack,
      replace: input.replace,
      shipmentCode: s.code,
      customerId: s.customerId,
      customerCode: s.customerCode,
      customerName: s.customerName,
      customerCountry: s.customerCountry,
      currencyCode: s.currencyCode,
      currencyDecimals: s.currencyDecimals,
      baseCurrencyCode: s.baseCurrencyCode,
      seller: s.seller as Record<string, string>,
      reason: input.reason,
      remark: input.remark,
      total: total.toFixed(),
      baseTotal: sum(lines.map((l) => l.baseCredit)).toFixed(),
      lines,
    };
  }

  /** 要补发的,订单必须还没完成,才能再出一次 */
  private async checkOrders(tx: Tx, doc: FullReturn) {
    const orders = await tx.salesDocument.findMany({ where: { id: { in: doc.lines.map((l) => l.orderId) } }, select: { status: true } });
    if (orders.some((o) => o.status !== 'EFFECTIVE')) throw new AppError(422, 'replaceOrderClosed');
  }

  /** 撤销补发以前,看补的货是不是已经出了或正在出 */
  private async checkUndo(tx: Tx, doc: FullReturn) {
    if (!doc.replace) return;
    const ready = await readyByLine(tx, doc.lines.map((l) => l.salesLineId));
    const need = new Map<string, D>();
    for (const l of doc.lines) need.set(l.salesLineId, (need.get(l.salesLineId) ?? new D(0)).plus(l.quantity));
    for (const orderId of new Set(doc.lines.map((l) => l.orderId))) {
      for (const d of await orderDemand(tx, orderId)) {
        const undo = need.get(d.salesLineId);
        if (undo && new D(d.maxShip).minus(ready.get(d.salesLineId) ?? 0).lessThan(undo)) throw new AppError(422, 'replacementShipped');
      }
    }
  }

  /** 当时出库的每一笔,不算已经冲回的 */
  private shippedMoves(client: Db | Tx, shipmentLineIds: string[]) {
    return client.stockMove.findMany({
      where: { refId: { in: shipmentLineIds }, document: { kind: 'SHIPMENT', reversalOfId: null, reversedBy: null } },
      select: { refId: true, batchNo: true, serialNo: true },
    });
  }

  private async writeLines(tx: Tx, returnId: string, lines: Content['lines']) {
    await tx.customerReturnLine.createMany({ data: lines.map((l, i) => ({ ...l, returnId, position: i + 1 })) });
  }
  private async bump(tx: Tx, doc: { id: string; version: number }, data: Prisma.CustomerReturnUncheckedUpdateManyInput) {
    const { count } = await tx.customerReturn.updateMany({ where: { id: doc.id, version: doc.version }, data: { ...data, version: { increment: 1 } } });
    if (count === 0) throw conflict();
  }
  private audit(tx: Tx, actor: Actor, doc: FullReturn, action: string, changes: Changes) {
    return writeAudit(tx, actor, { entity: 'customer-returns', entityId: doc.id, label: label(doc), action, changes });
  }
  private async auditGoods(tx: Tx, actor: Actor, doc: FullReturn, action: string, stockId: string, code: string, note: string) {
    await auditStock(tx, actor, stockId, code, 'CREATE', note);
    await this.audit(tx, actor, doc, action, { stockDocument: [null, code], items: [null, await describeMoves(tx, stockId)], ...(note && { note: [null, note] }) });
  }
}

@Controller('customer-returns')
export class ReturnsController {
  constructor(private readonly returns: ReturnsService) {}

  @Need('shipment.view')
  @Get()
  list(@CurrentActor() actor: Actor, @Query() query: unknown) {
    return this.returns.list(actor, query);
  }

  @Need('shipment.edit')
  @Get('options/shipments')
  shipments(@CurrentActor() actor: Actor, @Query() query: unknown) {
    return this.returns.shipments(actor, query);
  }

  @Need('shipment.edit')
  @Get('options/shipments/:id')
  lines(@CurrentActor() actor: Actor, @Param('id') id: string, @Query('except') except?: string) {
    return this.returns.lines(actor, id, idField().safeParse(except).success ? except : undefined);
  }

  @Need('shipment.view')
  @Get(':id')
  get(@CurrentActor() actor: Actor, @Param('id') id: string) {
    return this.returns.get(actor, id);
  }

  @Need('shipment.view')
  @Get(':id/history')
  history(@CurrentActor() actor: Actor, @Param('id') id: string) {
    return this.returns.history(actor, id);
  }

  @Need('shipment.edit')
  @Post()
  create(@CurrentActor() actor: Actor, @Body() body: unknown) {
    return this.returns.create(actor, body);
  }

  @Need('shipment.edit')
  @Patch(':id')
  update(@CurrentActor() actor: Actor, @Param('id') id: string, @Body() body: unknown) {
    return this.returns.update(actor, id, body);
  }

  /** 同意要 return.approve,撤回和作废还可以由做单的人来,在里面再判断 */
  @Need('shipment.view')
  @Post(':id/status')
  @HttpCode(200)
  setStatus(@CurrentActor() actor: Actor, @Param('id') id: string, @Body() body: unknown) {
    return this.returns.setStatus(actor, id, body);
  }
}

@Controller('return-receiving')
@Need('shipment.ship')
export class ReturnReceivingController {
  constructor(private readonly returns: ReturnsService) {}

  @Get()
  list(@Query() query: unknown) {
    return this.returns.toReceive(query);
  }

  @Get(':id')
  get(@Param('id') id: string) {
    return this.returns.getToReceive(id);
  }

  @Post(':id/receive')
  receive(@CurrentActor() actor: Actor, @Param('id') id: string, @Body() body: unknown) {
    return this.returns.receive(actor, id, body);
  }

  @Post(':id/reverse')
  reverse(@CurrentActor() actor: Actor, @Param('id') id: string, @Body() body: unknown) {
    return this.returns.reverse(actor, id, body);
  }
}
