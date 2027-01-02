import { Body, Controller, Get, HttpCode, Injectable, Param, Patch, Post, Query } from '@nestjs/common';
import { day, DOC_OPEN, DOC_STATUSES, DOC_TYPE_KEYS, DOC_TYPES, docListSchema, docSchema, docSendSchema, id as idField, optionalText, type DocType } from '@erp/shared';
import { z } from 'zod';
import { diff, writeAudit, type Actor } from '../audit.js';
import { CurrentActor, Need } from '../auth/auth.guard.js';
import { ownerScope, ownerScopeSql } from '../auth/scope.js';
import { Db, type Tx } from '../db.js';
import { dayOf, toDate } from '../decimal.js';
import { AppError, conflict, fieldError, notFound, parse } from '../errors.js';
import { Prisma } from '../generated/prisma/client.js';
import { historyOf, lockShipment, pageQuery, todayOf, todayQuery } from './common.js';
import { lcTodo } from './credits.js';
import { addDocs, patchLogistics, usualDocTypes } from './links.js';

// 单证跟踪。规则见 docs/customs.md

const addInput = docListSchema.extend({ name: optionalText(100) });
const listQuery = pageQuery.extend({
  /** OPEN 没办好;LATE 已过期限;SEND 拿到了还没交客户 */
  status: z.enum(['OPEN', 'LATE', 'SEND', ...DOC_STATUSES, 'all']).default('OPEN'),
  type: z.enum(DOC_TYPE_KEYS).optional(),
  today: todayQuery,
});
const summaryQuery = z.object({ today: day().optional() });

const shipmentFields = { id: true, code: true, status: true, version: true, customerId: true, customerName: true, date: true, etd: true, shippedOn: true, docsReleasedOn: true, tradeTerm: true, paymentTerm: true } as const;
const full = { shipment: { select: shipmentFields } } as const satisfies Prisma.TradeDocumentInclude;
type Full = Prisma.TradeDocumentGetPayload<{ include: typeof full }>;

/** 期限:自己填的优先,不然从开船日(没有就用出货日)往后数 */
function dueOf(d: { type: string; dueOn: Date | null }, s: { etd: Date | null; shippedOn: Date | null; date: Date }) {
  if (d.dueOn) return dayOf(d.dueOn)!;
  const from = s.etd ?? s.shippedOn ?? s.date;
  return new Date(from.getTime() + DOC_TYPES[d.type as DocType].days * 86_400_000).toISOString().slice(0, 10);
}
/** 跟 dueOf 一样的规则写成 SQL,列表要按期限筛选和排序 */
const dueSql = Prisma.sql`COALESCE(d."dueOn", COALESCE(s.etd, s."shippedOn", s.date) + CASE d.type ${Prisma.join(
  DOC_TYPE_KEYS.map((k) => Prisma.sql`WHEN ${k} THEN ${DOC_TYPES[k].days}::int`),
  ' ',
)} ELSE 0 END)`;
const openSql = Prisma.sql`d.status IN (${Prisma.join([...DOC_OPEN])})`;
const customerTypes = DOC_TYPE_KEYS.filter((k) => DOC_TYPES[k].customer);

const fieldsOf = (d: Full) => ({
  status: d.status,
  name: d.name,
  docNo: d.docNo,
  dueOn: dayOf(d.dueOn),
  gotOn: dayOf(d.gotOn),
  sentOn: dayOf(d.sentOn),
  courier: d.courier,
  trackingNo: d.trackingNo,
  remark: d.remark,
});
const serialize = (d: Full) => ({
  id: d.id,
  type: d.type as DocType,
  version: d.version,
  ...fieldsOf(d),
  due: dueOf(d, d.shipment),
  updatedByName: d.updatedByName,
  updatedAt: d.updatedAt,
});

@Injectable()
export class DocumentsService {
  constructor(private readonly db: Db) {}

  async list(actor: Actor, query: unknown) {
    const { page, pageSize, q, status, type, today } = parse(listQuery, query);
    const on = todayOf(today);
    const text = `%${q.replace(/[\\%_]/g, '\\$&')}%`;
    const where = Prisma.sql`
      FROM "TradeDocument" d
      JOIN "Shipment" s ON s.id = d."shipmentId" AND s.status <> 'VOID'
      JOIN "Customer" c ON c.id = s."customerId" JOIN "User" o ON o.id = c."ownerId"
      WHERE ${ownerScopeSql(actor, 'customer', Prisma.sql`o`)}
        AND ${
          status === 'all'
            ? Prisma.sql`true`
            : status === 'OPEN'
              ? openSql
              : status === 'LATE'
                ? Prisma.sql`${openSql} AND ${dueSql} < ${on}::date`
                : status === 'SEND'
                  ? Prisma.sql`d.status = 'GOT' AND d.type IN (${Prisma.join(customerTypes)})`
                  : Prisma.sql`d.status = ${status}`
        }
        ${type ? Prisma.sql`AND d.type = ${type}` : Prisma.empty}
        ${q ? Prisma.sql`AND (s.code ILIKE ${text} OR s."customerName" ILIKE ${text} OR d."docNo" ILIKE ${text} OR d.name ILIKE ${text} OR s."blNo" ILIKE ${text})` : Prisma.empty}`;
    const [ids, [count]] = await Promise.all([
      this.db.$queryRaw<{ id: string }[]>`SELECT d.id ${where} ORDER BY ${dueSql}, s.code, d.id LIMIT ${pageSize} OFFSET ${(page - 1) * pageSize}`,
      this.db.$queryRaw<{ n: number }[]>`SELECT count(*)::int AS n ${where}`,
    ]);
    const rows = await this.db.tradeDocument.findMany({ where: { id: { in: ids.map((r) => r.id) } }, include: full });
    return {
      items: ids.flatMap(({ id }) => {
        const d = rows.find((r) => r.id === id);
        return d ? [{ ...serialize(d), shipmentId: d.shipmentId, shipmentCode: d.shipment.code, customerName: d.shipment.customerName, etd: dayOf(d.shipment.etd) }] : [];
      }),
      total: count?.n ?? 0,
    };
  }

  /** 首页提醒:过期没办好的单证、快截止的订舱 */
  async summary(actor: Actor, query: unknown) {
    const on = todayOf(parse(summaryQuery, query).today);
    const until = new Date(Date.parse(`${on}T00:00:00Z`) + 4 * 86_400_000).toISOString().slice(0, 10);
    const [row] = await this.db.$queryRaw<{ late: number; send: number; cutoff: number; declare: number; lcShip: number; lcPresent: number; lcPay: number }[]>`
      WITH mine AS (
        SELECT s.* FROM "Shipment" s JOIN "Customer" c ON c.id = s."customerId" JOIN "User" o ON o.id = c."ownerId"
        WHERE s.status <> 'VOID' AND ${ownerScopeSql(actor, 'customer', Prisma.sql`o`)}
      ), c AS (
        SELECT c.* FROM "LetterOfCredit" c JOIN "Customer" b ON b.id = c."customerId" JOIN "User" o ON o.id = b."ownerId"
        WHERE c.status IN ('ACTIVE', 'CLOSED') AND ${ownerScopeSql(actor, 'customer', Prisma.sql`o`)}
      )
      SELECT
        (SELECT count(*)::int FROM c WHERE ${lcTodo.ship(on)}) AS "lcShip",
        (SELECT count(*)::int FROM c WHERE ${lcTodo.present()}) AS "lcPresent",
        (SELECT count(*)::int FROM c WHERE ${lcTodo.pay(on)}) AS "lcPay",
        (SELECT count(*)::int FROM "TradeDocument" d JOIN mine s ON s.id = d."shipmentId" WHERE ${openSql} AND ${dueSql} < ${on}::date) AS late,
        (SELECT count(*)::int FROM "TradeDocument" d JOIN mine s ON s.id = d."shipmentId" WHERE d.status = 'GOT' AND d.type IN (${Prisma.join(customerTypes)})) AS send,
        (SELECT count(*)::int FROM "Booking" b JOIN mine s ON s.id = b."shipmentId" WHERE b.status <> 'VOID' AND s.status <> 'SHIPPED'
          AND (b."docCutoff" >= ${on} AND b."docCutoff" < ${until} OR b."cyCutoff" >= ${on} AND b."cyCutoff" < ${until} OR b."customsCutoff" >= ${on} AND b."customsCutoff" < ${until})) AS cutoff,
        (SELECT count(*)::int FROM mine s WHERE s.status = 'SHIPPED' AND s."customsNo" = '' AND EXISTS (SELECT 1 FROM "TradeDocument" d WHERE d."shipmentId" = s.id AND d.type = 'CUSTOMS' AND d.status IN ('TODO', 'DOING'))) AS declare`;
    return row!;
  }

  async shipment(actor: Actor, shipmentId: string) {
    if (!idField().safeParse(shipmentId).success) throw notFound();
    const s = await this.db.shipment.findFirst({ where: { id: shipmentId, customer: ownerScope(actor, 'customer') }, select: { ...shipmentFields, tradeDocuments: { include: full } } });
    if (!s) throw notFound();
    const items = s.tradeDocuments.map(serialize).sort((a, b) => a.due.localeCompare(b.due) || DOC_TYPE_KEYS.indexOf(a.type) - DOC_TYPE_KEYS.indexOf(b.type));
    return {
      shipmentId: s.id,
      shipmentCode: s.code,
      shipmentStatus: s.status,
      docsReleasedOn: dayOf(s.docsReleasedOn),
      items,
      /** 还没有的单证种类里,这票货可能要的 */
      suggested: items.length ? [] : await usualDocTypes(this.db, s),
    };
  }

  async add(actor: Actor, shipmentId: string, body: unknown) {
    const { types, name } = parse(addInput, body);
    if (types.includes('OTHER') && !name) throw fieldError('name', 'required');
    await this.db.$transaction(async (tx) => {
      const shipment = await lockShipment(tx, actor, shipmentId);
      if (shipment.status === 'VOID') throw new AppError(422, 'salesStatus');
      const has = await tx.tradeDocument.findMany({ where: { shipmentId }, select: { type: true, name: true } });
      // 已经有的跳过,重复点也不会多出来
      const fresh = [...new Set(types)].filter((t) => !has.some((h) => h.type === t && (t !== 'OTHER' || h.name === name)));
      if (fresh.length) await addDocs(tx, actor, shipment, fresh, name);
    });
    return this.shipment(actor, shipmentId);
  }

  async update(actor: Actor, id: string, body: unknown) {
    const { version, ...input } = parse(docSchema, body);
    return this.db.$transaction(async (tx) => {
      const { shipment, docs } = await this.lock(tx, actor, [id]);
      const doc = docs[0]!;
      if (version !== doc.version) throw conflict();
      if (doc.type === 'OTHER' && !input.name) throw fieldError('name', 'required');
      const changes = diff(fieldsOf(doc), input);
      if (Object.keys(changes).length === 0) return serialize(doc);
      const { dueOn, gotOn, sentOn, ...rest } = input;
      await this.bump(tx, doc, actor, { ...rest, dueOn: dueOn ? toDate(dueOn) : null, gotOn: gotOn ? toDate(gotOn) : null, sentOn: sentOn ? toDate(sentOn) : null });
      await this.audit(tx, actor, doc, changes);
      await this.release(tx, actor, shipment.id);
      return serialize(await this.find(tx, actor, id));
    });
  }

  /** 一次把几份单证交给客户,记同一个快递单号 */
  async send(actor: Actor, shipmentId: string, body: unknown) {
    const { items, sentOn, courier, trackingNo } = parse(docSendSchema, body);
    await this.db.$transaction(async (tx) => {
      const { shipment, docs } = await this.lock(tx, actor, items.map((i) => i.id), shipmentId);
      for (const { id, version } of items) {
        const doc = docs.find((d) => d.id === id);
        if (!doc) throw notFound();
        if (doc.version !== version) throw conflict();
        if (doc.status === 'SKIP') throw new AppError(422, 'salesStatus');
        const next = { status: 'SENT', sentOn, gotOn: dayOf(doc.gotOn) ?? sentOn, courier, trackingNo };
        await this.bump(tx, doc, actor, { ...next, sentOn: toDate(sentOn), gotOn: toDate(next.gotOn) });
        await this.audit(tx, actor, doc, diff(fieldsOf(doc), next));
      }
      await this.release(tx, actor, shipment.id);
    });
    return this.shipment(actor, shipmentId);
  }

  async history(actor: Actor, shipmentId: string) {
    if (!idField().safeParse(shipmentId).success) throw notFound();
    if (!(await this.db.shipment.count({ where: { id: shipmentId, customer: ownerScope(actor, 'customer') } }))) throw notFound();
    return historyOf(this.db, 'trade-documents', shipmentId);
  }

  // ───────────── 内部 ─────────────

  /** 该交给客户的都交了,就在发货单上记交单日期。已经填过的不动 */
  private async release(tx: Tx, actor: Actor, shipmentId: string) {
    const docs = await tx.tradeDocument.findMany({ where: { shipmentId, type: { in: customerTypes }, status: { not: 'SKIP' } }, select: { status: true, sentOn: true } });
    const shipment = await tx.shipment.findUniqueOrThrow({ where: { id: shipmentId } });
    if (shipment.status !== 'SHIPPED' || shipment.docsReleasedOn || docs.length === 0 || docs.some((d) => d.status !== 'SENT')) return;
    await patchLogistics(tx, actor, shipment, { docsReleasedOn: docs.map((d) => dayOf(d.sentOn)!).sort().at(-1)! });
  }

  private async find(client: Db | Tx, actor: Actor, id: string): Promise<Full> {
    if (!idField().safeParse(id).success) throw notFound();
    const row = await client.tradeDocument.findFirst({ where: { id, shipment: { customer: ownerScope(actor, 'customer') } }, include: full });
    if (!row) throw notFound();
    return row;
  }
  private async lock(tx: Tx, actor: Actor, ids: string[], shipmentId?: string) {
    const first = await this.find(tx, actor, ids[0]!);
    if (shipmentId && first.shipmentId !== shipmentId) throw notFound();
    const shipment = await lockShipment(tx, actor, first.shipmentId);
    if (shipment.status === 'VOID') throw new AppError(422, 'salesStatus');
    return { shipment, docs: await tx.tradeDocument.findMany({ where: { id: { in: ids }, shipmentId: shipment.id }, include: full }) };
  }
  private async bump(tx: Tx, d: Full, actor: Actor, data: Prisma.TradeDocumentUncheckedUpdateManyInput) {
    const { count } = await tx.tradeDocument.updateMany({ where: { id: d.id, version: d.version }, data: { ...data, updatedByName: actor.name, version: { increment: 1 } } });
    if (count === 0) throw conflict();
  }
  private async audit(tx: Tx, actor: Actor, d: Full, changes: ReturnType<typeof diff>) {
    await writeAudit(tx, actor, {
      entity: 'trade-documents',
      entityId: d.shipmentId,
      label: `${d.shipment.code} ${d.shipment.customerName}`,
      action: 'UPDATE',
      changes: { docType: [null, d.type === 'OTHER' ? d.name : d.type], ...Object.fromEntries(Object.entries(changes).map(([k, v]) => [k === 'status' ? 'docStatus' : k, v])) },
    });
  }
}

@Controller('trade-documents')
export class DocumentsController {
  constructor(private readonly documents: DocumentsService) {}

  @Need('customs.view')
  @Get()
  list(@CurrentActor() actor: Actor, @Query() query: unknown) {
    return this.documents.list(actor, query);
  }

  @Need('customs.view')
  @Get('summary')
  summary(@CurrentActor() actor: Actor, @Query() query: unknown) {
    return this.documents.summary(actor, query);
  }

  @Need('customs.view')
  @Get('shipments/:id')
  shipment(@CurrentActor() actor: Actor, @Param('id') id: string) {
    return this.documents.shipment(actor, id);
  }

  @Need('customs.view')
  @Get('shipments/:id/history')
  history(@CurrentActor() actor: Actor, @Param('id') id: string) {
    return this.documents.history(actor, id);
  }

  @Need('customs.edit')
  @Post('shipments/:id')
  @HttpCode(200)
  add(@CurrentActor() actor: Actor, @Param('id') id: string, @Body() body: unknown) {
    return this.documents.add(actor, id, body);
  }

  @Need('customs.edit')
  @Post('shipments/:id/send')
  @HttpCode(200)
  send(@CurrentActor() actor: Actor, @Param('id') id: string, @Body() body: unknown) {
    return this.documents.send(actor, id, body);
  }

  @Need('customs.edit')
  @Patch(':id')
  update(@CurrentActor() actor: Actor, @Param('id') id: string, @Body() body: unknown) {
    return this.documents.update(actor, id, body);
  }
}
