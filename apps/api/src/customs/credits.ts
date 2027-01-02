import { Body, Controller, Get, HttpCode, Injectable, Param, Patch, Post, Query } from '@nestjs/common';
import {
  day,
  hasScale,
  id as idField,
  LC_ACTIONS,
  LC_STATUSES,
  lcLimits,
  lcOrderIssues,
  lcShipmentIssues,
  letterOfCreditSchema,
  optionalText,
  PRESENTATION_FROM,
  presentationActionSchema,
  presentationSchema,
  type LcStatus,
  type LetterOfCreditInput,
  type PresentationStatus,
} from '@erp/shared';
import { z } from 'zod';
import { diff, writeAudit, type Actor, type Changes } from '../audit.js';
import { CurrentActor, Need } from '../auth/auth.guard.js';
import { ownerScope, ownerScopeSql } from '../auth/scope.js';
import { Db, type Tx } from '../db.js';
import { addDays, D, dayOf, sum, toDate } from '../decimal.js';
import { AppError, conflict, fieldError, isUniqueViolation, notFound, parse } from '../errors.js';
import { Prisma } from '../generated/prisma/client.js';
import { historyOf, like, lockShipment, optionQuery, pageQuery, todayOf, todayQuery } from './common.js';
import { sendLcDocument } from './links.js';

// 信用证:来证、审证、改证、交单和收汇进度。规则见 docs/customs.md

const newIdInput = z.object({ id: idField() });
const versionInput = z.object({ version: z.number().int().min(1) });
const actionInput = versionInput.extend({ action: z.enum(LC_ACTIONS), note: optionalText(500) });
const todayInput = z.object({ today: day().optional() });
const listQuery = pageQuery.extend({
  /** SHIP 装期 10 天内还没出货;PRESENT 出了货还没交单;PAY 承兑到期还没收汇 */
  status: z.enum(['OPEN', 'SHIP', 'PRESENT', 'PAY', ...LC_STATUSES, 'all']).default('OPEN'),
  customerId: idField().optional(),
  today: todayQuery,
});
const orderQuery = optionQuery.extend({ customerId: idField().optional() });

const FROM: Record<(typeof LC_ACTIONS)[number], readonly LcStatus[]> = { ACCEPT: ['DRAFT'], CLOSE: ['ACTIVE'], REOPEN: ['CLOSED'], VOID: ['DRAFT', 'ACTIVE'] };
const DEAD = ['REFUSED', 'VOID'];
const SHIP_DAYS = 10;

const full = { presentations: { orderBy: [{ presentedOn: 'asc' }, { createdAt: 'asc' }] } } as const satisfies Prisma.LetterOfCreditInclude;
type Full = Prisma.LetterOfCreditGetPayload<{ include: typeof full }>;
type Content = Omit<LetterOfCreditInput, 'amendNo' | 'amendedOn'>;

const contentOf = (c: Full): Content => ({
  customerId: c.customerId,
  lcNo: c.lcNo,
  issuingBank: c.issuingBank,
  advisingBank: c.advisingBank,
  currencyCode: c.currencyCode,
  amount: c.amount.toFixed(),
  plusPercent: c.plusPercent.toFixed(),
  minusPercent: c.minusPercent.toFixed(),
  issuedOn: dayOf(c.issuedOn),
  receivedOn: dayOf(c.receivedOn),
  latestShipment: dayOf(c.latestShipment),
  expiresOn: dayOf(c.expiresOn)!,
  expiryPlace: c.expiryPlace,
  presentDays: c.presentDays,
  tenor: c.tenor as Content['tenor'],
  usanceDays: c.usanceDays,
  partialAllowed: c.partialAllowed,
  transhipAllowed: c.transhipAllowed,
  tradeTerm: c.tradeTerm as Content['tradeTerm'],
  loadingPort: c.loadingPort,
  destinationPort: c.destinationPort,
  goods: c.goods,
  documents: c.documents as unknown as Content['documents'],
  terms: c.terms,
  orderIds: c.orderIds,
  remark: c.remark,
});
/** 订单和备注不是信用证的内容,审证通过以后也能直接改 */
const OWN = ['orderIds', 'remark'] as const;

/** 还在用的信用证里,跟哪几张要赶装期、要交单、到期没收汇。列表筛选和首页提醒用同一份条件 */
export const lcTodo = {
  ship: (on: string) => Prisma.sql`c.status = 'ACTIVE' AND c."latestShipment" <= ${addDays(on, SHIP_DAYS)}::date AND NOT EXISTS (
    SELECT 1 FROM "ShipmentLine" l JOIN "Shipment" s ON s.id = l."shipmentId" AND s.status = 'SHIPPED' WHERE l."orderId" = ANY(c."orderIds"))`,
  present: () => Prisma.sql`c.status = 'ACTIVE' AND EXISTS (
    SELECT 1 FROM "ShipmentLine" l JOIN "Shipment" s ON s.id = l."shipmentId" AND s.status = 'SHIPPED' WHERE l."orderId" = ANY(c."orderIds")
      AND NOT EXISTS (SELECT 1 FROM "LcPresentation" p WHERE p."creditId" = c.id AND p."shipmentId" = s.id AND p.status NOT IN ('REFUSED','VOID')))`,
  pay: (on: string) => Prisma.sql`c.status IN ('ACTIVE','CLOSED') AND EXISTS (SELECT 1 FROM "LcPresentation" p WHERE p."creditId" = c.id AND p.status = 'ACCEPTED' AND p."dueOn" <= ${on}::date)`,
};

@Injectable()
export class CreditsService {
  constructor(private readonly db: Db) {}

  async list(actor: Actor, query: unknown, take?: number) {
    const { page, pageSize, q, status, customerId, today } = parse(listQuery, query);
    const on = todayOf(today);
    const text = `%${q.replace(/[\\%_]/g, '\\$&')}%`;
    const where = Prisma.sql`
      FROM "LetterOfCredit" c JOIN "Customer" b ON b.id = c."customerId" JOIN "User" o ON o.id = b."ownerId"
      WHERE ${ownerScopeSql(actor, 'customer', Prisma.sql`o`)}
        AND ${
          { all: Prisma.sql`true`, OPEN: Prisma.sql`c.status IN ('DRAFT','ACTIVE')`, SHIP: lcTodo.ship(on), PRESENT: lcTodo.present(), PAY: lcTodo.pay(on) }[status as string] ?? Prisma.sql`c.status = ${status}`
        }
        ${customerId ? Prisma.sql`AND c."customerId" = ${customerId}::uuid` : Prisma.empty}
        ${q ? Prisma.sql`AND (c."lcNo" ILIKE ${text} OR c."customerName" ILIKE ${text} OR c."customerCode" ILIKE ${text} OR c."issuingBank" ILIKE ${text}
          OR EXISTS (SELECT 1 FROM "SalesDocument" d WHERE d.id = ANY(c."orderIds") AND (d.code ILIKE ${text} OR d."customerRef" ILIKE ${text})))` : Prisma.empty}`;
    const [ids, [count]] = await Promise.all([
      this.db.$queryRaw<{ id: string }[]>`SELECT c.id ${where} ORDER BY CASE c.status WHEN 'ACTIVE' THEN 0 WHEN 'DRAFT' THEN 0 ELSE 1 END, c."expiresOn", c."lcNo" LIMIT ${take ?? pageSize} OFFSET ${take ? 0 : (page - 1) * pageSize}`,
      this.db.$queryRaw<{ n: number }[]>`SELECT count(*)::int AS n ${where}`,
    ]);
    const rows = await this.db.letterOfCredit.findMany({ where: { id: { in: ids.map((r) => r.id) } }, include: full });
    const checked = await this.check(rows, on);
    return {
      items: ids.flatMap(({ id }) => {
        const c = rows.find((r) => r.id === id);
        if (!c) return [];
        const { issues, shipments, orders } = checked.get(id)!;
        const live = ['DRAFT', 'ACTIVE'].includes(c.status);
        const all = live ? [...issues, ...shipments.flatMap((s) => s.issues)] : [];
        const waiting = shipments.filter((s) => s.shipped && !s.presentation).map((s) => s.presentBy).sort()[0];
        return [
          {
            id,
            status: c.status,
            lcNo: c.lcNo,
            customerName: c.customerName,
            customerCode: c.customerCode,
            issuingBank: c.issuingBank,
            currencyCode: c.currencyCode,
            amount: c.amount.toFixed(),
            presented: this.used(c).toFixed(),
            latestShipment: dayOf(c.latestShipment),
            expiresOn: dayOf(c.expiresOn),
            tenor: c.tenor,
            usanceDays: c.usanceDays,
            orders: orders.map((o) => o.code),
            amendments: c.amendments,
            /** 出了货还没交单的,最晚哪天交 */
            presentBy: c.status === 'ACTIVE' ? (waiting ?? null) : null,
            errors: all.filter((i) => i.level === 'error').length,
            warnings: all.filter((i) => i.level === 'warn').length,
          },
        ];
      }),
      total: count?.n ?? 0,
    };
  }

  async get(actor: Actor, id: string, query: unknown = {}) {
    const { today } = parse(todayInput, query);
    return this.serialize(await this.find(this.db, actor, id), todayOf(today));
  }

  async history(actor: Actor, id: string) {
    await this.find(this.db, actor, id);
    return historyOf(this.db, 'letters-of-credit', id);
  }

  /** 一张订单或一票货用的是哪些信用证 */
  async of(actor: Actor, orderIds: string[], today: string) {
    if (orderIds.length === 0) return [];
    const rows = await this.db.letterOfCredit.findMany({ where: { orderIds: { hasSome: orderIds }, status: { not: 'VOID' }, customer: ownerScope(actor, 'customer') }, include: full, orderBy: { createdAt: 'asc' } });
    const checked = await this.check(rows, today);
    return rows.map((c) => {
      const { issues, shipments } = checked.get(c.id)!;
      return { id: c.id, lcNo: c.lcNo, status: c.status, currencyCode: c.currencyCode, amount: c.amount.toFixed(), latestShipment: dayOf(c.latestShipment), expiresOn: dayOf(c.expiresOn)!, issues, shipments };
    });
  }
  async forOrder(actor: Actor, orderId: string, query: unknown) {
    const { today } = parse(todayInput, query);
    if (!idField().safeParse(orderId).success) throw notFound();
    if (!(await this.db.salesDocument.count({ where: { id: orderId, kind: 'ORDER', customer: ownerScope(actor, 'customer') } }))) throw notFound();
    return this.of(actor, [orderId], todayOf(today));
  }
  async forShipment(actor: Actor, shipmentId: string, query: unknown) {
    const { today } = parse(todayInput, query);
    if (!idField().safeParse(shipmentId).success) throw notFound();
    const s = await this.db.shipment.findFirst({ where: { id: shipmentId, customer: ownerScope(actor, 'customer') }, select: { lines: { select: { orderId: true } } } });
    if (!s) throw notFound();
    const rows = await this.of(actor, [...new Set(s.lines.map((l) => l.orderId))], todayOf(today));
    return rows.map(({ shipments, ...c }) => ({ ...c, shipment: shipments.find((x) => x.id === shipmentId) ?? null }));
  }

  async orders(actor: Actor, query: unknown) {
    const { q, id, customerId } = parse(orderQuery, query);
    const rows = await this.db.salesDocument.findMany({
      where: {
        kind: 'ORDER',
        customer: ownerScope(actor, 'customer'),
        ...(id ? { id } : { customerId, status: { not: 'VOID' }, OR: [{ code: like(q) }, { customerRef: like(q) }] }),
      },
      orderBy: { code: 'desc' },
      take: 50,
      select: { id: true, code: true, status: true, customerId: true, customerRef: true, currencyCode: true, total: true, tradeTerm: true, loadingPort: true, destinationPort: true, deliveryDate: true },
    });
    return rows.map(({ status, total, deliveryDate, ...o }) => ({ ...o, active: status !== 'VOID', total: total.toFixed(), deliveryDate: dayOf(deliveryDate) }));
  }

  async customers(actor: Actor, query: unknown) {
    const { q, id } = parse(optionQuery, query);
    return this.db.customer.findMany({
      where: { AND: [ownerScope(actor, 'customer'), id ? { id } : { active: true, OR: [{ code: like(q) }, { name: like(q) }, { shortName: like(q) }] }] },
      select: { id: true, code: true, name: true, currencyCode: true, tradeTerm: true, active: true },
      orderBy: { code: 'asc' },
      take: 30,
    });
  }

  async create(actor: Actor, body: unknown) {
    const { id } = parse(newIdInput, body);
    const { amendNo: _, amendedOn: __, ...input } = parse(letterOfCreditSchema, body);
    const existing = async () => {
      const row = await this.db.letterOfCredit.findUnique({ where: { id } });
      if (row && row.createdById !== actor.id) throw conflict();
      return row && this.get(actor, id);
    };
    const created = await existing();
    if (created) return created;
    try {
      await this.db.$transaction(async (tx) => {
        const customer = await tx.customer.findFirst({ where: { id: input.customerId, ...ownerScope(actor, 'customer') } });
        if (!customer) throw fieldError('customerId', 'reference');
        const orders = await this.validate(tx, input, null);
        await tx.letterOfCredit.create({ data: { ...this.data(input), id, customerCode: customer.code, customerName: customer.name, createdById: actor.id, createdByName: actor.name } });
        await writeAudit(tx, actor, { entity: 'letters-of-credit', entityId: id, label: `${input.lcNo} ${customer.name}`, action: 'CREATE', changes: diff(null, { customer: customer.name, ...this.describe(input, orders) }) });
      });
    } catch (e) {
      if (!isUniqueViolation(e)) throw e;
      const row = await existing();
      if (row) return row;
      throw fieldError('lcNo', 'duplicate');
    }
    return this.get(actor, id);
  }

  /** 审证中可以随便改;审证通过以后,改内容就是改证,要填改证日期 */
  async update(actor: Actor, id: string, body: unknown) {
    const { version } = parse(versionInput, body);
    try {
      await this.db.$transaction(async (tx) => {
        const row = await this.lock(tx, actor, id);
        if (row.version !== version) throw conflict();
        if (!['DRAFT', 'ACTIVE'].includes(row.status)) throw new AppError(422, 'salesStatus');
        const before = contentOf(row);
        const { amendNo, amendedOn, ...input } = parse(letterOfCreditSchema, { ...before, ...(body as object) });
        if (input.customerId !== row.customerId) throw fieldError('customerId', 'immutable');
        const orders = await this.validate(tx, input, before);
        const was = await this.codes(tx, before.orderIds);
        const changes = diff(this.describe(before, was), this.describe(input, orders));
        if (Object.keys(changes).length === 0) return;
        const amending = row.status === 'ACTIVE' && Object.keys(changes).some((k) => !(OWN as readonly string[]).includes(k));
        if (amending) {
          if (input.currencyCode !== row.currencyCode) throw fieldError('currencyCode', 'immutable');
          if (!amendedOn) throw fieldError('amendedOn', 'required');
          // 已经交单的金额不能改到装不下
          if (new D(lcLimits(input).max).lt(this.used(row))) throw fieldError('amount', 'lcBelowPresented');
        }
        const { customerId: _, ...data } = this.data(input);
        await this.bump(tx, row, { ...data, ...(amending && { amendments: { increment: 1 }, amendNo: amendNo || String(row.amendments + 1), amendedOn: toDate(amendedOn!) }) });
        await this.audit(tx, actor, row, amending ? 'AMEND' : 'UPDATE', { ...(amending && { amendNo: [null, amendNo || String(row.amendments + 1)], amendedOn: [null, amendedOn] }), ...changes });
      });
    } catch (e) {
      if (isUniqueViolation(e)) throw fieldError('lcNo', 'duplicate');
      throw e;
    }
    return this.get(actor, id);
  }

  async act(actor: Actor, id: string, body: unknown) {
    const { version, action, note } = parse(actionInput, body);
    await this.db.$transaction(async (tx) => {
      const row = await this.lock(tx, actor, id);
      if (row.version !== version) throw conflict();
      if (!FROM[action].includes(row.status as LcStatus)) throw new AppError(422, 'salesStatus');
      if (action === 'VOID') {
        if (!note) throw fieldError('note', 'required');
        if (row.presentations.some((p) => !DEAD.includes(p.status))) throw new AppError(422, 'lcPresented');
      }
      await this.bump(tx, row, { status: { ACCEPT: 'ACTIVE', CLOSE: 'CLOSED', REOPEN: 'ACTIVE', VOID: 'VOID' }[action], statusNote: note });
      await this.audit(tx, actor, row, { ACCEPT: 'LC_ACTIVE', CLOSE: 'LC_CLOSE', REOPEN: 'REOPEN', VOID: 'VOID' }[action], note ? { note: [null, note] } : {});
    });
    return this.get(actor, id);
  }

  /** 登记交单:一票货向银行交一次。同时把这票货单证清单里的“信用证交单”标成已交 */
  async present(actor: Actor, id: string, body: unknown) {
    const input = parse(presentationSchema, body);
    const sent = async () => {
      const p = await this.db.lcPresentation.findUnique({ where: { id: input.id } });
      if (p && (p.createdById !== actor.id || p.creditId !== id)) throw conflict();
      return p !== null;
    };
    await this.find(this.db, actor, id);
    if (await sent()) return this.get(actor, id);
    try {
      await this.db.$transaction(async (tx) => {
        const shipment = await lockShipment(tx, actor, input.shipmentId).catch((e: unknown) => {
          throw e instanceof AppError && e.status === 404 ? fieldError('shipmentId', 'reference') : e;
        });
        const row = await this.lock(tx, actor, id);
        if (row.presentations.some((p) => p.id === input.id)) return;
        if (row.status !== 'ACTIVE') throw new AppError(422, 'lcNotActive');
        if (!shipment.lines.some((l) => row.orderIds.includes(l.orderId))) throw fieldError('shipmentId', 'reference');
        if (shipment.status !== 'SHIPPED') throw fieldError('shipmentId', 'lcNotShipped');
        if (row.presentations.some((p) => p.shipmentId === shipment.id && !DEAD.includes(p.status))) throw fieldError('shipmentId', 'lcPresentedTwice');
        const { decimals } = await tx.currency.findUniqueOrThrow({ where: { code: row.currencyCode } });
        if (!hasScale(input.amount, decimals)) throw fieldError('amount', 'scale');
        const { presentedOn, ...rest } = input;
        await tx.lcPresentation.create({ data: { ...rest, creditId: id, shipmentCode: shipment.code, presentedOn: toDate(presentedOn), currencyCode: row.currencyCode, createdById: actor.id, createdByName: actor.name } });
        await this.bump(tx, row, {});
        await this.audit(tx, actor, row, 'LC_PRESENT', diff(null, { shipment: shipment.code, presentedOn, amount: `${input.amount} ${row.currencyCode}`, courier: input.courier, trackingNo: input.trackingNo, discrepancy: input.discrepancy }));
        await sendLcDocument(tx, actor, shipment, { sentOn: presentedOn, courier: input.courier, trackingNo: input.trackingNo });
      });
    } catch (e) {
      if (!isUniqueViolation(e) || !(await sent())) throw e;
    }
    return this.get(actor, id);
  }

  async presentationAct(actor: Actor, id: string, presentationId: string, body: unknown) {
    const { version, action, on, dueOn, amount, note } = parse(presentationActionSchema, body);
    await this.db.$transaction(async (tx) => {
      const row = await this.lock(tx, actor, id);
      const p = row.presentations.find((x) => x.id === presentationId);
      if (!p) throw notFound();
      if (p.version !== version) throw conflict();
      if (row.status === 'VOID' || !PRESENTATION_FROM[action].includes(p.status as PresentationStatus)) throw new AppError(422, 'salesStatus');
      if (on && on < dayOf(p.acceptedOn ?? p.presentedOn)!) throw fieldError('on', 'beforePrevious');
      if (dueOn && on && dueOn < on) throw fieldError('dueOn', 'beforePrevious');
      if (action === 'PAY') {
        const { decimals } = await tx.currency.findUniqueOrThrow({ where: { code: row.currencyCode } });
        if (!hasScale(amount!, decimals)) throw fieldError('amount', 'scale');
        if (new D(amount!).gt(p.amount)) throw fieldError('amount', 'lcPaidTooMuch');
      }
      const data: Prisma.LcPresentationUncheckedUpdateManyInput = {
        ACCEPT: { status: 'ACCEPTED', acceptedOn: on && toDate(on), dueOn: dueOn && toDate(dueOn) },
        PAY: { status: 'PAID', paidOn: on && toDate(on), paidAmount: amount },
        REFUSE: { status: 'REFUSED', closedOn: on && toDate(on) },
        VOID: { status: 'VOID', closedOn: new Date() },
      }[action];
      const { count } = await tx.lcPresentation.updateMany({ where: { id: p.id, version }, data: { ...data, ...(note && { note }), version: { increment: 1 } } });
      if (count === 0) throw conflict();
      await this.bump(tx, row, {});
      await this.audit(tx, actor, row, `LC_${action === 'VOID' ? 'PRESENT_VOID' : action}`, diff(null, { shipment: p.shipmentCode, date: on, dueOn, amount: amount && `${amount} ${row.currencyCode}`, note }));
    });
    return this.get(actor, id);
  }

  // ───────────── 内部 ─────────────

  private used = (c: Full) => sum(c.presentations.filter((p) => !DEAD.includes(p.status)).map((p) => new D(p.amount)));

  /** 跟订单、发货单核对。一次算几张信用证,列表也用 */
  private async check(rows: Full[], today: string) {
    const orderIds = [...new Set(rows.flatMap((r) => r.orderIds))];
    const [orders, shipments] = await Promise.all([
      this.db.salesDocument.findMany({ where: { id: { in: orderIds } }, select: { id: true, code: true, status: true, customerRef: true, currencyCode: true, total: true, tradeTerm: true, loadingPort: true, destinationPort: true, deliveryDate: true, lines: { select: { id: true, quantity: true } } }, orderBy: { code: 'asc' } }),
      this.db.shipment.findMany({
        where: { status: { not: 'VOID' }, lines: { some: { orderId: { in: orderIds } } } },
        select: { id: true, code: true, status: true, date: true, etd: true, shippedOn: true, total: true, currencyCode: true, tradeTerm: true, loadingPort: true, destinationPort: true, blNo: true, lines: { select: { orderId: true, salesLineId: true, quantity: true, amount: true } } },
      }),
    ]);
    const sent = new Map<string, InstanceType<typeof D>>();
    for (const s of shipments) if (s.status === 'SHIPPED') for (const l of s.lines) sent.set(l.salesLineId, (sent.get(l.salesLineId) ?? new D(0)).plus(l.quantity));
    return new Map(
      rows.map((c) => {
        const lc = contentOf(c);
        const mine = orders.filter((o) => c.orderIds.includes(o.id)).map(({ lines, ...o }) => ({ ...o, gone: lines.every((l) => sent.get(l.id)?.gte(l.quantity)), total: o.total.toFixed(), deliveryDate: dayOf(o.deliveryDate) }));
        const goods = shipments
          .filter((s) => s.lines.some((l) => c.orderIds.includes(l.orderId)))
          .map((s) => {
            const inside = s.lines.filter((l) => c.orderIds.includes(l.orderId));
            const p = c.presentations.findLast((x) => x.shipmentId === s.id && !DEAD.includes(x.status));
            return {
              id: s.id,
              code: s.code,
              status: s.status,
              on: dayOf(s.etd ?? s.shippedOn ?? s.date)!,
              shipped: s.status === 'SHIPPED',
              // 整票都是这张信用证的订单就用发票总额,不然只算这几行
              amount: (inside.length === s.lines.length ? new D(s.total) : sum(inside.map((l) => new D(l.amount)))).toFixed(),
              currencyCode: s.currencyCode,
              tradeTerm: s.tradeTerm,
              loadingPort: s.loadingPort,
              destinationPort: s.destinationPort,
              blNo: s.blNo,
              presentedOn: p ? dayOf(p.presentedOn) : null,
              presentation: p ? { id: p.id, status: p.status, dueOn: dayOf(p.dueOn) } : null,
            };
          })
          .sort((a, b) => a.on.localeCompare(b.on) || a.code.localeCompare(b.code));
        const checks = lcShipmentIssues(lc, goods, today);
        return [c.id, { orders: mine, issues: lcOrderIssues(lc, mine.filter((o) => o.status !== 'VOID'), today), shipments: goods.map((s) => ({ ...s, ...checks[s.id]! })) }] as const;
      }),
    );
  }

  private async serialize(c: Full, today: string) {
    const { orders, issues, shipments } = (await this.check([c], today)).get(c.id)!;
    return {
      id: c.id,
      status: c.status,
      version: c.version,
      statusNote: c.statusNote,
      customerCode: c.customerCode,
      customerName: c.customerName,
      createdByName: c.createdByName,
      createdAt: c.createdAt,
      amendments: c.amendments,
      amendNo: c.amendNo,
      amendedOn: dayOf(c.amendedOn),
      ...contentOf(c),
      presented: this.used(c).toFixed(),
      limits: lcLimits(contentOf(c)),
      orders,
      issues,
      shipments,
      presentations: c.presentations.map((p) => ({
        id: p.id,
        shipmentId: p.shipmentId,
        shipmentCode: p.shipmentCode,
        status: p.status,
        presentedOn: dayOf(p.presentedOn),
        currencyCode: p.currencyCode,
        amount: p.amount.toFixed(),
        courier: p.courier,
        trackingNo: p.trackingNo,
        discrepancy: p.discrepancy,
        acceptedOn: dayOf(p.acceptedOn),
        dueOn: dayOf(p.dueOn),
        paidOn: dayOf(p.paidOn),
        paidAmount: p.paidAmount?.toFixed() ?? null,
        closedOn: dayOf(p.closedOn),
        note: p.note,
        version: p.version,
        createdByName: p.createdByName,
      })),
    };
  }

  private data(input: Content) {
    const { issuedOn, receivedOn, latestShipment, expiresOn, ...rest } = input;
    const date = (v: string | null) => (v ? toDate(v) : null);
    return { ...rest, usanceDays: input.tenor === 'USANCE' ? input.usanceDays : null, issuedOn: date(issuedOn), receivedOn: date(receivedOn), latestShipment: date(latestShipment), expiresOn: toDate(expiresOn) };
  }
  private describe(c: Content, orders: string[]) {
    const { customerId: _, orderIds: __, documents, usanceDays, ...rest } = c;
    return { ...rest, usanceDays: c.tenor === 'USANCE' ? usanceDays : null, documents: documents.map((d) => [d.type, d.copies, d.note].filter(Boolean).join(' · ')), orderIds: orders };
  }
  private async codes(tx: Tx, ids: string[]) {
    return (await tx.salesDocument.findMany({ where: { id: { in: ids } }, select: { code: true }, orderBy: { code: 'asc' } })).map((o) => o.code);
  }
  /** 检查币种和订单,返回订单号 */
  private async validate(tx: Tx, input: Content, before: Content | null) {
    const currency = await tx.currency.findUnique({ where: { code: input.currencyCode } });
    if (!currency) throw fieldError('currencyCode', 'reference');
    if (!hasScale(input.amount, currency.decimals)) throw fieldError('amount', 'scale');
    const orders = await tx.salesDocument.findMany({ where: { id: { in: input.orderIds }, kind: 'ORDER', customerId: input.customerId }, select: { id: true, code: true, status: true }, orderBy: { code: 'asc' } });
    if (orders.length !== input.orderIds.length || orders.some((o) => o.status === 'VOID' && !before?.orderIds.includes(o.id))) throw fieldError('orderIds', 'reference');
    return orders.map((o) => o.code);
  }

  private async find(client: Db | Tx, actor: Actor, id: string): Promise<Full> {
    if (!idField().safeParse(id).success) throw notFound();
    const row = await client.letterOfCredit.findFirst({ where: { id, customer: ownerScope(actor, 'customer') }, include: full });
    if (!row) throw notFound();
    return row;
  }
  private async lock(tx: Tx, actor: Actor, id: string) {
    await this.find(tx, actor, id);
    await tx.$queryRaw`SELECT id FROM "LetterOfCredit" WHERE id = ${id}::uuid FOR UPDATE`;
    return this.find(tx, actor, id);
  }
  private async bump(tx: Tx, c: Full, data: Prisma.LetterOfCreditUncheckedUpdateManyInput) {
    const { count } = await tx.letterOfCredit.updateMany({ where: { id: c.id, version: c.version }, data: { ...data, version: { increment: 1 } } });
    if (count === 0) throw conflict();
  }
  private audit(tx: Tx, actor: Actor, c: Full, action: string, changes: Changes) {
    return writeAudit(tx, actor, { entity: 'letters-of-credit', entityId: c.id, label: `${c.lcNo} ${c.customerName}`, action, changes });
  }
}

@Controller('letters-of-credit')
export class CreditsController {
  constructor(private readonly credits: CreditsService) {}

  @Need('customs.view')
  @Get()
  list(@CurrentActor() actor: Actor, @Query() query: unknown) {
    return this.credits.list(actor, query);
  }

  @Need('customs.edit')
  @Get('options/orders')
  orders(@CurrentActor() actor: Actor, @Query() query: unknown) {
    return this.credits.orders(actor, query);
  }

  @Need('customs.edit')
  @Get('options/customers')
  customers(@CurrentActor() actor: Actor, @Query() query: unknown) {
    return this.credits.customers(actor, query);
  }

  @Need('customs.view', 'order.view')
  @Get('orders/:id')
  forOrder(@CurrentActor() actor: Actor, @Param('id') id: string, @Query() query: unknown) {
    return this.credits.forOrder(actor, id, query);
  }

  @Need('customs.view')
  @Get('shipments/:id')
  forShipment(@CurrentActor() actor: Actor, @Param('id') id: string, @Query() query: unknown) {
    return this.credits.forShipment(actor, id, query);
  }

  @Need('customs.view')
  @Get(':id')
  get(@CurrentActor() actor: Actor, @Param('id') id: string, @Query() query: unknown) {
    return this.credits.get(actor, id, query);
  }

  @Need('customs.view')
  @Get(':id/history')
  history(@CurrentActor() actor: Actor, @Param('id') id: string) {
    return this.credits.history(actor, id);
  }

  @Need('customs.edit')
  @Post()
  create(@CurrentActor() actor: Actor, @Body() body: unknown) {
    return this.credits.create(actor, body);
  }

  @Need('customs.edit')
  @Patch(':id')
  update(@CurrentActor() actor: Actor, @Param('id') id: string, @Body() body: unknown) {
    return this.credits.update(actor, id, body);
  }

  @Need('customs.edit')
  @Post(':id/action')
  @HttpCode(200)
  act(@CurrentActor() actor: Actor, @Param('id') id: string, @Body() body: unknown) {
    return this.credits.act(actor, id, body);
  }

  @Need('customs.edit')
  @Post(':id/presentations')
  @HttpCode(200)
  present(@CurrentActor() actor: Actor, @Param('id') id: string, @Body() body: unknown) {
    return this.credits.present(actor, id, body);
  }

  @Need('customs.edit')
  @Post(':id/presentations/:presentationId/action')
  @HttpCode(200)
  presentationAct(@CurrentActor() actor: Actor, @Param('id') id: string, @Param('presentationId') presentationId: string, @Body() body: unknown) {
    return this.credits.presentationAct(actor, id, presentationId, body);
  }
}
