import { Controller, Get, Injectable, Query } from '@nestjs/common';
import { can, day, id as idField, parseScan, PRODUCT_TYPES, STOCK_REPORT_PARTS } from '@erp/shared';
import { z } from 'zod';
import type { Actor } from '../audit.js';
import { CurrentActor, Need } from '../auth/auth.guard.js';
import { Db } from '../db.js';
import { D, toDate } from '../decimal.js';
import { fieldError, parse } from '../errors.js';
import { Prisma } from '../generated/prisma/client.js';

// 收发存:一段时间的期初、收进、发出和期末。规则见 docs/stock.md

const query = z.object({
  page: z.coerce.number().int().min(1).max(1_000_000).default(1),
  pageSize: z.coerce.number().int().min(1).max(100).default(20),
  q: z.string().trim().max(100).default(''),
  from: day(),
  to: day(),
  type: z.enum(PRODUCT_TYPES).optional(),
  warehouseId: idField().optional(),
  /** moved 这段时间有进出的;all 再加上没动过但有货的 */
  show: z.enum(['all', 'moved']).default('all'),
});
/** 每一栏算哪些单据。发出的三栏显示成正数;移仓和外加工收发在公司里进出相抵 */
const KINDS: Record<(typeof STOCK_REPORT_PARTS)[number], { kinds: string[]; out?: true }> = {
  purchase: { kinds: ['PURCHASE', 'PURCHASE_RETURN'] },
  finish: { kinds: ['FINISH'] },
  otherIn: { kinds: ['IN'] },
  ship: { kinds: ['SHIPMENT', 'CUSTOMER_RETURN'], out: true },
  issue: { kinds: ['ISSUE', 'MATERIAL_RETURN'], out: true },
  otherOut: { kinds: ['OUT'], out: true },
  adjust: { kinds: ['COUNT', 'REVALUE', 'TRANSFER', 'SUBCONTRACT'] },
};
const COLUMNS = ['opening', ...STOCK_REPORT_PARTS, 'closing'] as const;

@Injectable()
export class StockReportService {
  constructor(private readonly db: Db) {}

  async list(actor: Actor, input: unknown, take?: number) {
    const { page, pageSize, q: typed, from, to, type, warehouseId, show } = parse(query, input);
    if (to < from) throw fieldError('to', 'beforeDate');
    const scanned = parseScan(typed);
    const q = `%${(scanned.kind === 'PRODUCT' ? scanned.code : typed).replace(/[\\%_]/g, '\\$&')}%`;
    // 调整成本不分仓位,所以按仓库看的时候不列金额
    const showCost = can(actor.permissions, 'stock.cost') && !warehouseId;
    const start = toDate(from);
    const part = (column: 'quantity' | 'amount') =>
      Prisma.join([
        Prisma.sql`COALESCE(sum(m.${Prisma.raw(column)}) FILTER (WHERE d.date < ${start}), 0) AS ${Prisma.raw(`"opening_${column}"`)}`,
        ...STOCK_REPORT_PARTS.map(
          (p) => Prisma.sql`COALESCE(sum(${Prisma.raw(KINDS[p].out ? '-' : '')}m.${Prisma.raw(column)}) FILTER (WHERE d.date >= ${start} AND d.kind IN (${Prisma.join(KINDS[p].kinds)})), 0) AS ${Prisma.raw(`"${p}_${column}"`)}`,
        ),
        Prisma.sql`sum(m.${Prisma.raw(column)}) AS ${Prisma.raw(`"closing_${column}"`)}`,
      ]);
    const rows = await this.db.$queryRaw<Record<string, any>[]>`
      WITH moved AS (
        SELECT m."productId", ${part('quantity')}, ${part('amount')}, count(*) FILTER (WHERE d.date >= ${start} AND d.kind NOT IN ('TRANSFER', 'SUBCONTRACT')) AS moves
        FROM "StockMove" m JOIN "StockDocument" d ON d.id = m."documentId" ${warehouseId ? Prisma.sql`JOIN "Location" l ON l.id = m."locationId" AND l."warehouseId" = ${warehouseId}::uuid` : Prisma.empty}
        WHERE d.date <= ${toDate(to)} GROUP BY 1
      ), found AS (
        SELECT p.id, p.code, p."nameZh", p."nameEn", p.spec, p.type, p."unitCode", m.*
        FROM moved m JOIN "Product" p ON p.id = m."productId"
        WHERE ${show === 'moved' ? Prisma.sql`m.moves > 0` : Prisma.sql`(m.moves > 0 OR m.opening_quantity <> 0 OR m.closing_quantity <> 0)`}
          ${type ? Prisma.sql`AND p.type = ${type}` : Prisma.empty}
          ${typed ? Prisma.sql`AND (p.code ILIKE ${q} OR p."nameZh" ILIKE ${q} OR p."nameEn" ILIKE ${q} OR p.spec ILIKE ${q} OR p.barcode ILIKE ${q})` : Prisma.empty}
      )
      SELECT f.*, count(*) OVER ()::int AS total, ARRAY[${Prisma.join(COLUMNS.map((c) => Prisma.sql`sum(f.${Prisma.raw(`"${c}_amount"`)}) OVER ()`))}]::text[] AS sums
      FROM found f ORDER BY code LIMIT ${take ?? pageSize} OFFSET ${take ? 0 : (page - 1) * pageSize}`;
    const money = (v: string | D) => new D(v).toDecimalPlaces(2).toFixed();
    return {
      from,
      to,
      items: rows.map((r) => ({
        id: r.id, code: r.code, nameZh: r.nameZh, nameEn: r.nameEn, spec: r.spec, type: r.type, unitCode: r.unitCode,
        quantities: Object.fromEntries(COLUMNS.map((c) => [c, new D(r[`${c}_quantity`]).toFixed()])),
        ...(showCost && { amounts: Object.fromEntries(COLUMNS.map((c) => [c, money(r[`${c}_amount`])])) }),
      })),
      total: (rows[0]?.total as number | undefined) ?? 0,
      ...(showCost && { amounts: Object.fromEntries(COLUMNS.map((c, i) => [c, money(rows[0]?.sums[i] ?? '0')])) }),
    };
  }
}

@Controller('stock/report')
export class StockReportController {
  constructor(private readonly report: StockReportService) {}

  @Need('stock.view')
  @Get()
  list(@CurrentActor() actor: Actor, @Query() query: unknown) {
    return this.report.list(actor, query);
  }
}
