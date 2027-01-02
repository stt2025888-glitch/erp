import { Body, Controller, Get, HttpCode, Injectable, Param, Patch, Post, Query } from '@nestjs/common';
import { CASH_PERMISSIONS, hasScale, id as idField, pieceRateSchema, text, WAGE_STATUSES, wageConfirmSchema, wagePaySchema, wageSheetSchema } from '@erp/shared';
import { z } from 'zod';
import { diff, toAuditEntry, writeAudit, type Actor, type Changes } from '../audit.js';
import { CurrentActor, Need } from '../auth/auth.guard.js';
import { Db, type Tx } from '../db.js';
import { D, dayOf, sum, toDate } from '../decimal.js';
import { AppError, conflict, fieldError, isUniqueViolation, notFound, parse } from '../errors.js';
import { addEntry } from '../finance/bank-entry.js';
import { Prisma } from '../generated/prisma/client.js';
import { nextCode } from '../numbering.js';
import { lockBaseCurrency } from '../system/company.js';

// 计件工资:工序单价,和按报工自动算的工资单。规则见 docs/wages.md

const idInput = z.object({ id: idField() });
const versionInput = z.object({ version: z.number().int().min(1) });
const voidInput = versionInput.extend({ reason: text(500) });
const paging = { page: z.coerce.number().int().min(1).max(1_000_000).default(1), pageSize: z.coerce.number().int().min(1).max(100).default(20), q: z.string().trim().max(100).default('') };
const listQuery = z.object({ ...paging, status: z.enum([...WAGE_STATUSES, 'all']).optional() });
const ratesQuery = z.object({ ...paging, scope: z.enum(['product', 'common']).default('product'), status: z.enum(['missing', 'set']).optional() });
const full = { adjustments: { orderBy: { position: 'asc' } }, bankEntry: { select: { id: true, code: true, date: true, bank: true, status: true } } } as const satisfies Prisma.WageSheetInclude;
type Full = Prisma.WageSheetGetPayload<{ include: typeof full }>;

/** 一个人做的一种活。unitRate 是 null 就是还没有定单价 */
interface Work {
  worker: string;
  productId: string | null;
  productCode: string;
  nameZh: string;
  nameEn: string;
  operation: string;
  unitCode: string;
  unitRate: D | null;
  reports: number;
  quantity: D;
}

const describe = (s: Full) => ({
  period: `${dayOf(s.from)} – ${dayOf(s.to)}`,
  adjustments: s.adjustments.map((a) => `${a.worker} ${a.amount.toFixed()} (${a.reason})`),
  remark: s.remark,
});

@Injectable()
export class WagesService {
  constructor(private readonly db: Db) {}

  // ───────────── 单价 ─────────────

  /** 一年内生产过的自制工序,和定过单价的。没有单价的排前面 */
  async rates(query: unknown) {
    const { page, pageSize, q, scope, status } = parse(ratesQuery, query);
    const like = `%${q.replace(/[\\%_]/g, '\\$&')}%`;
    const common = scope === 'common';
    const rows = await this.db.$queryRaw<{ productId: string | null; code: string | null; nameZh: string | null; nameEn: string | null; type: string | null; operation: string; unitCode: string | null; unitRate: D | null; version: number | null; commonRate: D | null; total: bigint }[]>`
      WITH used AS (
        SELECT DISTINCT ${common ? Prisma.sql`NULL::uuid` : Prisma.sql`o."productId"`} AS "productId", p.name AS operation
        FROM "ProductionOperation" p JOIN "ProductionOrder" o ON o.id = p."orderId"
        WHERE p.type = 'INHOUSE' AND o.status IN ('EFFECTIVE','DONE') AND o.date > current_date - 365
        UNION
        SELECT "productId", operation FROM "PieceRate" WHERE ${common ? Prisma.sql`"productId" IS NULL` : Prisma.sql`"productId" IS NOT NULL`}
      )
      SELECT u."productId", p.code, p."nameZh", p."nameEn", p.type, p."unitCode", u.operation, r."unitRate", r.version, c."unitRate" AS "commonRate", count(*) OVER () AS total
      FROM used u
      LEFT JOIN "Product" p ON p.id = u."productId"
      LEFT JOIN "PieceRate" r ON r."productId" IS NOT DISTINCT FROM u."productId" AND r.operation = u.operation
      LEFT JOIN "PieceRate" c ON u."productId" IS NOT NULL AND c."productId" IS NULL AND c.operation = u.operation
      WHERE (u.operation ILIKE ${like} OR p.code ILIKE ${like} OR p."nameZh" ILIKE ${like} OR p."nameEn" ILIKE ${like})
        AND ${status === undefined ? Prisma.sql`true` : status === 'missing' ? Prisma.sql`COALESCE(r."unitRate", c."unitRate") IS NULL` : Prisma.sql`r."unitRate" IS NOT NULL`}
      ORDER BY COALESCE(r."unitRate", c."unitRate") IS NOT NULL, p.code, u.operation
      LIMIT ${pageSize} OFFSET ${(page - 1) * pageSize}`;
    return {
      items: rows.map((r) => ({
        id: `${r.productId ?? ''}|${r.operation}`, productId: r.productId, productCode: r.code ?? '', nameZh: r.nameZh ?? '', nameEn: r.nameEn ?? '', type: r.type, unitCode: r.unitCode ?? '', operation: r.operation,
        unitRate: r.unitRate === null ? null : new D(r.unitRate).toFixed(), commonRate: r.commonRate === null ? null : new D(r.commonRate).toFixed(), version: r.version ?? 0,
      })),
      total: Number(rows[0]?.total ?? 0),
    };
  }

  async setRates(actor: Actor, body: unknown) {
    const { rates } = parse(pieceRateSchema, body);
    await this.db
      .$transaction(async (tx) => {
        const products = await tx.product.findMany({ where: { id: { in: rates.flatMap((r) => r.productId ?? []) } }, select: { id: true, code: true } });
        for (const [i, r] of rates.entries()) {
          const product = products.find((p) => p.id === r.productId);
          if (r.productId && !product) throw fieldError(`rates.${i}.productId`, 'reference');
          const before = await tx.pieceRate.findFirst({ where: { productId: r.productId, operation: r.operation } });
          const now = { unitRate: r.unitRate, updatedByName: actor.name };
          if (!before) {
            if (r.version !== 0) throw conflict();
            if (r.unitRate === null) continue;
            await tx.pieceRate.create({ data: { productId: r.productId, operation: r.operation, ...now } });
          } else {
            if ((before.unitRate?.toFixed() ?? null) === (r.unitRate === null ? null : new D(r.unitRate).toFixed())) continue;
            const { count } = await tx.pieceRate.updateMany({ where: { id: before.id, version: r.version }, data: { ...now, version: { increment: 1 } } });
            if (count === 0) throw conflict();
          }
          await writeAudit(tx, actor, {
            entity: 'piece-rates',
            entityId: r.productId ?? 'common',
            label: [product?.code, r.operation].filter(Boolean).join(' · '),
            action: before ? 'UPDATE' : 'CREATE',
            changes: { unitRate: [before?.unitRate?.toFixed() ?? null, r.unitRate] },
          });
        }
      })
      .catch((e: unknown) => {
        throw isUniqueViolation(e) ? conflict() : e;
      });
    return { ok: true };
  }

  // ───────────── 工资单 ─────────────

  async list(query: unknown) {
    const { page, pageSize, q, status } = parse(listQuery, query);
    const contains = { contains: q, mode: 'insensitive' as const };
    const where: Prisma.WageSheetWhereInput = {
      ...(status === undefined ? { status: { not: 'VOID' } } : status !== 'all' && { status }),
      ...(q && { OR: [{ code: contains }, { remark: contains }, { lines: { some: { worker: contains } } }, { adjustments: { some: { worker: contains } } }] }),
    };
    const [rows, total] = await Promise.all([
      this.db.wageSheet.findMany({ where, include: full, orderBy: [{ to: 'desc' }, { code: 'desc' }], skip: (page - 1) * pageSize, take: pageSize }),
      this.db.wageSheet.count({ where }),
    ]);
    return {
      items: rows.map((r) => ({
        id: r.id, code: r.code, status: r.status, from: dayOf(r.from), to: dayOf(r.to), remark: r.remark, workers: r.workers, total: r.total?.toFixed() ?? null, currencyCode: r.currencyCode,
        paidOn: this.paid(r)?.date ?? null, createdByName: r.createdByName,
      })),
      total,
    };
  }

  async get(id: string) {
    return this.shape(this.db, await this.find(this.db, id));
  }

  async history(id: string) {
    await this.find(this.db, id);
    const rows = await this.db.auditLog.findMany({ where: { entity: 'wage-sheets', entityId: id }, orderBy: { id: 'desc' }, take: 200 });
    return rows.map(toAuditEntry);
  }

  async create(actor: Actor, body: unknown) {
    const { id } = parse(idInput, body);
    const input = parse(wageSheetSchema, body);
    const existing = async () => {
      const row = await this.db.wageSheet.findUnique({ where: { id }, include: full });
      if (row && row.createdById !== actor.id) throw conflict();
      return row && this.shape(this.db, row);
    };
    const created = await existing();
    if (created) return created;
    try {
      return await this.db.$transaction(async (tx) => {
        await lockBaseCurrency(tx);
        const company = await tx.company.findUniqueOrThrow({ where: { id: 1 }, include: { baseCurrency: true } });
        await tx.wageSheet.create({
          data: {
            id, code: await nextCode(tx, 'WG', input.to), from: toDate(input.from), to: toDate(input.to), remark: input.remark, currencyCode: company.baseCurrencyCode,
            createdById: actor.id, createdByName: actor.name, adjustments: { create: this.adjustments(input, company.baseCurrency.decimals) },
          },
        });
        const row = await this.find(tx, id);
        await this.audit(tx, actor, row, 'CREATE', diff(null, describe(row)));
        return this.shape(tx, row);
      });
    } catch (e) {
      const row = isUniqueViolation(e) ? await existing() : null;
      if (row) return row;
      throw e;
    }
  }

  async update(actor: Actor, id: string, body: unknown) {
    const { version } = parse(versionInput, body);
    const input = parse(wageSheetSchema, body);
    return this.db.$transaction(async (tx) => {
      const before = await this.lock(tx, id, version);
      if (before.status !== 'DRAFT') throw new AppError(422, 'salesStatus');
      const { decimals } = await tx.currency.findUniqueOrThrow({ where: { code: before.currencyCode } });
      const adjustments = this.adjustments(input, decimals);
      await tx.wageAdjustment.deleteMany({ where: { sheetId: id } });
      await tx.wageAdjustment.createMany({ data: adjustments.map((a) => ({ ...a, sheetId: id })) });
      await tx.wageSheet.update({ where: { id }, data: { from: toDate(input.from), to: toDate(input.to), remark: input.remark, version: { increment: 1 } } });
      const row = await this.find(tx, id);
      const changes = diff(describe(before), describe(row));
      if (Object.keys(changes).length) await this.audit(tx, actor, row, 'UPDATE', changes);
      return this.shape(tx, row);
    });
  }

  /** 确认:把用到的报工和单价抄下来,以后改单价不影响这张。total 是使用者看到的合计,对不上就请他再看一遍 */
  async confirm(actor: Actor, id: string, body: unknown) {
    const { version } = parse(versionInput, body);
    const { total } = parse(wageConfirmSchema, body);
    return this.db
      .$transaction(async (tx) => {
        const sheet = await this.lock(tx, id, version);
        if (sheet.status !== 'DRAFT') throw new AppError(422, 'salesStatus');
        // 锁住这些报工:同时有人作废的话,要么这里不算它,要么那边作废不了
        await tx.$executeRaw`
          INSERT INTO "WageLine" ("sheetId", "reportId", worker, date, "orderCode", "productCode", "nameZh", "nameEn", operation, quantity, "unitCode", "unitRate", amount)
          SELECT ${id}::uuid, r.id, r.worker, r.date, o.code, o."productCode", o."nameZh", o."nameEn", p.name, r.quantity, o."unitCode", COALESCE(own."unitRate", common."unitRate"), r.quantity * COALESCE(own."unitRate", common."unitRate")
          ${this.source(sheet)} AND r.worker <> ''
          ORDER BY r.worker, r.date, r."createdAt"
          FOR SHARE OF r`.catch((e: unknown) => {
          // 单价是必填的:有工序还没有定单价
          if (String((e as { meta?: { message?: string } }).meta?.message ?? e).includes('unitRate')) throw new AppError(422, 'wageNoRate');
          throw e;
        });
        const people = this.people(await this.recorded(tx, id), sheet, await this.decimals(tx, sheet));
        if (people.length === 0) throw new AppError(422, 'wageEmpty');
        const now = sum(people.map((p) => p.total)).toFixed();
        if (now !== new D(/^-?\d+(\.\d+)?$/.test(total) ? total : '-1').toFixed()) throw new AppError(422, 'wageChanged');
        await tx.wageSheet.update({ where: { id }, data: { status: 'CONFIRMED', total: now, workers: people.length, confirmedByName: actor.name, confirmedAt: new Date(), version: { increment: 1 } } });
        const row = await this.find(tx, id);
        await this.audit(tx, actor, row, 'CONFIRM', { total: [null, `${now} ${sheet.currencyCode}`], workers: [null, people.length] });
        return this.shape(tx, row);
      })
      .catch((e: unknown) => {
        throw isUniqueViolation(e) ? new AppError(422, 'wageChanged') : e;
      });
  }

  /** 付工资:同时登记一笔“车间工资”的银行支出 */
  async pay(actor: Actor, id: string, body: unknown) {
    const { version } = parse(versionInput, body);
    const input = parse(wagePaySchema, body);
    return this.db.$transaction(async (tx) => {
      const before = await this.lock(tx, id);
      if (before.bankEntryId === input.entryId) return this.shape(tx, before); // 重复点击
      if (before.version !== version) throw conflict();
      if (before.status !== 'CONFIRMED' || !before.total!.greaterThan(0)) throw new AppError(422, 'salesStatus');
      if (this.paid(before)) throw new AppError(422, 'wagePaid');
      const account = await tx.companyBankAccount.findUnique({ where: { id: input.accountId } });
      if (!account) throw fieldError('accountId', 'reference');
      if (account.currencyCode !== before.currencyCode) throw fieldError('accountId', 'wageCurrency');
      await addEntry(tx, actor, input.entryId, {
        kind: 'OUT', type: 'FACTORY_WAGES', date: input.date, accountId: input.accountId, amount: before.total!.toFixed(), reference: before.code,
        remark: `${dayOf(before.from)} – ${dayOf(before.to)}`,
      });
      await tx.wageSheet.update({ where: { id }, data: { bankEntryId: input.entryId, version: { increment: 1 } } });
      const row = await this.find(tx, id);
      await this.audit(tx, actor, row, 'PAY', { bankEntry: [null, row.bankEntry!.code], date: [null, input.date] });
      return this.shape(tx, row);
    });
  }

  async void(actor: Actor, id: string, body: unknown) {
    const { version, reason } = parse(voidInput, body);
    return this.db.$transaction(async (tx) => {
      const before = await this.lock(tx, id, version);
      if (before.status === 'VOID') throw new AppError(422, 'salesStatus');
      if (this.paid(before)) throw new AppError(422, 'wagePaid');
      await tx.wageLine.updateMany({ where: { sheetId: id, active: true }, data: { active: false } });
      await tx.wageSheet.update({ where: { id }, data: { status: 'VOID', voidReason: reason, voidedByName: actor.name, voidedAt: new Date(), version: { increment: 1 } } });
      const row = await this.find(tx, id);
      await this.audit(tx, actor, row, 'VOID', { reason: [null, reason] });
      return this.shape(tx, row);
    });
  }

  // ───────────── 内部 ─────────────

  /** 这段时间还没有算过工资的报工,和它现在的单价。先用产品自己的,没有就用通用的 */
  private source(sheet: { from: Date; to: Date }) {
    return Prisma.sql`
      FROM "ProductionReport" r
      JOIN "ProductionOperation" p ON p.id = r."operationId"
      JOIN "ProductionOrder" o ON o.id = r."orderId"
      LEFT JOIN "PieceRate" own ON own."productId" = o."productId" AND own.operation = p.name AND own."unitRate" IS NOT NULL
      LEFT JOIN "PieceRate" common ON common."productId" IS NULL AND common.operation = p.name
      WHERE r.status = 'VALID' AND r.kind = 'REPORT' AND r.date BETWEEN ${dayOf(sheet.from)}::date AND ${dayOf(sheet.to)}::date
        AND NOT EXISTS (SELECT 1 FROM "WageLine" w WHERE w."reportId" = r.id AND w.active)`;
  }

  /** 草稿:按现在的报工和单价算 */
  private live(client: Db | Tx, sheet: Full) {
    return client.$queryRaw<Work[]>`
      SELECT r.worker, o."productId", o."productCode", o."nameZh", o."nameEn", p.name AS operation, o."unitCode", COALESCE(own."unitRate", common."unitRate") AS "unitRate", count(*)::int AS reports, sum(r.quantity) AS quantity
      ${this.source(sheet)}
      GROUP BY 1, 2, 3, 4, 5, 6, 7, 8 ORDER BY r.worker, o."productCode", p.name`;
  }

  /** 已确认:按抄下来的算 */
  private recorded(client: Db | Tx, id: string) {
    return client.$queryRaw<Work[]>`
      SELECT worker, NULL AS "productId", "productCode", "nameZh", "nameEn", operation, "unitCode", "unitRate", count(*)::int AS reports, sum(quantity) AS quantity
      FROM "WageLine" WHERE "sheetId" = ${id}::uuid GROUP BY 1, 3, 4, 5, 6, 7, 8 ORDER BY worker, "productCode", operation`;
  }

  /** 每个人的计件、加减和应发。每个人的合计四舍五入到分 */
  private people(work: Work[], sheet: Full, decimals: number) {
    const names = [...new Set([...work.map((w) => w.worker), ...sheet.adjustments.map((a) => a.worker)])].filter(Boolean).sort((a, b) => a.localeCompare(b, 'zh'));
    return names.map((worker) => {
      const mine = work.filter((w) => w.worker === worker);
      const piece = sum(mine.map((w) => new D(w.quantity).times(w.unitRate ?? 0))).toDecimalPlaces(decimals);
      const extra = sum(sheet.adjustments.filter((a) => a.worker === worker).map((a) => a.amount));
      return {
        worker,
        reports: mine.reduce((n, w) => n + w.reports, 0),
        piece: piece.toFixed(),
        extra: extra.toFixed(),
        total: piece.plus(extra).toFixed(),
        items: mine.map((w) => ({
          productCode: w.productCode, nameZh: w.nameZh, nameEn: w.nameEn, operation: w.operation, quantity: new D(w.quantity).toFixed(), unitCode: w.unitCode,
          unitRate: w.unitRate === null ? null : new D(w.unitRate).toFixed(),
          amount: w.unitRate === null ? null : new D(w.quantity).times(w.unitRate).toDecimalPlaces(decimals).toFixed(),
        })),
      };
    });
  }

  private paid(r: Full) {
    return r.bankEntry?.status === 'VALID' ? { id: r.bankEntry.id, code: r.bankEntry.code, date: dayOf(r.bankEntry.date), bank: r.bankEntry.bank } : null;
  }

  private async shape(client: Db | Tx, r: Full) {
    const draft = r.status === 'DRAFT';
    const work = draft ? await this.live(client, r) : await this.recorded(client, r.id);
    const decimals = await this.decimals(client, r);
    const people = this.people(work, r, decimals);
    const missing = new Map<string, { productId: string | null; productCode: string; nameZh: string; nameEn: string; operation: string; unitRate: null; version: number }>();
    for (const w of work) if (w.unitRate === null && w.worker) missing.set(`${w.productId}|${w.operation}`, { productId: w.productId, productCode: w.productCode, nameZh: w.nameZh, nameEn: w.nameEn, operation: w.operation, unitRate: null, version: 0 });
    // 定过又清空的单价,版本不是 0
    const cleared = missing.size ? await client.pieceRate.findMany({ where: { unitRate: null, OR: [...missing.values()].map((m) => ({ productId: m.productId, operation: m.operation })) } }) : [];
    for (const c of cleared) missing.get(`${c.productId}|${c.operation}`)!.version = c.version;
    const [earlier] = draft
      ? await client.$queryRaw<{ n: number; first: Date | null }[]>`
          SELECT count(*)::int AS n, min(r.date) AS first FROM "ProductionReport" r
          WHERE r.status = 'VALID' AND r.kind = 'REPORT' AND r.worker <> '' AND r.date < ${dayOf(r.from)}::date
            AND NOT EXISTS (SELECT 1 FROM "WageLine" w WHERE w."reportId" = r.id AND w.active)`
      : [];
    return {
      id: r.id, code: r.code, status: r.status, version: r.version, from: dayOf(r.from), to: dayOf(r.to), remark: r.remark, currencyCode: r.currencyCode, decimals,
      createdByName: r.createdByName, createdAt: r.createdAt, confirmedByName: r.confirmedByName, confirmedAt: r.confirmedAt, voidReason: r.voidReason, voidedByName: r.voidedByName,
      people,
      adjustments: r.adjustments.map((a) => ({ worker: a.worker, amount: a.amount.toFixed(), reason: a.reason })),
      total: sum(people.map((p) => p.total)).toFixed(),
      payment: this.paid(r),
      noRate: [...missing.values()],
      noWorker: work.filter((w) => !w.worker).reduce((n, w) => n + w.reports, 0),
      earlier: earlier?.n ? { count: earlier.n, first: dayOf(earlier.first) } : null,
    };
  }

  private adjustments(input: z.output<typeof wageSheetSchema>, decimals: number) {
    return input.adjustments.map((a, position) => {
      if (!hasScale(a.amount.replace('-', ''), decimals)) throw fieldError(`adjustments.${position}.amount`, 'scale');
      return { ...a, position };
    });
  }
  private async decimals(client: Db | Tx, sheet: { currencyCode: string }) {
    return (await client.currency.findUniqueOrThrow({ where: { code: sheet.currencyCode } })).decimals;
  }
  private async find(client: Db | Tx, id: string): Promise<Full> {
    if (!idField().safeParse(id).success) throw notFound();
    const row = await client.wageSheet.findUnique({ where: { id }, include: full });
    if (!row) throw notFound();
    return row;
  }
  private async lock(tx: Tx, id: string, version?: number) {
    if (!idField().safeParse(id).success) throw notFound();
    await tx.$queryRaw`SELECT id FROM "WageSheet" WHERE id = ${id}::uuid FOR UPDATE`;
    const row = await this.find(tx, id);
    if (version !== undefined && row.version !== version) throw conflict();
    return row;
  }
  private audit(tx: Tx, actor: Actor, row: Full, action: string, changes: Changes) {
    return writeAudit(tx, actor, { entity: 'wage-sheets', entityId: row.id, label: row.code, action, changes });
  }
}

@Controller('wages')
export class WagesController {
  constructor(private readonly wages: WagesService) {}

  @Need('wage.view')
  @Get()
  list(@Query() query: unknown) {
    return this.wages.list(query);
  }
  @Need('wage.view')
  @Get('rates')
  rates(@Query() query: unknown) {
    return this.wages.rates(query);
  }
  @Need('wage.edit')
  @Post('rates')
  @HttpCode(200)
  setRates(@CurrentActor() actor: Actor, @Body() body: unknown) {
    return this.wages.setRates(actor, body);
  }
  @Need('wage.view')
  @Get(':id')
  get(@Param('id') id: string) {
    return this.wages.get(id);
  }
  @Need('wage.view')
  @Get(':id/history')
  history(@Param('id') id: string) {
    return this.wages.history(id);
  }
  @Need('wage.edit')
  @Post()
  create(@CurrentActor() actor: Actor, @Body() body: unknown) {
    return this.wages.create(actor, body);
  }
  @Need('wage.edit')
  @Patch(':id')
  update(@CurrentActor() actor: Actor, @Param('id') id: string, @Body() body: unknown) {
    return this.wages.update(actor, id, body);
  }
  @Need('wage.edit')
  @Post(':id/confirm')
  @HttpCode(200)
  confirm(@CurrentActor() actor: Actor, @Param('id') id: string, @Body() body: unknown) {
    return this.wages.confirm(actor, id, body);
  }
  @Need('wage.edit', 'payment.edit', ...CASH_PERMISSIONS)
  @Post(':id/pay')
  @HttpCode(200)
  pay(@CurrentActor() actor: Actor, @Param('id') id: string, @Body() body: unknown) {
    return this.wages.pay(actor, id, body);
  }
  @Need('wage.edit')
  @Post(':id/void')
  @HttpCode(200)
  void(@CurrentActor() actor: Actor, @Param('id') id: string, @Body() body: unknown) {
    return this.wages.void(actor, id, body);
  }
}
