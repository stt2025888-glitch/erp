import { Body, Controller, Get, HttpCode, Injectable, Param, Patch, Post, Query } from '@nestjs/common';
import {
  can,
  day,
  id as idField,
  INSPECTION_KINDS,
  INSPECTION_RESULTS,
  INSPECTION_STATUSES,
  inspectionResultSchema,
  inspectionSchema,
  samplingPlan,
  suggestResult,
  text,
  type InspectionInput,
  type InspectionKind,
} from '@erp/shared';
import { z } from 'zod';
import { diff, toAuditEntry, writeAudit, type Actor, type Changes } from '../audit.js';
import { CurrentActor, Need, SignedIn } from '../auth/auth.guard.js';
import { ownerScope } from '../auth/scope.js';
import { Db, type Tx } from '../db.js';
import { addDays, D, dayOf, toDate } from '../decimal.js';
import { AppError, conflict, fieldError, forbidden, isUniqueViolation, notFound, parse } from '../errors.js';
import { Prisma } from '../generated/prisma/client.js';
import { nextCode } from '../numbering.js';
import { judgeBatch } from '../stock/stock.js';

// 验货:来料、生产和出货前,按 AQL 抽样。规则见 docs/inspection.md

const versionInput = z.object({ version: z.number().int().min(1) });
const listQuery = z.object({
  page: z.coerce.number().int().min(1).max(1_000_000).default(1),
  pageSize: z.coerce.number().int().min(1).max(100).default(20),
  q: z.string().trim().max(100).default(''),
  status: z.enum([...INSPECTION_STATUSES, 'all']).optional(),
  kind: z.enum(INSPECTION_KINDS).optional(),
  result: z.enum(INSPECTION_RESULTS).optional(),
  from: day().optional(),
  to: day().optional(),
});
const sourceQuery = z.object({ kind: z.enum(INSPECTION_KINDS), q: z.string().trim().max(100).default(''), id: z.string().max(200).optional() });
/** 已经收进来的货,多久以前的不再列出来 */
const RECENT_DAYS = 180;
const SOURCE = { INCOMING: 'purchaseOrderId', PROCESS: 'productionOrderId', FINAL: 'shipmentId' } as const satisfies Record<InspectionKind, string>;
const full = { defects: { orderBy: { position: 'asc' } } } as const satisfies Prisma.InspectionInclude;
type Full = Prisma.InspectionGetPayload<{ include: typeof full }>;
type Check = { name: string; result: string | null; note: string };

interface Source {
  kind: InspectionKind;
  sourceId: string;
  sourceCode: string;
  supplierName: string;
  date: Date;
  productId: string;
  productCode: string;
  nameZh: string;
  nameEn: string;
  spec: string;
  unitCode: string;
  batchNo: string;
  quantity: D;
  /** 货已经在仓库或者等着出了。没到的货是去供应商那里验 */
  here: boolean;
  last: string | null;
}
const keyOf = (s: { sourceId: string; productId: string; batchNo: string }) => [s.sourceId, s.productId, s.batchNo].join('|');

/** 发货单里最近一次验货不合格的产品。仓库不能出 */
export async function failedFinal(client: Db | Tx, shipmentId: string) {
  return client.$queryRaw<{ productId: string; code: string }[]>`
    SELECT "productId", code FROM (
      SELECT DISTINCT ON ("productId") "productId", code, result FROM "Inspection" WHERE "shipmentId" = ${shipmentId}::uuid AND status = 'DONE' ORDER BY "productId", "doneAt" DESC
    ) latest WHERE result = 'FAIL'`;
}

const describe = (r: Full) => ({
  sourceCode: r.sourceCode,
  product: `${r.productCode} ${r.nameZh}`,
  batchNo: r.batchNo,
  lotQuantity: r.lotQuantity.toFixed(),
  date: dayOf(r.date),
  inspector: r.inspector,
  place: r.place,
  sampling: `${r.level} · ${r.aqlMajor} / ${r.aqlMinor} · ${r.sampleSize}`,
  checks: (r.checks as unknown as Check[]).map((c) => [c.name, c.result ?? '–', c.note].filter(Boolean).join(' ')),
  defects: r.defects.map((d) => [`${d.name} × ${d.quantity}`, d.severity, d.note].filter(Boolean).join(' ')),
  remark: r.remark,
});

@Injectable()
export class InspectionService {
  constructor(private readonly db: Db) {}

  async list(query: unknown) {
    const { page, pageSize, q, status, kind, result, from, to } = parse(listQuery, query);
    const contains = { contains: q, mode: 'insensitive' as const };
    const where: Prisma.InspectionWhereInput = {
      ...(status === undefined ? { status: { not: 'VOID' } } : status !== 'all' && { status }),
      kind,
      result,
      ...((from || to) && { date: { ...(from && { gte: toDate(from) }), ...(to && { lte: toDate(to) }) } }),
      ...(q && { OR: [{ code: contains }, { sourceCode: contains }, { supplierName: contains }, { productCode: contains }, { nameZh: contains }, { nameEn: contains }, { batchNo: contains }, { inspector: contains }] }),
    };
    const [rows, total, results, defects] = await Promise.all([
      this.db.inspection.findMany({ where, include: full, orderBy: [{ date: 'desc' }, { code: 'desc' }], skip: (page - 1) * pageSize, take: pageSize }),
      this.db.inspection.count({ where }),
      this.db.inspection.groupBy({ by: ['result'], where: { AND: [where, { status: 'DONE' }] }, _count: true }),
      this.db.inspectionDefect.groupBy({ by: ['name'], where: { inspection: { AND: [where, { status: 'DONE' }] } }, _sum: { quantity: true }, orderBy: [{ _sum: { quantity: 'desc' } }, { name: 'asc' }], take: 5 }),
    ]);
    return {
      items: rows.map((r) => this.brief(r)),
      total,
      results: Object.fromEntries(INSPECTION_RESULTS.map((x) => [x, results.find((r) => r.result === x)?._count ?? 0])),
      defects: defects.map((d) => ({ name: d.name, quantity: d._sum.quantity ?? 0 })),
    };
  }

  /** 一张采购单、生产单或发货单的验货。能看那张单的人就看得到结论 */
  async of(actor: Actor, kind: string, id: string) {
    const allowed = { INCOMING: 'purchase.view', PROCESS: 'production.view', FINAL: 'shipment.view' } as const;
    const found = INSPECTION_KINDS.find((k) => k === kind);
    if (!found || !idField().safeParse(id).success) throw notFound();
    if (!can(actor.permissions, 'inspection.view')) {
      if (!can(actor.permissions, allowed[found])) throw forbidden();
      if (found === 'FINAL' && !(await this.db.shipment.findFirst({ where: { id, customer: ownerScope(actor, 'customer') }, select: { id: true } }))) throw notFound();
    }
    const rows = await this.db.inspection.findMany({ where: { [SOURCE[found]]: id, status: { not: 'VOID' } }, include: full, orderBy: [{ date: 'desc' }, { code: 'desc' }] });
    return rows.map((r) => this.brief(r));
  }

  /** 等着验的:待检的批次,和还没验合格的发货单 */
  async pending() {
    const all = (await Promise.all(INSPECTION_KINDS.map((kind) => this.sources(this.db, kind, { pending: true, take: 100 })))).flat();
    return all.map((s) => this.source(s));
  }
  async options(query: unknown) {
    const { kind, q, id } = parse(sourceQuery, query);
    return (await this.sources(this.db, kind, { q, key: id, take: 30 })).map((s) => this.source(s));
  }

  async get(id: string) {
    return this.shape(await this.find(this.db, id));
  }
  async history(id: string) {
    await this.find(this.db, id);
    const rows = await this.db.auditLog.findMany({ where: { entity: 'inspections', entityId: id }, orderBy: { id: 'desc' }, take: 200 });
    return rows.map(toAuditEntry);
  }

  async create(actor: Actor, body: unknown) {
    const { id } = parse(z.object({ id: idField() }), body);
    const input = parse(inspectionSchema, body);
    const existing = async () => {
      const row = await this.db.inspection.findUnique({ where: { id }, include: full });
      if (row && row.createdById !== actor.id) throw conflict();
      return row && this.shape(row);
    };
    const created = await existing();
    if (created) return created;
    try {
      return await this.db.$transaction(async (tx) => {
        const source = await this.pick(tx, input);
        await tx.inspection.create({
          data: { id, code: await nextCode(tx, 'QC', input.date), kind: input.kind, ...source, ...this.content(input), createdById: actor.id, createdByName: actor.name, defects: { create: input.defects.map((d, position) => ({ ...d, position })) } },
        });
        const row = await this.find(tx, id);
        await this.audit(tx, actor, row, 'CREATE', diff(null, describe(row)));
        return this.shape(row);
      });
    } catch (e) {
      const row = isUniqueViolation(e) ? await existing() : null;
      if (row) return row;
      throw e;
    }
  }

  async update(actor: Actor, id: string, body: unknown) {
    const { version } = parse(versionInput, body);
    const input = parse(inspectionSchema, body);
    return this.db.$transaction(async (tx) => {
      const before = await this.lock(tx, id, version);
      if (before.status !== 'DRAFT') throw new AppError(422, 'inspectionDone');
      const same = before.kind === input.kind && before[SOURCE[input.kind]] === input.sourceId && before.productId === input.productId && before.batchNo === input.batchNo;
      // 换了来源,要把原来那一种的单号清掉
      const source = same ? {} : { kind: input.kind, purchaseOrderId: null, productionOrderId: null, shipmentId: null, ...(await this.pick(tx, input)) };
      await tx.inspectionDefect.deleteMany({ where: { inspectionId: id } });
      await tx.inspectionDefect.createMany({ data: input.defects.map((d, position) => ({ ...d, position, inspectionId: id })) });
      await tx.inspection.update({ where: { id }, data: { ...source, ...this.content(input), version: { increment: 1 } } });
      const row = await this.find(tx, id);
      const changes = diff(describe(before), describe(row));
      if (Object.keys(changes).length) await this.audit(tx, actor, row, 'UPDATE', changes);
      return this.shape(row);
    });
  }

  /** 下结论。来料和生产的批次跟着变成合格或不合格 */
  async finish(actor: Actor, id: string, body: unknown) {
    const { version } = parse(versionInput, body);
    const input = parse(inspectionResultSchema, body);
    return this.db.$transaction(async (tx) => {
      const row = await this.lock(tx, id, version);
      if (row.status !== 'DRAFT') throw new AppError(422, 'inspectionDone');
      const checks = row.checks as unknown as Check[];
      if (checks.some((c) => !c.result)) throw new AppError(422, 'inspectionChecks');
      const { result } = suggestResult({ checks, defects: row.defects, acceptMajor: row.acceptMajor, acceptMinor: row.acceptMinor });
      if (input.result === 'PASS' && result !== 'PASS') throw fieldError('result', 'inspectionOver');
      if (input.result === 'ACCEPTED' && !can(actor.permissions, 'inspection.accept')) throw forbidden();
      if (row.batchNo && row.kind !== 'FINAL') {
        await judgeBatch(tx, actor, row, input.result === 'FAIL' ? 'REJECTED' : 'PASSED', [row.code, input.conclusion].filter(Boolean).join(' '));
      }
      await tx.inspection.update({ where: { id }, data: { status: 'DONE', ...input, doneByName: actor.name, doneAt: new Date(), version: { increment: 1 } } });
      const after = await this.find(tx, id);
      await this.audit(tx, actor, after, 'COMPLETE', { inspectionResult: [null, input.result], ...(input.conclusion && { conclusion: [null, input.conclusion] }) });
      return this.shape(after);
    });
  }

  async void(actor: Actor, id: string, body: unknown) {
    const { version, reason } = parse(versionInput.extend({ reason: text(500) }), body);
    return this.db.$transaction(async (tx) => {
      const row = await this.lock(tx, id, version);
      if (row.status === 'VOID') throw new AppError(422, 'inspectionDone');
      await tx.inspection.update({ where: { id }, data: { status: 'VOID', voidReason: reason, voidedByName: actor.name, voidedAt: new Date(), version: { increment: 1 } } });
      const after = await this.find(tx, id);
      await this.audit(tx, actor, after, 'VOID', { reason: [null, reason] });
      return this.shape(after);
    });
  }

  // ───────────── 内部 ─────────────

  private content(input: InspectionInput) {
    const plan = samplingPlan(Number(input.lotQuantity), input.level, input.aqlMajor, input.aqlMinor);
    return {
      batchNo: input.batchNo, lotQuantity: input.lotQuantity, date: toDate(input.date), inspector: input.inspector, place: input.place, level: input.level, aqlMajor: input.aqlMajor, aqlMinor: input.aqlMinor,
      letter: plan.letter, sampleSize: plan.sampleSize, acceptMajor: plan.major, acceptMinor: plan.minor, checks: input.checks as unknown as Prisma.InputJsonValue, remark: input.remark,
    };
  }
  /** 抄下来源的单号、供应商和产品当时的名称 */
  private async pick(tx: Tx, input: InspectionInput) {
    const [s] = await this.sources(tx, input.kind, { key: keyOf(input), take: 1 });
    if (!s) throw fieldError('sourceId', 'reference');
    return { [SOURCE[input.kind]]: s.sourceId, sourceCode: s.sourceCode, supplierName: s.supplierName, productId: s.productId, productCode: s.productCode, nameZh: s.nameZh, nameEn: s.nameEn, spec: s.spec, unitCode: s.unitCode };
  }

  /** 可以验的货:一张单上的一种产品一行,管批次的一个批次一行 */
  private async sources(client: Db | Tx, kind: InspectionKind, { q = '', key, pending = false, take }: { q?: string; key?: string; pending?: boolean; take: number }) {
    const like = `%${q.replace(/[\\%_]/g, '\\$&')}%`;
    const [sourceId, productId, ...batch] = (key ?? '').split('|');
    if (key !== undefined && (!idField().safeParse(sourceId).success || !idField().safeParse(productId).success)) return [];
    const column = Prisma.raw(`"${SOURCE[kind]}"`);
    const since = toDate(addDays(new Date().toISOString().slice(0, 10), -RECENT_DAYS));
    const received = (stock: 'PURCHASE' | 'FINISH') => Prisma.sql`
      SELECT d."sourceId", d."sourceCode", ${stock === 'PURCHASE' ? Prisma.sql`d."partnerName"` : Prisma.sql`''`} AS "supplierName", max(d.date) AS date, m."productId", min(m."productCode") AS "productCode", min(m."nameZh") AS "nameZh", min(m."nameEn") AS "nameEn", min(m.spec) AS spec,
        min(m."unitCode") AS "unitCode", m."batchNo", sum(m.quantity) AS quantity, true AS here, min(b.status) AS batch
      FROM "StockDocument" d JOIN "StockMove" m ON m."documentId" = d.id LEFT JOIN "StockBatch" b ON b."productId" = m."productId" AND b."batchNo" = m."batchNo"
      WHERE d.kind = ${stock} AND d."sourceId" IS NOT NULL AND m.quantity > 0 AND d."reversalOfId" IS NULL AND (d.date >= ${since} OR b.status = 'PENDING') AND NOT EXISTS (SELECT 1 FROM "StockDocument" r WHERE r."reversalOfId" = d.id)
      GROUP BY d."sourceId", d."sourceCode", 3, m."productId", m."batchNo"`;
    const goods =
      kind === 'FINAL'
        ? Prisma.sql`
            SELECT s.id AS "sourceId", s.code AS "sourceCode", '' AS "supplierName", s.date, l."productId", min(l."productCode") AS "productCode", min(l."nameZh") AS "nameZh", min(l."nameEn") AS "nameEn", min(l.spec) AS spec,
              min(l."unitCode") AS "unitCode", '' AS "batchNo", sum(l.quantity) AS quantity, true AS here, 'PENDING' AS batch
            FROM "Shipment" s JOIN "ShipmentLine" l ON l."shipmentId" = s.id WHERE s.status IN ('DRAFT', 'READY') GROUP BY s.id, l."productId"`
        : kind === 'INCOMING'
          ? Prisma.sql`${received('PURCHASE')} UNION ALL
            SELECT o.id, o.code, o."supplierName", o.date, l."productId", min(l."productCode"), min(l."nameZh"), min(l."nameEn"), min(l.spec), min(l."unitCode"), '', sum(l.quantity), false, NULL
            FROM "PurchaseOrder" o JOIN "PurchaseLine" l ON l."orderId" = o.id JOIN "Product" p ON p.id = l."productId"
            WHERE o.status = 'EFFECTIVE' AND (p."trackBatch" OR NOT EXISTS (SELECT 1 FROM "StockDocument" d JOIN "StockMove" m ON m."documentId" = d.id WHERE d."sourceId" = o.id AND d.kind = 'PURCHASE' AND m."productId" = l."productId"))
            GROUP BY o.id, l."productId"`
          : Prisma.sql`${received('FINISH')} UNION ALL
            SELECT o.id, o.code, '', o.date, o."productId", o."productCode", o."nameZh", o."nameEn", o.spec, o."unitCode", '', o.quantity, false, NULL
            FROM "ProductionOrder" o JOIN "Product" p ON p.id = o."productId"
            WHERE o.status = 'EFFECTIVE' AND (p."trackBatch" OR NOT EXISTS (SELECT 1 FROM "StockDocument" d WHERE d."sourceId" = o.id AND d.kind = 'FINISH'))`;
    return client.$queryRaw<Source[]>`
      WITH goods AS (${goods})
      SELECT ${kind} AS kind, g.*, i.result AS last FROM goods g
      LEFT JOIN LATERAL (
        SELECT x.result FROM "Inspection" x WHERE x.${column} = g."sourceId" AND x."productId" = g."productId" AND x."batchNo" = g."batchNo" AND x.status = 'DONE' ORDER BY x."doneAt" DESC LIMIT 1
      ) i ON true
      WHERE true
        ${key === undefined ? Prisma.empty : Prisma.sql`AND g."sourceId" = ${sourceId}::uuid AND g."productId" = ${productId}::uuid AND g."batchNo" = ${batch.join('|')}`}
        ${q ? Prisma.sql`AND (g."sourceCode" ILIKE ${like} OR g."supplierName" ILIKE ${like} OR g."productCode" ILIKE ${like} OR g."nameZh" ILIKE ${like} OR g."nameEn" ILIKE ${like} OR g."batchNo" ILIKE ${like})` : Prisma.empty}
        ${
          pending
            ? Prisma.sql`AND g.batch = 'PENDING' AND (i.result IS NULL OR i.result = 'FAIL')
                AND NOT EXISTS (SELECT 1 FROM "Inspection" x WHERE x.${column} = g."sourceId" AND x."productId" = g."productId" AND x."batchNo" = g."batchNo" AND x.status = 'DRAFT')`
            : Prisma.empty
        }
      ORDER BY ${pending ? Prisma.sql`g.date` : Prisma.sql`g.date DESC`}, g."sourceCode", g."productCode", g."batchNo" LIMIT ${take}`;
  }
  private source(s: Source) {
    return { ...s, id: keyOf(s), active: true, date: dayOf(s.date), quantity: new D(s.quantity).toFixed() };
  }

  private async find(client: Db | Tx, id: string): Promise<Full> {
    if (!idField().safeParse(id).success) throw notFound();
    const row = await client.inspection.findUnique({ where: { id }, include: full });
    if (!row) throw notFound();
    return row;
  }
  private async lock(tx: Tx, id: string, version: number) {
    if (!idField().safeParse(id).success) throw notFound();
    await tx.$queryRaw`SELECT id FROM "Inspection" WHERE id = ${id}::uuid FOR UPDATE`;
    const row = await this.find(tx, id);
    if (row.version !== version) throw conflict();
    return row;
  }
  private audit(tx: Tx, actor: Actor, row: Full, action: string, changes: Changes) {
    return writeAudit(tx, actor, { entity: 'inspections', entityId: row.id, label: `${row.code} ${row.nameZh}`, action, changes });
  }

  private brief(r: Full) {
    const found = suggestResult({ checks: r.checks as unknown as Check[], defects: r.defects, acceptMajor: r.acceptMajor, acceptMinor: r.acceptMinor });
    return {
      id: r.id, code: r.code, status: r.status, kind: r.kind, result: r.result, date: dayOf(r.date), sourceId: r[SOURCE[r.kind as InspectionKind]], sourceCode: r.sourceCode, supplierName: r.supplierName,
      productId: r.productId, productCode: r.productCode, nameZh: r.nameZh, nameEn: r.nameEn, spec: r.spec, unitCode: r.unitCode, batchNo: r.batchNo, lotQuantity: r.lotQuantity.toFixed(),
      inspector: r.inspector, sampleSize: r.sampleSize, conclusion: r.conclusion, critical: found.critical, major: found.major, minor: found.minor,
    };
  }
  private shape(r: Full) {
    return {
      ...this.brief(r), version: r.version, place: r.place, level: r.level, aqlMajor: r.aqlMajor, aqlMinor: r.aqlMinor, letter: r.letter, acceptMajor: r.acceptMajor, acceptMinor: r.acceptMinor,
      checks: r.checks as unknown as Check[], defects: r.defects.map(({ name, severity, quantity, note }) => ({ name, severity, quantity, note })), remark: r.remark,
      createdByName: r.createdByName, createdAt: r.createdAt, doneByName: r.doneByName, doneAt: r.doneAt, voidReason: r.voidReason, voidedByName: r.voidedByName,
      suggested: suggestResult({ checks: r.checks as unknown as Check[], defects: r.defects, acceptMajor: r.acceptMajor, acceptMinor: r.acceptMinor }).result,
    };
  }
}

@Controller('inspections')
export class InspectionController {
  constructor(private readonly inspections: InspectionService) {}

  @Need('inspection.view')
  @Get()
  list(@Query() query: unknown) {
    return this.inspections.list(query);
  }
  @Need('inspection.view')
  @Get('pending')
  pending() {
    return this.inspections.pending();
  }
  @Need('inspection.edit')
  @Get('options/sources')
  options(@Query() query: unknown) {
    return this.inspections.options(query);
  }
  /** 权限跟来源单据走,在 of() 里检查 */
  @SignedIn()
  @Get('of/:kind/:id')
  of(@CurrentActor() actor: Actor, @Param('kind') kind: string, @Param('id') id: string) {
    return this.inspections.of(actor, kind, id);
  }
  @Need('inspection.view')
  @Get(':id')
  get(@Param('id') id: string) {
    return this.inspections.get(id);
  }
  @Need('inspection.view')
  @Get(':id/history')
  history(@Param('id') id: string) {
    return this.inspections.history(id);
  }
  @Need('inspection.edit')
  @Post()
  create(@CurrentActor() actor: Actor, @Body() body: unknown) {
    return this.inspections.create(actor, body);
  }
  @Need('inspection.edit')
  @Patch(':id')
  update(@CurrentActor() actor: Actor, @Param('id') id: string, @Body() body: unknown) {
    return this.inspections.update(actor, id, body);
  }
  @Need('inspection.edit')
  @Post(':id/finish')
  @HttpCode(200)
  finish(@CurrentActor() actor: Actor, @Param('id') id: string, @Body() body: unknown) {
    return this.inspections.finish(actor, id, body);
  }
  @Need('inspection.edit')
  @Post(':id/void')
  @HttpCode(200)
  void(@CurrentActor() actor: Actor, @Param('id') id: string, @Body() body: unknown) {
    return this.inspections.void(actor, id, body);
  }
}
