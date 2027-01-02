import { Controller, Get, Injectable, Param, Query } from '@nestjs/common';
import { can } from '@erp/shared';
import { z } from 'zod';
import type { Actor } from '../audit.js';
import { CurrentActor, SignedIn } from '../auth/auth.guard.js';
import { ownerScopeSql } from '../auth/scope.js';
import { Db } from '../db.js';
import { forbidden, notFound, parse } from '../errors.js';
import { Prisma } from '../generated/prisma/client.js';

// 资料检查:启用的客户、供应商和成品里,做单据要用却还没填的项目。规则见 docs/phase-1.md

const listQuery = z.object({
  missing: z.string().max(30).optional(),
  q: z.string().trim().max(100).default(''),
  page: z.coerce.number().int().min(1).max(1_000_000).default(1),
  pageSize: z.coerce.number().int().min(1).max(100).default(20),
});
const KINDS = ['products', 'customers', 'suppliers'] as const;
type Kind = (typeof KINDS)[number];
const PERMISSION = { products: 'product.view', customers: 'customer.view', suppliers: 'supplier.view' } as const;

@Injectable()
export class GapsService {
  constructor(private readonly db: Db) {}

  async list(actor: Actor, kind: Kind, query: unknown) {
    if (!KINDS.includes(kind)) throw notFound();
    if (!can(actor.permissions, PERMISSION[kind])) throw forbidden();
    const { missing, q, page, pageSize } = parse(listQuery, query);
    const noEmail = Prisma.sql`NOT EXISTS (SELECT 1 FROM jsonb_array_elements(x.contacts) c WHERE coalesce(c->>'email', '') <> '')`;
    const checks: Record<Kind, Record<string, Prisma.Sql | false>> = {
      products: {
        nameEn: Prisma.sql`x."nameEn" = ''`,
        hsCode: Prisma.sql`x."hsCode" = ''`,
        packing: Prisma.sql`(x."qtyPerCarton" IS NULL OR x."cartonGrossWeight" IS NULL OR x."cartonNetWeight" IS NULL OR x."cartonVolume" IS NULL)`,
        image: Prisma.sql`x."imageId" IS NULL`,
        // 看不到售价或成本的人,也不告诉他有没有填
        price: can(actor.permissions, 'quotation.view') && Prisma.sql`NOT EXISTS (SELECT 1 FROM "ProductPrice" p WHERE p."productId" = x.id)`,
        cost: can(actor.permissions, 'sales.margin') && Prisma.sql`NOT EXISTS (SELECT 1 FROM "ProductCost" p WHERE p."productId" = x.id)`,
      },
      customers: {
        paymentTermId: Prisma.sql`x."paymentTermId" IS NULL`,
        tradeTerm: Prisma.sql`x."tradeTerm" IS NULL`,
        email: noEmail,
        addresses: Prisma.sql`jsonb_array_length(x.addresses) = 0`,
      },
      suppliers: {
        paymentTermId: Prisma.sql`x."paymentTermId" IS NULL`,
        contacts: Prisma.sql`jsonb_array_length(x.contacts) = 0`,
        bankAccounts: Prisma.sql`jsonb_array_length(x."bankAccounts") = 0`,
      },
    };
    const parts = Object.entries(checks[kind]).flatMap(([name, when]) => (when ? [Prisma.sql`CASE WHEN ${when} THEN ${name} END`] : []));
    const source = {
      products: Prisma.sql`SELECT x.id, x.code, x."nameZh", x."nameEn", x.type, x."imageId",
        EXISTS (SELECT 1 FROM "SalesLine" l JOIN "SalesDocument" d ON d.id = l."documentId" AND d.status IN ('EFFECTIVE', 'DONE') WHERE l."productId" = x.id) AS used, ${this.array(parts)}
        FROM "Product" x WHERE x.active AND x.type = 'FINISHED'`,
      customers: Prisma.sql`SELECT x.id, x.code, x.name AS "nameZh", x.name AS "nameEn", NULL::text AS type, NULL::uuid AS "imageId",
        EXISTS (SELECT 1 FROM "SalesDocument" d WHERE d."customerId" = x.id AND d.status IN ('EFFECTIVE', 'DONE')) AS used, ${this.array(parts)}
        FROM "Customer" x JOIN "User" u ON u.id = x."ownerId" WHERE x.active AND ${ownerScopeSql(actor, 'customer', Prisma.sql`u`)}`,
      suppliers: Prisma.sql`SELECT x.id, x.code, x.name AS "nameZh", coalesce(nullif(x."nameEn", ''), x.name) AS "nameEn", NULL::text AS type, NULL::uuid AS "imageId",
        EXISTS (SELECT 1 FROM "PurchaseOrder" d WHERE d."supplierId" = x.id AND d.status IN ('EFFECTIVE', 'DONE')) AS used, ${this.array(parts)}
        FROM "Supplier" x WHERE x.active`,
    }[kind];
    const like = `%${q.replace(/[\\%_]/g, '\\$&')}%`;
    const found = Prisma.sql`g AS (SELECT * FROM (${source}) s WHERE cardinality(missing) > 0 AND (code ILIKE ${like} OR "nameZh" ILIKE ${like} OR "nameEn" ILIKE ${like}))`;
    const [items, counts] = await Promise.all([
      this.db.$queryRaw<{ total: number }[]>`
        WITH ${found} SELECT *, (count(*) OVER ())::int AS total FROM g
        WHERE ${missing ? Prisma.sql`${missing} = ANY(missing)` : Prisma.sql`true`}
        ORDER BY used DESC, cardinality(missing) DESC, code LIMIT ${pageSize} OFFSET ${(page - 1) * pageSize}`,
      this.db.$queryRaw<{ name: string; count: number }[]>`
        WITH ${found} SELECT m AS name, count(*)::int AS count FROM g, unnest(missing) m GROUP BY 1 ORDER BY 2 DESC, 1`,
    ]);
    return { items: items.map(({ total: _, ...r }) => r), total: items[0]?.total ?? 0, counts };
  }

  private array(parts: Prisma.Sql[]) {
    return Prisma.sql`array_remove(ARRAY[${Prisma.join(parts)}]::text[], NULL) AS missing`;
  }
}

/** 权限跟资料种类走,在服务里检查 */
@Controller('master-gaps')
@SignedIn()
export class GapsController {
  constructor(private readonly gaps: GapsService) {}

  @Get(':kind')
  list(@CurrentActor() actor: Actor, @Param('kind') kind: Kind, @Query() query: unknown) {
    return this.gaps.list(actor, kind, query);
  }
}
