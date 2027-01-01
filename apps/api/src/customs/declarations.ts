import { Body, Controller, Get, HttpCode, Injectable, Param, Patch, Post, Query } from '@nestjs/common';
import {
  DECLARATION_ACTIONS,
  DECLARATION_STATUSES,
  DEFAULT_TRADE_MODE,
  day,
  declarationSchema,
  declareSchema,
  fitsAmount,
  hasScale,
  id as idField,
  optionalText,
  releaseSchema,
  share,
  type DeclarationInput,
} from '@erp/shared';
import { z } from 'zod';
import { diff, writeAudit, type Actor, type Changes } from '../audit.js';
import { CurrentActor, Need } from '../auth/auth.guard.js';
import { ownerScope } from '../auth/scope.js';
import { Db, type Tx } from '../db.js';
import { D, dayOf, sum, toDate } from '../decimal.js';
import { AppError, conflict, fieldError, isUniqueViolation, notFound, parse } from '../errors.js';
import type { Prisma } from '../generated/prisma/client.js';
import { nextCode } from '../numbering.js';
import { findRate } from '../rates.js';
import { findRates, historyOf, like, lockRefunds, lockShipment, optionQuery, pageQuery } from './common.js';
import { patchLogistics } from './links.js';

// 报关单。规则见 docs/customs.md

const newIdInput = z.object({ id: idField() });
const versionInput = z.object({ version: z.number().int().min(1) });
const actionInput = versionInput.extend({ action: z.enum(DECLARATION_ACTIONS), note: optionalText(500) });
const listQuery = pageQuery.extend({
  status: z.enum([...DECLARATION_STATUSES, 'all']).optional(),
  refundable: z.enum(['true', 'false']).optional(),
  from: day().optional(),
  to: day().optional(),
});

const full = {
  lines: { orderBy: { position: 'asc' } },
  supplier: { select: { code: true, name: true } },
  shipment: { select: { code: true, status: true, version: true, charges: true, vessel: true, blNo: true, containerNo: true, bookingNo: true, currencyCode: true } },
} as const satisfies Prisma.CustomsDeclarationInclude;
type Full = Prisma.CustomsDeclarationGetPayload<{ include: typeof full }>;
type Shipment = Awaited<ReturnType<typeof lockShipment>>;

const contentOf = (d: Full): DeclarationInput => ({
  shipmentId: d.shipmentId,
  supplierId: d.supplierId,
  broker: d.broker,
  tradeMode: d.tradeMode,
  refundable: d.refundable,
  refundNote: d.refundNote,
  tradeTerm: d.tradeTerm as DeclarationInput['tradeTerm'],
  exitPort: d.exitPort,
  packageKind: d.packageKind,
  freight: d.freight.toFixed(),
  insurance: d.insurance.toFixed(),
  remark: d.remark,
  lines: d.lines.map((l) => ({
    id: l.id,
    shipmentLineId: l.shipmentLineId,
    hsCode: l.hsCode,
    nameZh: l.nameZh,
    elements: l.elements,
    quantity: l.quantity.toFixed(),
    quantity1: l.quantity1?.toFixed() ?? null,
    unit1: l.unit1,
    quantity2: l.quantity2?.toFixed() ?? null,
    unit2: l.unit2,
    sourcePlace: l.sourcePlace,
  })),
});
const describe = ({ shipmentId: _, supplierId: __, lines, ...head }: DeclarationInput) => ({
  ...head,
  declarationLines: lines.map((l) => [l.hsCode, l.nameZh, l.quantity, l.quantity1 && `${l.quantity1} ${l.unit1}`, l.quantity2 && `${l.quantity2} ${l.unit2}`, l.elements, l.sourcePlace].filter(Boolean).join(' / ')),
});

/** 发货单每一行的报关金额:扣掉按比例分摊的折扣 */
function netAmounts(shipment: { discount: D; goodsAmount: D; currencyDecimals: number; lines: { id: string; amount: D }[] }) {
  const net = D.max(new D(shipment.goodsAmount).minus(shipment.discount), 0);
  const parts = share(net.toFixed(), shipment.lines.map((l) => l.amount.toFixed()), shipment.currencyDecimals);
  return new Map(shipment.lines.map((l, i) => [l.id, new D(parts[i]!)]));
}

@Injectable()
export class DeclarationsService {
  constructor(private readonly db: Db) {}

  async list(actor: Actor, query: unknown, take?: number) {
    const { page, pageSize, q, status, refundable, from, to } = parse(listQuery, query);
    const where: Prisma.CustomsDeclarationWhereInput = {
      shipment: { customer: ownerScope(actor, 'customer') },
      status: status === 'all' ? undefined : (status ?? { not: 'VOID' }),
      refundable: refundable === undefined ? undefined : refundable === 'true',
      exportedOn: from || to ? { ...(from && { gte: toDate(from) }), ...(to && { lte: toDate(to) }) } : undefined,
      OR: q
        ? [
            { code: like(q) },
            { declarationNo: like(q) },
            { shipmentCode: like(q) },
            { customerName: like(q) },
            { broker: like(q) },
            { lines: { some: { OR: [{ hsCode: like(q) }, { nameZh: like(q) }, { productCode: like(q) }, { orderCode: like(q) }] } } },
          ]
        : undefined,
    };
    const [rows, total] = await Promise.all([
      this.db.customsDeclaration.findMany({ where, include: full, orderBy: [{ createdAt: 'desc' }, { code: 'desc' }], skip: take ? 0 : (page - 1) * pageSize, take: take ?? pageSize }),
      take ? 0 : this.db.customsDeclaration.count({ where }),
    ]);
    return {
      items: rows.map((d) => ({
        id: d.id,
        code: d.code,
        status: d.status,
        shipmentCode: d.shipmentCode,
        customerName: d.customerName,
        destinationCountry: d.destinationCountry,
        declarationNo: d.declarationNo,
        broker: d.broker,
        tradeMode: d.tradeMode,
        refundable: d.refundable,
        declaredOn: dayOf(d.declaredOn),
        exportedOn: dayOf(d.exportedOn),
        currencyCode: d.currencyCode,
        baseCurrencyCode: d.baseCurrencyCode,
        total: d.total.toFixed(),
        fob: d.fob.toFixed(),
        rate: d.rate?.toFixed() ?? null,
        fobBase: d.fobBase?.toFixed() ?? null,
        goods: d.lines.slice(0, 2).map((l) => `${l.hsCode} ${l.nameZh}`),
        lineCount: d.lines.length,
      })),
      total,
    };
  }

  async get(actor: Actor, id: string) {
    return this.serialize(this.db, await this.find(this.db, actor, id));
  }

  async history(actor: Actor, id: string) {
    await this.find(this.db, actor, id);
    return historyOf(this.db, 'declarations', id);
  }

  /** 已通知仓库或已出货,还有没报关的数量 */
  async shipments(actor: Actor, query: unknown) {
    const { q, id } = parse(optionQuery, query);
    const rows = await this.db.shipment.findMany({
      where: {
        customer: ownerScope(actor, 'customer'),
        ...(id ? { id } : { status: { in: ['READY', 'SHIPPED'] }, OR: [{ code: like(q) }, { customerName: like(q) }, { bookingNo: like(q) }] }),
      },
      select: { id: true, code: true, customerName: true, status: true, date: true, declarations: { where: { status: { not: 'VOID' } }, select: { code: true } } },
      orderBy: { code: 'desc' },
      take: 30,
    });
    return rows.map((s) => ({ id: s.id, code: s.code, customerName: s.customerName, active: ['READY', 'SHIPPED'].includes(s.status), date: dayOf(s.date), declarations: s.declarations.map((d) => d.code) }));
  }

  /** 新建时带出来的内容:还没报关的货,加上同一个产品上次报关用的编码、品名和申报要素 */
  async start(actor: Actor, shipmentId: string) {
    if (!idField().safeParse(shipmentId).success) throw notFound();
    const s = await this.db.shipment.findFirst({
      where: { id: shipmentId, customer: ownerScope(actor, 'customer') },
      include: { lines: { orderBy: { position: 'asc' }, include: { product: { select: { hsCode: true, unit: { select: { nameZh: true } } } } } } },
    });
    if (!s) throw notFound();
    const used = await this.used(this.db, s.lines.map((l) => l.id));
    const last = await this.db.declarationLine.findMany({
      where: { productId: { in: s.lines.map((l) => l.productId) }, declaration: { status: { not: 'VOID' } } },
      orderBy: { declaration: { createdAt: 'desc' } },
      distinct: ['productId'],
    });
    const before = await this.db.customsDeclaration.findFirst({
      where: { shipment: { customer: ownerScope(actor, 'customer') }, status: { not: 'VOID' } },
      orderBy: { createdAt: 'desc' },
      select: { supplierId: true, broker: true, exitPort: true, packageKind: true, supplier: { select: { active: true } } },
    });
    const codes = s.lines.map((l) => last.find((x) => x.productId === l.productId)?.hsCode || l.hsCode || l.product.hsCode);
    const today = new Date().toISOString().slice(0, 10);
    const rates = await findRates(this.db, codes.map((hsCode) => ({ hsCode, on: today })));
    return {
      shipment: { id: s.id, code: s.code, customerName: s.customerName, currencyCode: s.currencyCode, charges: s.charges, active: ['READY', 'SHIPPED'].includes(s.status) },
      tradeMode: DEFAULT_TRADE_MODE,
      tradeTerm: s.tradeTerm,
      supplierId: before?.supplier?.active ? before.supplierId : null,
      broker: before?.supplierId && !before.supplier?.active ? '' : (before?.broker ?? ''),
      exitPort: s.loadingPort,
      packageKind: before?.packageKind ?? '',
      lines: s.lines.map((l, i) => {
        const old = last.find((x) => x.productId === l.productId);
        const left = new D(l.quantity).minus(used.get(l.id)?.quantity ?? 0);
        const unit1 = old?.unit1 || rates[i]?.unit1 || '';
        const unit2 = old?.unit2 || rates[i]?.unit2 || '';
        // 法定单位是千克就带净重,和销售单位一样就带数量。分两次报的净重按比例
        const legal = (unit: string) =>
          unit === '千克' && l.netWeight ? new D(l.netWeight).times(left).div(l.quantity).toDecimalPlaces(4).toFixed() : unit !== '' && unit === l.product.unit.nameZh ? left.toFixed() : null;
        return {
          shipmentLineId: l.id,
          orderCode: l.orderCode,
          productCode: l.productCode,
          productName: l.nameZh,
          spec: l.spec,
          unitCode: l.unitCode,
          available: left.toFixed(),
          hsCode: /^\d{8,13}$/.test(codes[i]!) ? codes[i]! : codes[i]!.replace(/\D/g, ''),
          nameZh: old?.nameZh || l.nameZh,
          elements: old?.elements || rates[i]?.elements || '',
          quantity1: legal(unit1),
          unit1,
          quantity2: legal(unit2),
          unit2,
          sourcePlace: old?.sourcePlace ?? '',
          refundRate: rates[i]?.refundRate ?? null,
        };
      }),
    };
  }

  async create(actor: Actor, body: unknown) {
    const { id } = parse(newIdInput, body);
    const input = parse(declarationSchema, body);
    const existing = async () => {
      const row = await this.db.customsDeclaration.findUnique({ where: { id }, include: full });
      if (row && row.createdById !== actor.id) throw conflict();
      return row && this.serialize(this.db, row);
    };
    const created = await existing();
    if (created) return created;
    try {
      return await this.db.$transaction(async (tx) => {
        const shipment = await lockShipment(tx, actor, input.shipmentId).catch((e: unknown) => {
          throw e instanceof AppError && e.status === 404 ? fieldError('shipmentId', 'reference') : e;
        });
        if (!['READY', 'SHIPPED'].includes(shipment.status)) throw fieldError('shipmentId', 'declareNotReady');
        const { lines, ...head } = await this.resolve(tx, shipment, id, input, null);
        const code = await nextCode(tx, 'CD', dayOf(shipment.date)!);
        // 报关要写统一社会信用代码,发货单上没有抄
        const { taxNo } = await tx.company.findUniqueOrThrow({ where: { id: 1 }, select: { taxNo: true } });
        await tx.customsDeclaration.create({
          data: {
            ...head,
            id,
            code,
            shipmentCode: shipment.code,
            customerName: shipment.customerName,
            destinationCountry: shipment.customerCountry,
            destinationPort: shipment.destinationPort,
            loadingPort: shipment.loadingPort,
            seller: { ...(shipment.seller as object), taxNo },
            currencyCode: shipment.currencyCode,
            currencyDecimals: shipment.currencyDecimals,
            baseCurrencyCode: shipment.baseCurrencyCode,
            createdById: actor.id,
            createdByName: actor.name,
          },
        });
        await tx.declarationLine.createMany({ data: lines });
        const row = await this.find(tx, actor, id);
        await this.audit(tx, actor, row, 'CREATE', diff(null, { shipment: shipment.code, ...describe(input) }));
        return this.serialize(tx, row);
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
      const { shipment, doc } = await this.lock(tx, actor, id);
      if (version !== doc.version) throw conflict();
      if (doc.status !== 'DRAFT') throw new AppError(422, 'salesStatus');
      const before = contentOf(doc);
      const input = parse(declarationSchema, { ...before, ...(body as object) });
      if (input.shipmentId !== doc.shipmentId) throw fieldError('shipmentId', 'immutable');
      const { lines, ...head } = await this.resolve(tx, shipment, id, input, before);
      const changes = diff(describe(before), describe(input));
      if (Object.keys(changes).length === 0 && input.supplierId === before.supplierId) return this.serialize(tx, doc);
      await this.bump(tx, doc, head);
      await tx.declarationLine.deleteMany({ where: { declarationId: id } });
      await tx.declarationLine.createMany({ data: lines });
      const row = await this.find(tx, actor, id);
      await this.audit(tx, actor, row, 'UPDATE', changes);
      return this.serialize(tx, row);
    });
  }

  async act(actor: Actor, id: string, body: unknown) {
    const { version, action, note } = parse(actionInput, body);
    const input = action === 'DECLARE' ? parse(declareSchema, body) : action === 'RELEASE' ? parse(releaseSchema, body) : null;
    return this.db.$transaction(async (tx) => {
      const { shipment, doc } = await this.lock(tx, actor, id);
      if (version !== doc.version) throw conflict();
      const from = { DECLARE: ['DRAFT', 'DECLARED'], RELEASE: ['DRAFT', 'DECLARED'], REOPEN: ['DECLARED', 'RELEASED'], VOID: ['DRAFT'] }[action];
      if (!from.includes(doc.status)) throw new AppError(422, 'salesStatus');
      if (input && (await tx.customsDeclaration.findFirst({ where: { declarationNo: input.declarationNo, status: { not: 'VOID' }, id: { not: id } } }))) {
        throw fieldError('declarationNo', 'duplicate');
      }
      const changes: Changes = {};
      if (input) {
        changes.declarationNo = [doc.declarationNo || null, input.declarationNo];
        changes.declaredOn = [dayOf(doc.declaredOn), input.declaredOn];
      }
      if (action === 'DECLARE') {
        await this.bump(tx, doc, { status: 'DECLARED', statusNote: '', declarationNo: input!.declarationNo, declaredOn: toDate(input!.declaredOn) });
      } else if (action === 'RELEASE') {
        const { exportedOn, rate: typed } = input as z.output<typeof releaseSchema>;
        if (!['READY', 'SHIPPED'].includes(shipment.status)) throw new AppError(422, 'declareNotReady');
        const { baseCurrency } = await tx.company.findUniqueOrThrow({ where: { id: 1 }, include: { baseCurrency: true } });
        const rate = doc.currencyCode === doc.baseCurrencyCode ? '1' : (typed ?? (await findRate(tx, doc.currencyCode, doc.baseCurrencyCode, exportedOn)).rate);
        if (rate === null) throw fieldError('rate', 'rateMissing');
        const fobBase = new D(doc.fob).times(rate).toDecimalPlaces(baseCurrency.decimals);
        if (!fitsAmount(fobBase.toFixed())) throw new AppError(422, 'salesTooLarge');
        const parts = share(fobBase.toFixed(), doc.lines.map((l) => l.fob.toFixed()), baseCurrency.decimals);
        // 放行后明细就锁住了,先写折算金额
        for (const [i, l] of doc.lines.entries()) await tx.declarationLine.update({ where: { id: l.id }, data: { fobBase: parts[i]! } });
        await this.bump(tx, doc, {
          status: 'RELEASED',
          statusNote: '',
          declarationNo: input!.declarationNo,
          declaredOn: toDate(input!.declaredOn),
          exportedOn: toDate(exportedOn),
          rate,
          fobBase,
        });
        changes.exportedOn = [null, exportedOn];
        changes.rate = [null, rate];
      } else {
        if (!note) throw fieldError('note', 'required');
        if (action === 'REOPEN') {
          await lockRefunds(tx);
          const claim = await tx.refundClaim.findFirst({ where: { status: { not: 'VOID' }, lines: { some: { declarationId: id } } }, select: { id: true } });
          if (claim) throw new AppError(422, 'declarationClaimed');
          await this.bump(tx, doc, { status: 'DRAFT', statusNote: note, exportedOn: null, rate: null, fobBase: null });
          await tx.declarationLine.updateMany({ where: { declarationId: id }, data: { fobBase: null } });
        } else await this.bump(tx, doc, { status: 'VOID', statusNote: note });
      }
      await this.writeNumbers(tx, actor, shipment);
      const row = await this.find(tx, actor, id);
      await this.audit(tx, actor, row, action === 'DECLARE' ? 'DECLARED' : action === 'RELEASE' ? 'RELEASED' : action, { ...diffOnly(changes), ...(note && { note: [null, note] }) });
      return this.serialize(tx, row);
    });
  }

  // ───────────── 内部 ─────────────

  /** 发货单上的报关单号由报关单带过去 */
  private async writeNumbers(tx: Tx, actor: Actor, shipment: Shipment) {
    const rows = await tx.customsDeclaration.findMany({ where: { shipmentId: shipment.id, status: { in: ['DECLARED', 'RELEASED'] } }, orderBy: { code: 'asc' }, select: { declarationNo: true } });
    await patchLogistics(tx, actor, shipment, { customsNo: rows.map((r) => r.declarationNo).join(' ').slice(0, 100).trim() });
  }

  /** 别的报关单已经报了多少 */
  private async used(client: Db | Tx, shipmentLineIds: string[], except?: string) {
    const rows = await client.declarationLine.groupBy({
      by: ['shipmentLineId'],
      where: { shipmentLineId: { in: shipmentLineIds }, declaration: { status: { not: 'VOID' }, ...(except && { id: { not: except } }) } },
      _sum: { quantity: true, amount: true },
    });
    return new Map(rows.map((r) => [r.shipmentLineId, { quantity: new D(r._sum.quantity ?? 0), amount: new D(r._sum.amount ?? 0) }]));
  }

  private async resolve(tx: Tx, shipment: Shipment, id: string, input: DeclarationInput, before: DeclarationInput | null) {
    const supplier = input.supplierId ? await tx.supplier.findUnique({ where: { id: input.supplierId }, select: { name: true, active: true } }) : null;
    if (input.supplierId && !supplier) throw fieldError('supplierId', 'reference');
    if (supplier && !supplier.active && before?.supplierId !== input.supplierId) throw fieldError('supplierId', 'referenceInactive');
    for (const field of ['freight', 'insurance'] as const) if (!hasScale(input[field], shipment.currencyDecimals)) throw fieldError(field, 'scale');

    const used = await this.used(tx, shipment.lines.map((l) => l.id), id);
    const net = netAmounts(shipment);
    const lines = input.lines.map((l, i) => {
      const source = shipment.lines.find((s) => s.id === l.shipmentLineId);
      if (!source) throw fieldError(`lines.${i}.shipmentLineId`, 'reference');
      const other = used.get(source.id) ?? { quantity: new D(0), amount: new D(0) };
      const left = new D(source.quantity).minus(other.quantity);
      if (left.lt(l.quantity)) throw fieldError(`lines.${i}.quantity`, 'overShipment');
      // 分几次报的,最后一次拿余数,加起来和发货单一样
      const all = net.get(source.id)!;
      const ratio = new D(l.quantity).div(source.quantity);
      const rest = D.max(all.minus(other.amount), 0);
      const amount = left.equals(l.quantity) ? rest : D.min(all.times(ratio).toDecimalPlaces(shipment.currencyDecimals), rest);
      const part = (v: D | null) => (v === null ? null : new D(v).times(ratio).toDecimalPlaces(4));
      return {
        ...l,
        declarationId: id,
        position: i + 1,
        salesLineId: source.salesLineId,
        orderCode: source.orderCode,
        productId: source.productId,
        productCode: source.productCode,
        nameEn: source.nameEn,
        spec: source.spec,
        unitCode: source.unitCode,
        unitPrice: new D(amount).div(l.quantity).toDecimalPlaces(6),
        amount,
        cartons: source.cartons === null ? null : ratio.equals(1) ? source.cartons : new D(source.cartons).times(ratio).ceil().toNumber(),
        netWeight: part(source.netWeight),
        grossWeight: part(source.grossWeight),
      };
    });
    const total = sum(lines.map((l) => l.amount));
    const fob = total.minus(input.freight).minus(input.insurance);
    if (fob.isNegative()) throw fieldError('freight', 'fobNegative');
    const parts = share(fob.toFixed(), lines.map((l) => l.amount.toFixed()), shipment.currencyDecimals);
    const { lines: _, ...head } = input;
    return { ...head, broker: supplier?.name ?? input.broker, total, fob, lines: lines.map((l, i) => ({ ...l, fob: parts[i]! })) };
  }

  private async serialize(client: Db | Tx, d: Full) {
    const on = dayOf(d.exportedOn) ?? dayOf(d.declaredOn) ?? new Date().toISOString().slice(0, 10);
    const rates = await findRates(client, d.lines.map((l) => ({ hsCode: l.hsCode, on })));
    const { lines: _, ...head } = contentOf(d);
    return {
      id: d.id,
      code: d.code,
      status: d.status,
      version: d.version,
      statusNote: d.statusNote,
      createdByName: d.createdByName,
      createdAt: d.createdAt,
      ...head,
      shipmentCode: d.shipmentCode,
      shipmentStatus: d.shipment.status,
      charges: d.shipment.charges,
      vessel: d.shipment.vessel,
      blNo: d.shipment.blNo,
      containerNo: d.shipment.containerNo,
      customerName: d.customerName,
      destinationCountry: d.destinationCountry,
      destinationPort: d.destinationPort,
      loadingPort: d.loadingPort,
      seller: d.seller,
      declarationNo: d.declarationNo,
      declaredOn: dayOf(d.declaredOn),
      exportedOn: dayOf(d.exportedOn),
      currencyCode: d.currencyCode,
      baseCurrencyCode: d.baseCurrencyCode,
      total: d.total.toFixed(),
      fob: d.fob.toFixed(),
      rate: d.rate?.toFixed() ?? null,
      fobBase: d.fobBase?.toFixed() ?? null,
      totals: {
        cartons: String(d.lines.reduce((n, l) => n + (l.cartons ?? 0), 0)),
        netWeight: sum(d.lines.map((l) => new D(l.netWeight ?? 0))).toFixed(),
        grossWeight: sum(d.lines.map((l) => new D(l.grossWeight ?? 0))).toFixed(),
      },
      lines: d.lines.map((l, i) => ({
        ...contentOf(d).lines[i]!,
        orderCode: l.orderCode,
        productCode: l.productCode,
        nameEn: l.nameEn,
        spec: l.spec,
        unitCode: l.unitCode,
        unitPrice: l.unitPrice.toFixed(),
        amount: l.amount.toFixed(),
        fob: l.fob.toFixed(),
        fobBase: l.fobBase?.toFixed() ?? null,
        cartons: l.cartons,
        netWeight: l.netWeight?.toFixed() ?? null,
        grossWeight: l.grossWeight?.toFixed() ?? null,
        vatRate: rates[i]?.vatRate ?? null,
        refundRate: rates[i]?.refundRate ?? null,
      })),
    };
  }

  private async find(client: Db | Tx, actor: Actor, id: string): Promise<Full> {
    if (!idField().safeParse(id).success) throw notFound();
    const row = await client.customsDeclaration.findFirst({ where: { id, shipment: { customer: ownerScope(actor, 'customer') } }, include: full });
    if (!row) throw notFound();
    return row;
  }
  private async lock(tx: Tx, actor: Actor, id: string) {
    const { shipmentId } = await this.find(tx, actor, id);
    const shipment = await lockShipment(tx, actor, shipmentId);
    await tx.$queryRaw`SELECT id FROM "CustomsDeclaration" WHERE id = ${id}::uuid FOR UPDATE`;
    return { shipment, doc: await this.find(tx, actor, id) };
  }
  private async bump(tx: Tx, d: Full, data: Prisma.CustomsDeclarationUncheckedUpdateManyInput) {
    const { count } = await tx.customsDeclaration.updateMany({ where: { id: d.id, version: d.version }, data: { ...data, version: { increment: 1 } } });
    if (count === 0) throw conflict();
  }
  private audit(tx: Tx, actor: Actor, d: Full, action: string, changes: Changes) {
    return writeAudit(tx, actor, { entity: 'declarations', entityId: d.id, label: `${d.code} ${d.customerName}`, action, changes });
  }
}
const diffOnly = (changes: Changes) => Object.fromEntries(Object.entries(changes).filter(([, [a, b]]) => a !== b));

@Controller('declarations')
export class DeclarationsController {
  constructor(private readonly declarations: DeclarationsService) {}

  @Need('customs.view')
  @Get()
  list(@CurrentActor() actor: Actor, @Query() query: unknown) {
    return this.declarations.list(actor, query);
  }

  @Need('customs.edit')
  @Get('options/shipments')
  shipments(@CurrentActor() actor: Actor, @Query() query: unknown) {
    return this.declarations.shipments(actor, query);
  }

  @Need('customs.edit')
  @Get('start/:shipmentId')
  start(@CurrentActor() actor: Actor, @Param('shipmentId') shipmentId: string) {
    return this.declarations.start(actor, shipmentId);
  }

  @Need('customs.view')
  @Get(':id')
  get(@CurrentActor() actor: Actor, @Param('id') id: string) {
    return this.declarations.get(actor, id);
  }

  @Need('customs.view')
  @Get(':id/history')
  history(@CurrentActor() actor: Actor, @Param('id') id: string) {
    return this.declarations.history(actor, id);
  }

  @Need('customs.edit')
  @Post()
  create(@CurrentActor() actor: Actor, @Body() body: unknown) {
    return this.declarations.create(actor, body);
  }

  @Need('customs.edit')
  @Patch(':id')
  update(@CurrentActor() actor: Actor, @Param('id') id: string, @Body() body: unknown) {
    return this.declarations.update(actor, id, body);
  }

  @Need('customs.edit')
  @Post(':id/action')
  @HttpCode(200)
  act(@CurrentActor() actor: Actor, @Param('id') id: string, @Body() body: unknown) {
    return this.declarations.act(actor, id, body);
  }
}
