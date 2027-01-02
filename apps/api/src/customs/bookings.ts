import { Body, Controller, Get, HttpCode, Injectable, Param, Patch, Post, Query } from '@nestjs/common';
import {
  BOOKING_ACTIONS,
  BOOKING_SHIPMENT_FIELDS,
  BOOKING_STATUSES,
  bookingSchema,
  can,
  day,
  EXPENSE_TYPES,
  forwarderBillSchema,
  hasScale,
  id as idField,
  optionalText,
  TRANSPORT_MODES,
  type BookingInput,
  type BookingQuote,
} from '@erp/shared';
import { z } from 'zod';
import { diff, writeAudit, type Actor, type Changes } from '../audit.js';
import { CurrentActor, Need } from '../auth/auth.guard.js';
import { ownerScope } from '../auth/scope.js';
import { Db, type Tx } from '../db.js';
import { D, dayOf, sum, toDate } from '../decimal.js';
import { AppError, conflict, fieldError, isUniqueViolation, notFound, parse } from '../errors.js';
import { ExpensesService } from '../finance/expenses.js';
import type { Prisma } from '../generated/prisma/client.js';
import { nextCode } from '../numbering.js';
import { historyOf, like, lockShipment, optionQuery, pageQuery, todayOf, todayQuery } from './common.js';
import { patchLogistics } from './links.js';

// 订舱单和货代账单。规则见 docs/customs.md

const newIdInput = z.object({ id: idField() });
const versionInput = z.object({ version: z.number().int().min(1) });
const updateInput = versionInput.extend({ shipmentVersion: z.number().int().min(1) });
const actionInput = versionInput.extend({ action: z.enum(BOOKING_ACTIONS), on: day().nullish(), note: optionalText(500) });
const listQuery = pageQuery.extend({
  /** SOON 是三天内要截单、截港或截关的 */
  status: z.enum([...BOOKING_STATUSES, 'SOON', 'all']).optional(),
  mode: z.enum(TRANSPORT_MODES).optional(),
  today: todayQuery,
});

const goods = { select: { nameZh: true, nameEn: true, hsCode: true, quantity: true, unitCode: true, cartons: true, netWeight: true, grossWeight: true, volume: true }, orderBy: { position: 'asc' } } as const;
const full = { shipment: { include: { lines: goods } }, supplier: { select: { code: true, name: true } } } as const satisfies Prisma.BookingInclude;
type Full = Prisma.BookingGetPayload<{ include: typeof full }>;

/** 货代的报价等于成本,只给能做单证或能看费用的人 */
export const seesQuotes = (actor: Actor) => can(actor.permissions, 'customs.edit') || can(actor.permissions, 'expense.view');

const contentOf = (b: Full): BookingInput => ({
  shipmentId: b.shipmentId,
  mode: b.mode as BookingInput['mode'],
  containers: b.containers as BookingInput['containers'],
  supplierId: b.supplierId,
  carrier: b.carrier,
  freightTerm: b.freightTerm as BookingInput['freightTerm'],
  blType: b.blType as BookingInput['blType'],
  docCutoff: b.docCutoff,
  cyCutoff: b.cyCutoff,
  customsCutoff: b.customsCutoff,
  loadingAt: b.loadingAt,
  loadingPlace: b.loadingPlace,
  remark: b.remark,
  internalNote: b.internalNote,
  quotes: b.quotes as unknown as BookingInput['quotes'],
  // 取消的订舱单显示当时的船务资料
  ...(b.status === 'VOID' && b.logistics ? (b.logistics as Pick<BookingInput, (typeof BOOKING_SHIPMENT_FIELDS)[number]>) : logisticsOf(b.shipment)),
});
const logisticsOf = (s: Full['shipment']) => ({
  forwarder: s.forwarder,
  bookingNo: s.bookingNo,
  vessel: s.vessel,
  containerNo: s.containerNo,
  sealNo: s.sealNo,
  blNo: s.blNo,
  etd: dayOf(s.etd),
  eta: dayOf(s.eta),
});
const split = (input: BookingInput) => {
  const { forwarder, bookingNo, vessel, containerNo, sealNo, blNo, etd, eta, ...own } = input;
  return { own, logistics: { forwarder, bookingNo, vessel, containerNo, sealNo, blNo, etd, eta } };
};
const quoteText = (q: BookingQuote) =>
  `${q.chosen ? '✓ ' : ''}${q.name}${q.carrier && ` ${q.carrier}`}: ${q.fees.map((f) => `${f.name} ${f.amount} ${f.currencyCode}`).join(', ')}`;
/** 操作记录。船务资料记在发货单上 */
const describe = (c: BookingInput) => {
  const { shipmentId: _, supplierId: __, quotes, containers, ...own } = split(c).own;
  return { ...own, containers: containers.map((x) => `${x.count} × ${x.type}`), quotes: quotes.map(quoteText) };
};

@Injectable()
export class BookingsService {
  constructor(
    private readonly db: Db,
    private readonly expenses: ExpensesService,
  ) {}

  async list(actor: Actor, query: unknown) {
    const { page, pageSize, q, status, mode, today } = parse(listQuery, query);
    const from = todayOf(today);
    const until = new Date(Date.parse(`${from}T00:00:00Z`) + 4 * 86_400_000).toISOString().slice(0, 10);
    const near = { gte: from, lt: until };
    const where: Prisma.BookingWhereInput = {
      mode,
      shipment: { customer: ownerScope(actor, 'customer') },
      AND: [
        status === undefined
          ? { status: { not: 'VOID' } }
          : status === 'SOON'
            ? { status: { not: 'VOID' }, OR: [{ docCutoff: near }, { cyCutoff: near }, { customsCutoff: near }] }
            : status === 'all'
              ? {}
              : { status },
        q
          ? {
              OR: [
                { code: like(q) },
                { carrier: like(q) },
                { shipment: { OR: [{ code: like(q) }, { customerName: like(q) }, { forwarder: like(q) }, { bookingNo: like(q) }, { vessel: like(q) }, { containerNo: like(q) }, { blNo: like(q) }] } },
              ],
            }
          : {},
      ],
    };
    const [rows, total] = await Promise.all([
      this.db.booking.findMany({ where, include: full, orderBy: [{ createdAt: 'desc' }, { code: 'desc' }], skip: (page - 1) * pageSize, take: pageSize }),
      this.db.booking.count({ where }),
    ]);
    return {
      items: rows.map((b) => {
        const { quotes: _, ...content } = contentOf(b);
        return {
          id: b.id,
          code: b.code,
          status: b.status,
          shipmentCode: b.shipment.code,
          shipmentStatus: b.shipment.status,
          customerName: b.shipment.customerName,
          loadingPort: b.shipment.loadingPort,
          destinationPort: b.shipment.destinationPort,
          ...content,
        };
      }),
      total,
    };
  }

  async get(actor: Actor, id: string) {
    return this.serialize(actor, await this.find(this.db, actor, id));
  }

  async history(actor: Actor, id: string) {
    await this.find(this.db, actor, id);
    const rows = await historyOf(this.db, 'bookings', id);
    if (seesQuotes(actor)) return rows;
    return rows.map(({ changes, ...r }) => ({ ...r, changes: Object.fromEntries(Object.entries(changes).filter(([k]) => k !== 'quotes')) }));
  }

  /** 还没订舱的发货单 */
  async shipments(actor: Actor, query: unknown) {
    const { q, id } = parse(optionQuery, query);
    const rows = await this.db.shipment.findMany({
      where: {
        customer: ownerScope(actor, 'customer'),
        ...(id ? { id } : { status: { not: 'VOID' }, bookings: { none: { status: { not: 'VOID' } } }, OR: [{ code: like(q) }, { customerName: like(q) }] }),
      },
      include: { lines: goods },
      orderBy: { code: 'desc' },
      take: 30,
    });
    return rows.map((s) => ({ id: s.id, active: s.status !== 'VOID', ...this.cargo(s), ...logisticsOf(s) }));
  }

  async create(actor: Actor, body: unknown) {
    const { id } = parse(newIdInput, body);
    const input = parse(bookingSchema, body);
    const existing = async () => {
      const row = await this.db.booking.findUnique({ where: { id }, include: full });
      if (row && row.createdById !== actor.id) throw conflict();
      return row && this.serialize(actor, row);
    };
    const created = await existing();
    if (created) return created;
    try {
      return await this.db.$transaction(async (tx) => {
        const shipment = await lockShipment(tx, actor, input.shipmentId).catch((e: unknown) => {
          throw e instanceof AppError && e.status === 404 ? fieldError('shipmentId', 'reference') : e;
        });
        if (shipment.status === 'VOID') throw fieldError('shipmentId', 'reference');
        const live = await tx.booking.findFirst({ where: { shipmentId: shipment.id, status: { not: 'VOID' } } });
        // 同一次提交发了两遍,前一次已经建好
        if (live?.id === id && live.createdById === actor.id) return this.serialize(actor, await this.find(tx, actor, id));
        if (live) throw fieldError('shipmentId', 'bookingExists');
        await this.check(tx, input, null);
        const { own, logistics } = split(input);
        const code = await nextCode(tx, 'BN', dayOf(shipment.date)!);
        await tx.booking.create({ data: { ...own, id, code, createdById: actor.id, createdByName: actor.name } });
        await patchLogistics(tx, actor, shipment, logistics);
        const row = await this.find(tx, actor, id);
        await this.audit(tx, actor, row, 'CREATE', diff(null, { shipment: shipment.code, ...describe(input) }));
        return this.serialize(actor, row);
      });
    } catch (e) {
      const row = isUniqueViolation(e) ? await existing() : null;
      if (row) return row;
      throw e;
    }
  }

  async update(actor: Actor, id: string, body: unknown) {
    const { version, shipmentVersion } = parse(updateInput, body);
    return this.db.$transaction(async (tx) => {
      const { shipment, booking } = await this.lock(tx, actor, id);
      if (version !== booking.version || shipmentVersion !== shipment.version) throw conflict();
      if (booking.status === 'VOID') throw new AppError(422, 'salesStatus');
      const before = contentOf(booking);
      const input = parse(bookingSchema, { ...before, ...(body as object) });
      if (input.shipmentId !== booking.shipmentId) throw fieldError('shipmentId', 'immutable');
      await this.check(tx, input, before);
      const { own, logistics } = split(input);
      const changes = diff(describe(before), describe(input));
      if (Object.keys(changes).length || own.supplierId !== before.supplierId) {
        await this.bump(tx, booking, own);
        await this.audit(tx, actor, booking, 'UPDATE', changes);
      }
      await patchLogistics(tx, actor, shipment, logistics);
      return this.serialize(actor, await this.find(tx, actor, id));
    });
  }

  async act(actor: Actor, id: string, body: unknown) {
    const { version, action, on, note } = parse(actionInput, body);
    return this.db.$transaction(async (tx) => {
      const { shipment, booking } = await this.lock(tx, actor, id);
      if (version !== booking.version) throw conflict();
      if ({ BOOK: booking.status !== 'DRAFT', REOPEN: booking.status !== 'BOOKED', VOID: booking.status === 'VOID' }[action]) throw new AppError(422, 'salesStatus');
      if (action === 'BOOK') {
        if (!shipment.forwarder) throw new AppError(422, 'bookingNoForwarder');
        if (!on) throw fieldError('on', 'required');
        await this.bump(tx, booking, { status: 'BOOKED', bookedOn: toDate(on), statusNote: '' });
      } else if (action === 'REOPEN') {
        await this.bump(tx, booking, { status: 'DRAFT', bookedOn: null, statusNote: note });
      } else {
        // 货已经出了,船务资料要留着
        if (shipment.status === 'SHIPPED') throw new AppError(422, 'bookingShipped');
        if (!note) throw fieldError('note', 'required');
        await this.bump(tx, booking, { status: 'VOID', statusNote: note, logistics: logisticsOf({ ...shipment, lines: [] }) });
        if (shipment.status !== 'VOID') {
          await patchLogistics(tx, actor, shipment, { forwarder: '', bookingNo: '', vessel: '', containerNo: '', sealNo: '', blNo: '', etd: null, eta: null });
        }
      }
      const row = await this.find(tx, actor, id);
      await this.audit(tx, actor, row, action === 'BOOK' ? 'BOOKED' : action, { ...(on && { date: [null, on] }), ...(note && { note: [null, note] }) });
      return this.serialize(actor, row);
    });
  }

  /** 选定的报价和实际账单按费用类型、币种对比 */
  async fees(actor: Actor, id: string) {
    const booking = await this.find(this.db, actor, id);
    const quoted = (booking.quotes as unknown as BookingQuote[]).find((q) => q.chosen)?.fees ?? [];
    const actual = await this.db.expense.findMany({ where: { shipmentId: booking.shipmentId, status: 'VALID' }, orderBy: { code: 'asc' } });
    const keys = EXPENSE_TYPES.flatMap((type) => [...new Set([...quoted, ...actual].filter((f) => f.type === type).map((f) => f.currencyCode))].sort().map((currencyCode) => ({ type, currencyCode })));
    return {
      rows: keys.map(({ type, currencyCode }) => {
        const mine = <T extends { type: string; currencyCode: string }>(list: T[]) => list.filter((f) => f.type === type && f.currencyCode === currencyCode);
        const q = sum(mine(quoted).map((f) => f.amount));
        const a = sum(mine(actual).map((f) => new D(f.amount)));
        return { type, currencyCode, quoted: q.toFixed(), actual: a.toFixed(), difference: a.minus(q).toFixed() };
      }),
      expenses: actual.map((e) => ({ id: e.id, code: e.code, type: e.type, payeeName: e.payeeName, date: dayOf(e.date), amount: e.amount.toFixed(), currencyCode: e.currencyCode, reference: e.reference, remark: e.remark })),
    };
  }

  /** 录货代账单:每一项变成这张发货单的一笔费用,进应付和订单利润 */
  async bill(actor: Actor, id: string, body: unknown) {
    const { lines, ...head } = parse(forwarderBillSchema, body);
    try {
      await this.db.$transaction(async (tx) => {
        const { shipment } = await this.lock(tx, actor, id);
        // 同一次提交发了两遍
        const sent = await tx.expense.findUnique({ where: { id: lines[0]!.id } });
        if (sent) {
          if (sent.createdById !== actor.id || sent.shipmentId !== shipment.id) throw conflict();
          return;
        }
        if (!['READY', 'SHIPPED'].includes(shipment.status)) throw new AppError(422, 'billNotReady');
        for (const [i, { id: lineId, name, ...line }] of lines.entries()) {
          try {
            await this.expenses.insert(tx, actor, lineId, { ...head, ...line, shipmentId: shipment.id, remark: name });
          } catch (e) {
            // 每行自己的错标在那一行上
            const field = e instanceof AppError ? e.fields?.[0] : undefined;
            throw field && ['amount', 'currencyCode', 'rate', 'type'].includes(field.path) ? fieldError(`lines.${i}.${field.path}`, field.code) : e;
          }
        }
      });
    } catch (e) {
      // 两次同时提交,后到的那次撞上主键:费用已经有了
      if (!isUniqueViolation(e) || !(await this.db.expense.findFirst({ where: { id: lines[0]!.id, createdById: actor.id } }))) throw e;
    }
    return this.fees(actor, id);
  }

  // ───────────── 内部 ─────────────

  private async check(tx: Tx, input: BookingInput, before: BookingInput | null) {
    if (input.etd && input.eta && input.eta < input.etd) throw fieldError('eta', 'beforeEtd');
    const supplier = async (id: string | null, path: string, was: (string | null)[]) => {
      if (!id) return;
      const row = await tx.supplier.findUnique({ where: { id }, select: { active: true } });
      if (!row) throw fieldError(path, 'reference');
      if (!row.active && !was.includes(id)) throw fieldError(path, 'referenceInactive');
    };
    const old = [before?.supplierId ?? null, ...(before?.quotes ?? []).map((q) => q.supplierId)];
    await supplier(input.supplierId, 'supplierId', old);
    const currencies = await tx.currency.findMany({ select: { code: true, decimals: true } });
    for (const [i, q] of input.quotes.entries()) {
      await supplier(q.supplierId, `quotes.${i}.supplierId`, old);
      for (const [j, f] of q.fees.entries()) {
        const currency = currencies.find((c) => c.code === f.currencyCode);
        if (!currency) throw fieldError(`quotes.${i}.fees.${j}.currencyCode`, 'reference');
        if (!hasScale(f.amount, currency.decimals)) throw fieldError(`quotes.${i}.fees.${j}.amount`, 'scale');
      }
    }
  }

  private cargo(s: Full['shipment']) {
    const total = (field: 'grossWeight' | 'netWeight' | 'volume') => (s.lines.some((l) => l[field] !== null) ? sum(s.lines.map((l) => new D(l[field] ?? 0))).toFixed() : null);
    return {
      code: s.code,
      status: s.status,
      version: s.version,
      date: dayOf(s.date),
      customerName: s.customerName,
      shipTo: s.shipTo,
      notifyParty: s.notifyParty,
      marks: s.marks,
      tradeTerm: s.tradeTerm,
      loadingPort: s.loadingPort,
      destinationPort: s.destinationPort,
      seller: s.seller,
      goods: s.lines.map((l) => ({ nameZh: l.nameZh, nameEn: l.nameEn, hsCode: l.hsCode, quantity: l.quantity.toFixed(), unitCode: l.unitCode })),
      cartons: s.lines.some((l) => l.cartons !== null) ? s.lines.reduce((n, l) => n + (l.cartons ?? 0), 0) : null,
      netWeight: total('netWeight'),
      grossWeight: total('grossWeight'),
      volume: total('volume'),
    };
  }

  private serialize(actor: Actor, b: Full) {
    const { quotes, ...content } = contentOf(b);
    return {
      id: b.id,
      code: b.code,
      status: b.status,
      version: b.version,
      statusNote: b.statusNote,
      bookedOn: dayOf(b.bookedOn),
      createdByName: b.createdByName,
      createdAt: b.createdAt,
      ...content,
      supplierName: b.supplier?.name ?? '',
      ...(seesQuotes(actor) && { quotes }),
      shipmentVersion: b.shipment.version,
      shipment: this.cargo(b.shipment),
    };
  }

  private async find(client: Db | Tx, actor: Actor, id: string): Promise<Full> {
    if (!idField().safeParse(id).success) throw notFound();
    const row = await client.booking.findFirst({ where: { id, shipment: { customer: ownerScope(actor, 'customer') } }, include: full });
    if (!row) throw notFound();
    return row;
  }
  /** 先锁发货单再锁订舱单,跟别的操作顺序一样 */
  private async lock(tx: Tx, actor: Actor, id: string) {
    const { shipmentId } = await this.find(tx, actor, id);
    const shipment = await lockShipment(tx, actor, shipmentId);
    await tx.$queryRaw`SELECT id FROM "Booking" WHERE id = ${id}::uuid FOR UPDATE`;
    return { shipment, booking: await this.find(tx, actor, id) };
  }
  private async bump(tx: Tx, b: Full, data: Prisma.BookingUncheckedUpdateManyInput) {
    const { count } = await tx.booking.updateMany({ where: { id: b.id, version: b.version }, data: { ...data, version: { increment: 1 } } });
    if (count === 0) throw conflict();
  }
  private audit(tx: Tx, actor: Actor, b: Full, action: string, changes: Changes) {
    return writeAudit(tx, actor, { entity: 'bookings', entityId: b.id, label: `${b.code} ${b.shipment.customerName}`, action, changes });
  }
}

@Controller('bookings')
export class BookingsController {
  constructor(private readonly bookings: BookingsService) {}

  @Need('customs.view')
  @Get()
  list(@CurrentActor() actor: Actor, @Query() query: unknown) {
    return this.bookings.list(actor, query);
  }

  @Need('customs.edit')
  @Get('options/shipments')
  shipments(@CurrentActor() actor: Actor, @Query() query: unknown) {
    return this.bookings.shipments(actor, query);
  }

  @Need('customs.view')
  @Get(':id')
  get(@CurrentActor() actor: Actor, @Param('id') id: string) {
    return this.bookings.get(actor, id);
  }

  @Need('customs.view')
  @Get(':id/history')
  history(@CurrentActor() actor: Actor, @Param('id') id: string) {
    return this.bookings.history(actor, id);
  }

  @Need('customs.view', 'expense.view')
  @Get(':id/fees')
  fees(@CurrentActor() actor: Actor, @Param('id') id: string) {
    return this.bookings.fees(actor, id);
  }

  @Need('customs.edit')
  @Post()
  create(@CurrentActor() actor: Actor, @Body() body: unknown) {
    return this.bookings.create(actor, body);
  }

  @Need('customs.edit')
  @Patch(':id')
  update(@CurrentActor() actor: Actor, @Param('id') id: string, @Body() body: unknown) {
    return this.bookings.update(actor, id, body);
  }

  @Need('customs.edit')
  @Post(':id/action')
  @HttpCode(200)
  act(@CurrentActor() actor: Actor, @Param('id') id: string, @Body() body: unknown) {
    return this.bookings.act(actor, id, body);
  }

  @Need('customs.view', 'expense.edit')
  @Post(':id/bill')
  @HttpCode(200)
  bill(@CurrentActor() actor: Actor, @Param('id') id: string, @Body() body: unknown) {
    return this.bookings.bill(actor, id, body);
  }
}
