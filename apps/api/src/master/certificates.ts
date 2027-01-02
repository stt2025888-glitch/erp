import { Controller, Get, HttpCode, Injectable, Param, Post, Query, Req, StreamableFile } from '@nestjs/common';
import { can, CERTIFICATE_AHEAD, CERTIFICATE_OWNERS, certificateSchema, day, id as idField, QUALITY_FILE_MAX, SALES_FILE_COUNT, text, type CertificateOwner } from '@erp/shared';
import type { Request } from 'express';
import { z } from 'zod';
import { writeAudit, type Actor } from '../audit.js';
import { CurrentActor, SignedIn } from '../auth/auth.guard.js';
import { ownerScopeSql } from '../auth/scope.js';
import { Db, type Tx } from '../db.js';
import { addDays, dayOf } from '../decimal.js';
import { AppError, conflict, forbidden, notFound, parse } from '../errors.js';
import { disposition, sniffDocument } from '../files.js';
import { Prisma } from '../generated/prisma/client.js';
import { MasterService } from './master.service.js';

// 客户、供应商和产品的证书、合同,到期前提醒。能看资料就能看,能改资料就能加和移除。规则见 docs/phase-1.md

const KINDS = {
  customers: { permission: 'customer', table: 'Customer', key: 'customerId' },
  suppliers: { permission: 'supplier', table: 'Supplier', key: 'supplierId' },
  products: { permission: 'product', table: 'Product', key: 'productId' },
} as const;
const uploadQuery = z.object({ id: idField(), name: text(200) });
const dueQuery = z.object({ today: day().default(() => dayOf(new Date())!), pageSize: z.coerce.number().int().min(1).max(100).default(5) });
const fields = { id: true, title: true, expiresOn: true, name: true, mime: true, size: true, createdByName: true, createdAt: true } as const;
const label = (row: Record<string, unknown>) => `${row.code} ${row.name || row.nameZh || row.nameEn || ''}`.trim();

@Injectable()
export class CertificatesService {
  constructor(
    private readonly db: Db,
    private readonly master: MasterService,
  ) {}

  async list(actor: Actor, kind: CertificateOwner, ownerId: string) {
    await this.owner(actor, kind, ownerId, 'view');
    const rows = await this.db.certificate.findMany({ where: { [KINDS[kind].key]: ownerId, removedAt: null }, select: fields, orderBy: [{ title: 'asc' }, { expiresOn: 'desc' }, { id: 'asc' }] });
    return rows.map((r) => ({ ...r, expiresOn: dayOf(r.expiresOn) }));
  }

  /** 快到期和已经到期的。同一份资料里同名的证书有更晚到期(或不会到期)的,旧的就不再提醒 */
  async due(actor: Actor, query: unknown) {
    const { today, pageSize } = parse(dueQuery, query);
    const mine = CERTIFICATE_OWNERS.filter((k) => can(actor.permissions, `${KINDS[k].permission}.edit`));
    if (mine.length === 0) return { items: [], total: 0 };
    const visible = {
      customers: Prisma.sql`(cu.active AND ${ownerScopeSql(actor, 'customer', Prisma.sql`u`)})`,
      suppliers: Prisma.sql`su.active`,
      products: Prisma.sql`pr.active`,
    };
    const rows = await this.db.$queryRaw<{ total: number }[]>`
      SELECT c.id, c.title, c."expiresOn"::text AS "expiresOn",
        CASE WHEN c."customerId" IS NOT NULL THEN 'customers' WHEN c."supplierId" IS NOT NULL THEN 'suppliers' ELSE 'products' END AS kind,
        coalesce(c."customerId", c."supplierId", c."productId") AS "ownerId",
        coalesce(cu.code, su.code, pr.code) AS code, coalesce(cu.name, su.name, pr."nameZh") AS "ownerName",
        (count(*) OVER ())::int AS total
      FROM "Certificate" c
      LEFT JOIN "Customer" cu ON cu.id = c."customerId" LEFT JOIN "User" u ON u.id = cu."ownerId"
      LEFT JOIN "Supplier" su ON su.id = c."supplierId"
      LEFT JOIN "Product" pr ON pr.id = c."productId"
      WHERE c."removedAt" IS NULL AND c."expiresOn" <= ${addDays(today, CERTIFICATE_AHEAD)}::date
        AND (${Prisma.join(mine.map((k) => visible[k]), ' OR ')})
        AND NOT EXISTS (
          SELECT 1 FROM "Certificate" n
          WHERE n."removedAt" IS NULL AND n.title = c.title AND (n."expiresOn" IS NULL OR n."expiresOn" > c."expiresOn")
            AND (n."customerId" = c."customerId" OR n."supplierId" = c."supplierId" OR n."productId" = c."productId"))
      ORDER BY c."expiresOn", c.id
      LIMIT ${pageSize}`;
    return { items: rows.map(({ total: _, ...r }) => r), total: rows[0]?.total ?? 0 };
  }

  async add(actor: Actor, kind: CertificateOwner, ownerId: string, query: unknown, content: unknown) {
    const { id, name } = parse(uploadQuery, query);
    const { title, expiresOn } = parse(certificateSchema, query);
    const mime = Buffer.isBuffer(content) ? sniffDocument(content) : null;
    if (!mime) throw new AppError(422, 'salesFileType');
    const bytes = new Uint8Array(content as Buffer);
    if (bytes.length > QUALITY_FILE_MAX) throw new AppError(413, 'tooLarge');
    await this.owner(actor, kind, ownerId, 'edit');
    return this.db.$transaction(async (tx) => {
      const owner = await this.lock(tx, actor, kind, ownerId);
      const key = KINDS[kind].key;
      const same = await tx.certificate.findUnique({ where: { id }, omit: { content: true } });
      if (same) {
        if (same[key] !== ownerId || same.createdById !== actor.id) throw conflict();
        return { id };
      }
      if ((await tx.certificate.count({ where: { [key]: ownerId, removedAt: null } })) >= SALES_FILE_COUNT) throw new AppError(422, 'salesFileCount');
      await tx.certificate.create({
        data: { id, [key]: ownerId, title, expiresOn: expiresOn ? new Date(`${expiresOn}T00:00:00Z`) : null, name, mime, size: bytes.length, content: bytes, createdById: actor.id, createdByName: actor.name },
        select: { id: true },
      });
      await writeAudit(tx, actor, { entity: kind, entityId: ownerId, label: label(owner), action: 'CERT_ADD', changes: { certTitle: [null, title], expiresOn: [null, expiresOn], file: [null, name] } });
      return { id };
    });
  }

  async file(actor: Actor, kind: CertificateOwner, ownerId: string, id: string) {
    await this.owner(actor, kind, ownerId, 'view');
    if (!idField().safeParse(id).success) throw notFound();
    const file = await this.db.certificate.findFirst({ where: { id, [KINDS[kind].key]: ownerId, removedAt: null } });
    if (!file) throw notFound();
    return new StreamableFile(file.content, { type: file.mime, disposition: disposition(file) });
  }

  async remove(actor: Actor, kind: CertificateOwner, ownerId: string, id: string) {
    await this.owner(actor, kind, ownerId, 'edit');
    if (!idField().safeParse(id).success) throw notFound();
    return this.db.$transaction(async (tx) => {
      const owner = await this.lock(tx, actor, kind, ownerId);
      const row = await tx.certificate.findFirst({ where: { id, [KINDS[kind].key]: ownerId, removedAt: null }, select: fields });
      if (!row) throw notFound();
      await tx.certificate.update({ where: { id }, data: { removedAt: new Date(), removedByName: actor.name }, select: { id: true } });
      await writeAudit(tx, actor, { entity: kind, entityId: ownerId, label: label(owner), action: 'CERT_REMOVE', changes: { certTitle: [row.title, null], expiresOn: [dayOf(row.expiresOn), null], file: [row.name, null] } });
      return { id };
    });
  }

  private async owner(actor: Actor, kind: CertificateOwner, id: string, action: 'view' | 'edit') {
    if (!Object.hasOwn(KINDS, kind)) throw notFound();
    if (!can(actor.permissions, `${KINDS[kind].permission}.${action}`)) throw forbidden();
    return this.master.get(kind, actor, id);
  }

  /** 锁住资料,同时上传几个时数量不会超 */
  private async lock(tx: Tx, actor: Actor, kind: CertificateOwner, id: string) {
    await tx.$queryRaw`SELECT id FROM ${Prisma.raw(`"${KINDS[kind].table}"`)} WHERE id = ${id}::uuid FOR NO KEY UPDATE`;
    return this.master.get(kind, actor, id, tx);
  }
}

/** 权限跟资料种类走,在服务里检查 */
@Controller('certificates')
@SignedIn()
export class CertificatesController {
  constructor(private readonly certificates: CertificatesService) {}

  @Get('due')
  due(@CurrentActor() actor: Actor, @Query() query: unknown) {
    return this.certificates.due(actor, query);
  }

  @Get(':kind/:ownerId')
  list(@CurrentActor() actor: Actor, @Param('kind') kind: CertificateOwner, @Param('ownerId') ownerId: string) {
    return this.certificates.list(actor, kind, ownerId);
  }

  @Post(':kind/:ownerId')
  add(@CurrentActor() actor: Actor, @Param('kind') kind: CertificateOwner, @Param('ownerId') ownerId: string, @Query() query: unknown, @Req() req: Request) {
    return this.certificates.add(actor, kind, ownerId, query, req.body);
  }

  @Get(':kind/:ownerId/:id')
  file(@CurrentActor() actor: Actor, @Param('kind') kind: CertificateOwner, @Param('ownerId') ownerId: string, @Param('id') id: string) {
    return this.certificates.file(actor, kind, ownerId, id);
  }

  @Post(':kind/:ownerId/:id/remove')
  @HttpCode(200)
  remove(@CurrentActor() actor: Actor, @Param('kind') kind: CertificateOwner, @Param('ownerId') ownerId: string, @Param('id') id: string) {
    return this.certificates.remove(actor, kind, ownerId, id);
  }
}
