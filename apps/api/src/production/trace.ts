import { Controller, Get, Injectable, Query } from '@nestjs/common';
import { id as idField, shortSerials } from '@erp/shared';
import { z } from 'zod';
import type { Actor } from '../audit.js';
import { CurrentActor, Need } from '../auth/auth.guard.js';
import { Db } from '../db.js';
import { D, dayOf } from '../decimal.js';
import { notFound, parse } from '../errors.js';
import { Prisma } from '../generated/prisma/client.js';
import { canSeePartner } from '../stock/stock.js';

// 追溯:一个批次或序列号从哪里来、用到哪里去。规则见 docs/production.md

const searchQuery = z.object({ q: z.string().trim().toUpperCase().min(1).max(50) });
const traceQuery = z.object({
  productId: idField(),
  batchNo: z.string().trim().toUpperCase().max(50).default(''),
  serialNo: z.string().trim().toUpperCase().max(50).default(''),
});

interface Lot {
  productId: string;
  productCode: string;
  nameZh: string;
  nameEn: string;
  unitCode: string;
  batchNo: string;
  serials: string[];
  quantity: D;
}
/** 树上的一行:一张单据,或者单据里的一批货 */
export interface TraceNode {
  key: string;
  /** 货从这张单来,或者到这张单去 */
  document: { kind: string; code: string; id: string; date: string; partnerName: string; sourceId: string | null; sourceCode: string } | null;
  lot: { productId: string; productCode: string; nameZh: string; nameEn: string; unitCode: string; batchNo: string; serials: string[]; quantity: string } | null;
  children?: TraceNode[];
}
/** 最多往上、往下查几层生产单 */
const MAX_DEPTH = 8;
/** 太多了就停,免得一次请求拖慢系统 */
const MAX_NODES = 2000;

@Injectable()
export class TraceService {
  constructor(private readonly db: Db) {}

  /** 输入批次号或序列号,列出对得上的产品 */
  async search(query: unknown) {
    const { q } = parse(searchQuery, query);
    const rows = await this.db.$queryRaw<{ productId: string; batchNo: string; serialNo: string }[]>`
      SELECT DISTINCT "productId", "batchNo", CASE WHEN "serialNo" LIKE ${q.replace(/[%_\\]/g, '\\$&') + '%'} THEN "serialNo" ELSE '' END AS "serialNo"
      FROM "StockMove"
      WHERE "batchNo" LIKE ${q.replace(/[%_\\]/g, '\\$&') + '%'} OR "serialNo" LIKE ${q.replace(/[%_\\]/g, '\\$&') + '%'}
      ORDER BY 2, 3 LIMIT 50`;
    const products = await this.db.product.findMany({
      where: { id: { in: rows.map((r) => r.productId) } },
      select: { id: true, code: true, nameZh: true, nameEn: true, spec: true, type: true },
    });
    return rows.map((r) => ({ batchNo: r.batchNo, serialNo: r.serialNo, product: products.find((p) => p.id === r.productId)! }));
  }

  async trace(actor: Actor, query: unknown) {
    const { productId, batchNo, serialNo } = parse(traceQuery, query);
    if (!batchNo && !serialNo) throw notFound();
    const budget = { left: MAX_NODES };
    const start = { productId, batchNo, serials: serialNo ? [serialNo] : [] };
    const [sources, uses] = [
      await this.walk(actor, start, 'up', 'up', budget, new Set()),
      await this.walk(actor, start, 'down', 'down', budget, new Set()),
    ];
    return { sources, uses, truncated: budget.left <= 0 };
  }

  /** 一批货的来源(up)或去向(down)。经过生产单时继续往下一层查 */
  private async walk(
    actor: Actor,
    lot: { productId: string; batchNo: string; serials: string[] },
    direction: 'up' | 'down',
    path: string,
    budget: { left: number },
    seen: Set<string>,
    depth = 0,
  ): Promise<TraceNode[]> {
    if (depth >= MAX_DEPTH || budget.left <= 0) return [];
    const up = direction === 'up';
    const kinds = up ? ['IN', 'PURCHASE', 'FINISH', 'CUSTOMER_RETURN'] : ['OUT', 'PURCHASE_RETURN', 'ISSUE', 'SHIPMENT'];
    const documents = await this.db.stockDocument.findMany({
      where: {
        kind: { in: kinds },
        reversalOfId: null,
        reversedBy: null,
        moves: { some: { productId: lot.productId, ...(lot.batchNo && { batchNo: lot.batchNo }), ...(lot.serials.length && { serialNo: { in: lot.serials } }) } },
      },
      orderBy: [{ date: 'asc' }, { code: 'asc' }],
      take: 200,
    });
    const nodes: TraceNode[] = [];
    for (const d of documents) {
      if (budget.left-- <= 0) break;
      const key = `${path}/${d.id}`;
      const own = await this.lots(Prisma.sql`"documentId" = ${d.id}::uuid AND "productId" = ${lot.productId}::uuid`, lot);
      const node: TraceNode = {
        key,
        document: {
          id: d.id, kind: d.kind, code: d.code, date: dayOf(d.date)!, sourceId: d.sourceId, sourceCode: d.sourceCode,
          partnerName: canSeePartner(actor, d.kind) ? d.partnerName : '',
        },
        lot: own[0] ? this.show(own[0]) : null,
      };
      // 生产单:往上看它领了哪些料,往下看它做出了哪些产品。同一张生产单只展开一次
      if (d.sourceId && (d.kind === 'FINISH' || d.kind === 'ISSUE') && !seen.has(d.sourceId)) {
        const next = new Set(seen).add(d.sourceId);
        const lots = await this.lots(
          Prisma.sql`"documentId" IN (
            SELECT id FROM "StockDocument" WHERE "sourceId" = ${d.sourceId}::uuid AND kind IN (${Prisma.join(up ? ['ISSUE', 'MATERIAL_RETURN'] : ['FINISH'])})
          )`,
        );
        node.children = [];
        for (const l of lots) {
          if (budget.left-- <= 0) break;
          const child: TraceNode = { key: `${key}/${l.productId}|${l.batchNo}`, document: null, lot: this.show(l) };
          // 不管批次和序列号的料,查不出具体是哪一批
          if (l.batchNo || l.serials.length) {
            const further = await this.walk(actor, l, direction, child.key, budget, next, depth + 1);
            if (further.length) child.children = further;
          }
          node.children.push(child);
        }
        if (node.children.length === 0) delete node.children;
      }
      nodes.push(node);
    }
    return nodes;
  }

  /** 按产品和批次合计。退回来的已经抵消 */
  private async lots(where: Prisma.Sql, only?: { batchNo: string; serials: string[] }): Promise<Lot[]> {
    const rows = await this.db.$queryRaw<Lot[]>`
      SELECT "productId", "productCode", "nameZh", "nameEn", "unitCode", "batchNo", abs(sum(quantity)) AS quantity,
        array_remove(array_agg("serialNo" ORDER BY "serialNo"), '') AS serials
      FROM (
        SELECT "productId", "productCode", "nameZh", "nameEn", "unitCode", "batchNo", "serialNo", sum(quantity) AS quantity
        FROM "StockMove" WHERE ${where}
          ${only?.batchNo ? Prisma.sql`AND "batchNo" = ${only.batchNo}` : Prisma.empty}
          ${only?.serials.length ? Prisma.sql`AND "serialNo" = ANY(${only.serials})` : Prisma.empty}
        GROUP BY 1, 2, 3, 4, 5, 6, 7 HAVING sum(quantity) <> 0
      ) x GROUP BY 1, 2, 3, 4, 5, 6 ORDER BY "productCode", "batchNo"`;
    return rows.map((r) => ({ ...r, quantity: new D(r.quantity) }));
  }

  private show(l: Lot) {
    return { ...l, serials: shortSerials(l.serials), quantity: l.quantity.toFixed() };
  }
}

@Controller('stock/trace')
@Need('stock.view')
export class TraceController {
  constructor(private readonly tracing: TraceService) {}

  @Get('search')
  search(@Query() query: unknown) {
    return this.tracing.search(query);
  }

  @Get()
  trace(@CurrentActor() actor: Actor, @Query() query: unknown) {
    return this.tracing.trace(actor, query);
  }
}
