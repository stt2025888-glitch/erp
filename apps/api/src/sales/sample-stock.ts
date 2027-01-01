import { Body, Controller, Get, Injectable, Param, Post, Query } from '@nestjs/common';
import { id as idField, shipSchema } from '@erp/shared';
import { z } from 'zod';
import { writeAudit, type Actor } from '../audit.js';
import { CurrentActor, Need } from '../auth/auth.guard.js';
import { Db, type Tx } from '../db.js';
import { D, dayOf, sum } from '../decimal.js';
import { AppError, fieldError, notFound, parse } from '../errors.js';
import { Prisma, type Sample } from '../generated/prisma/client.js';
import { movedByRef, postOnce, postStock, type NewMove } from '../stock/ledger.js';
import { auditStock, describeMoves, productOption, splitSerials } from '../stock/stock.js';
import type { SampleItem } from './samples.js';

// 仓库按样品单把样品领出来。库存减少、成本照算,但不影响订单和发货。规则见 docs/sales.md

const listQuery = z.object({
  page: z.coerce.number().int().min(1).max(1_000_000).default(1),
  pageSize: z.coerce.number().int().min(1).max(100).default(20),
  q: z.string().trim().max(100).default(''),
  /** 默认只列准备中、还没领齐的。没有产品资料的样品(例如打样)不用从仓库领 */
  status: z.enum(['all']).optional(),
});

const stocked = (s: Pick<Sample, 'items'>) => (s.items as unknown as SampleItem[]).filter((x) => x.productId !== null);

/** 样品单每一行已经从仓库领了多少,冲回的已经抵消 */
export async function takenBySample(client: Db | Tx, itemIds: string[]): Promise<Map<string, D>> {
  const moved = await movedByRef(client, itemIds, ['OUT']);
  return new Map([...moved].map(([id, m]) => [id, new D(0).minus(m.quantity)]));
}

@Injectable()
export class SampleStockService {
  constructor(private readonly db: Db) {}

  async list(query: unknown) {
    const { page, pageSize, q, status } = parse(listQuery, query);
    const like = `%${q.replace(/[\\%_]/g, '\\$&')}%`;
    const rows = Prisma.sql`
      SELECT s.id, s.code, s.status, s.date, s."needBy", s."customerName", s.items,
             (SELECT jsonb_agg(jsonb_build_object('id', x->>'id', 'taken', coalesce(m.taken, 0)::text))
              FROM jsonb_array_elements(s.items) x LEFT JOIN LATERAL (
                SELECT -sum(v.quantity) AS taken FROM "StockMove" v JOIN "StockDocument" d ON d.id = v."documentId" AND d.kind = 'OUT' WHERE v."refId" = (x->>'id')::uuid
              ) m ON true) AS taken
      FROM "Sample" s
      WHERE s.status IN ('PREPARING', 'SENT', 'CLOSED')
        AND EXISTS (SELECT 1 FROM jsonb_array_elements(s.items) x WHERE x->>'productId' IS NOT NULL)
        AND (${q === ''} OR s.code ILIKE ${like} OR s."customerName" ILIKE ${like} OR EXISTS (
          SELECT 1 FROM jsonb_array_elements(s.items) x WHERE concat_ws(' ', x->>'productCode', x->>'name') ILIKE ${like}))`;
    // 还有没领齐的行
    const open = Prisma.sql`r.status = 'PREPARING' AND EXISTS (
      SELECT 1 FROM jsonb_array_elements(r.items) x JOIN jsonb_array_elements(r.taken) k ON k->>'id' = x->>'id'
      WHERE x->>'productId' IS NOT NULL AND (x->>'quantity')::numeric > (k->>'taken')::numeric)`;
    const where = status === 'all' ? Prisma.sql`true` : open;
    const order = status === 'all' ? Prisma.sql`r.date DESC, r.code DESC` : Prisma.sql`r."needBy" NULLS LAST, r.code`;
    const [found, [count]] = await Promise.all([
      this.db.$queryRaw<(Pick<Sample, 'id' | 'code' | 'status' | 'date' | 'needBy' | 'customerName' | 'items'> & { taken: { id: string; taken: string }[] })[]>`
        SELECT * FROM (${rows}) r WHERE ${where} ORDER BY ${order} LIMIT ${pageSize} OFFSET ${(page - 1) * pageSize}`,
      this.db.$queryRaw<{ total: number }[]>`SELECT count(*)::int AS total FROM (${rows}) r WHERE ${where}`,
    ]);
    return {
      items: found.map((s) => {
        const items = stocked(s);
        const taken = (id: string) => new D(s.taken.find((x) => x.id === id)?.taken ?? 0);
        return {
          id: s.id,
          code: s.code,
          status: s.status,
          date: dayOf(s.date),
          needBy: dayOf(s.needBy),
          customerName: s.customerName,
          products: items.slice(0, 2).map((x) => `${x.productCode} ${x.name}`),
          lineCount: items.length,
          doneLines: items.filter((x) => taken(x.id).greaterThanOrEqualTo(x.quantity)).length,
        };
      }),
      total: count!.total,
    };
  }

  /** 没有收件人、地址和付款方:仓库不需要 */
  async get(id: string) {
    const s = await this.find(this.db, id);
    const items = stocked(s);
    const [taken, products] = await Promise.all([
      takenBySample(this.db, items.map((x) => x.id)),
      this.db.product.findMany({ where: { id: { in: items.map((x) => x.productId!) } }, select: productOption }),
    ]);
    return {
      id: s.id,
      code: s.code,
      status: s.status,
      date: dayOf(s.date),
      needBy: dayOf(s.needBy),
      customerName: s.customerName,
      lines: items.map((x) => {
        const done = taken.get(x.id) ?? new D(0);
        return {
          id: x.id,
          productCode: x.productCode,
          nameZh: x.name,
          nameEn: x.nameEn,
          spec: x.spec,
          unitCode: x.unitCode,
          remark: x.remark,
          product: products.find((p) => p.id === x.productId),
          quantity: x.quantity,
          taken: done.toFixed(),
          remaining: D.max(new D(x.quantity).minus(done), 0).toFixed(),
        };
      }),
    };
  }

  async take(actor: Actor, id: string, body: unknown) {
    const input = parse(shipSchema, body);
    await postOnce(this.db, actor, input.id, async (tx) => {
      await this.find(tx, id);
      // 和修改、作废样品单互斥,同时领两次时也一次一次来
      await tx.$queryRaw`SELECT id FROM "Sample" WHERE id = ${id}::uuid FOR UPDATE`;
      const sample = await this.find(tx, id);
      const items = stocked(sample);
      const products = await tx.product.findMany({ where: { id: { in: items.map((x) => x.productId!) } }, select: { id: true, unitCode: true } });
      const taken = await takenBySample(tx, items.map((x) => x.id));
      const batches = await tx.stockBatch.findMany({
        where: { status: { not: 'PASSED' }, productId: { in: items.map((x) => x.productId!) }, batchNo: { in: input.lines.map((l) => l.batchNo) } },
        select: { productId: true, batchNo: true },
      });
      const moves: NewMove[] = [];
      for (const [i, l] of input.lines.entries()) {
        const path = `lines.${i}`;
        const item = items.find((x) => x.id === l.lineId);
        if (!item) throw fieldError(`${path}.lineId`, 'reference');
        if (products.find((p) => p.id === item.productId)?.unitCode !== item.unitCode) throw new AppError(422, 'unitChanged');
        if (batches.some((b) => b.productId === item.productId && b.batchNo === l.batchNo)) throw fieldError(`${path}.batchNo`, 'batchOnHold');
        const quantity = l.serials.length ? new D(l.serials.length) : new D(l.quantity!);
        const total = sum([taken.get(item.id) ?? new D(0), quantity]);
        if (total.greaterThan(item.quantity)) throw fieldError(`${path}.${l.serials.length ? 'serials' : 'quantity'}`, 'sampleTooMany');
        taken.set(item.id, total);
        moves.push(...splitSerials({ path, productId: item.productId!, locationId: l.locationId, batchNo: l.batchNo, refId: item.id }, l.serials, l.quantity, -1));
      }
      const { code } = await postStock(
        tx,
        actor,
        { id: input.id, kind: 'OUT', date: input.date, partnerName: sample.customerName, sourceId: id, sourceCode: sample.code, remark: input.remark || `样品 ${sample.code}` },
        moves,
      );
      await auditStock(tx, actor, input.id, code, 'CREATE', input.remark);
      await writeAudit(tx, actor, {
        entity: 'samples',
        entityId: id,
        label: `${sample.code} ${sample.customerName}`,
        action: 'SAMPLE_TAKEN',
        changes: { stockDocument: [null, code], items: [null, await describeMoves(tx, input.id)] },
      });
    });
    return this.get(id);
  }

  private async find(client: Db | Tx, id: string) {
    const row = idField().safeParse(id).success ? await client.sample.findUnique({ where: { id } }) : null;
    if (!row || row.status === 'VOID' || stocked(row).length === 0) throw notFound();
    return row;
  }
}

@Controller('sample-stock')
@Need('stock.edit')
export class SampleStockController {
  constructor(private readonly samples: SampleStockService) {}

  @Get()
  list(@Query() query: unknown) {
    return this.samples.list(query);
  }

  @Get(':id')
  get(@Param('id') id: string) {
    return this.samples.get(id);
  }

  @Post(':id/take')
  take(@CurrentActor() actor: Actor, @Param('id') id: string, @Body() body: unknown) {
    return this.samples.take(actor, id, body);
  }
}
