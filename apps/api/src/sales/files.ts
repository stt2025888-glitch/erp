import { Controller, Get, HttpCode, Injectable, Param, Post, Query, Req, StreamableFile } from '@nestjs/common';
import { can, id as idField, QUALITY_FILE_MAX, SALES_FILE_COUNT, SALES_PERMISSION, text, type SalesKind } from '@erp/shared';
import type { Request } from 'express';
import { z } from 'zod';
import { writeAudit, type Actor } from '../audit.js';
import { CurrentActor, SignedIn } from '../auth/auth.guard.js';
import { Db, type Tx } from '../db.js';
import { AppError, conflict, forbidden, notFound, parse } from '../errors.js';
import { disposition, sniffDocument } from '../files.js';
import { SalesService } from './sales.js';

// 报价单和订单的附件。能看单据就能看附件,能改单据就能添加和移除。规则见 docs/sales.md

const uploadQuery = z.object({ id: idField(), name: text(200) });
const fields = { id: true, name: true, mime: true, size: true, createdByName: true, createdAt: true } as const;

@Injectable()
export class SalesFilesService {
  constructor(
    private readonly db: Db,
    private readonly sales: SalesService,
  ) {}

  async list(actor: Actor, kind: SalesKind, documentId: string) {
    await this.document(this.db, actor, kind, documentId, 'view');
    return this.db.salesFile.findMany({ where: { documentId, removedAt: null }, select: fields, orderBy: [{ createdAt: 'asc' }, { id: 'asc' }] });
  }

  async add(actor: Actor, kind: SalesKind, documentId: string, query: unknown, content: unknown) {
    const { id, name } = parse(uploadQuery, query);
    const mime = Buffer.isBuffer(content) ? sniffDocument(content) : null;
    if (!mime) throw new AppError(422, 'salesFileType');
    const bytes = new Uint8Array(content as Buffer);
    if (bytes.length > QUALITY_FILE_MAX) throw new AppError(413, 'tooLarge');
    return this.db.$transaction(async (tx) => {
      const doc = await this.lock(tx, actor, kind, documentId);
      const repeated = await tx.salesFile.findUnique({ where: { id }, select: { documentId: true, createdById: true } });
      if (repeated) {
        if (repeated.documentId !== documentId || repeated.createdById !== actor.id) throw conflict();
        return { id };
      }
      if ((await tx.salesFile.count({ where: { documentId, removedAt: null } })) >= SALES_FILE_COUNT) throw new AppError(422, 'salesFileCount');
      await tx.salesFile.create({ data: { id, documentId, name, mime, size: bytes.length, content: bytes, createdById: actor.id, createdByName: actor.name } });
      await this.audit(tx, actor, kind, doc, 'FILE_ADD', [null, name]);
      return { id };
    });
  }

  async file(actor: Actor, kind: SalesKind, documentId: string, id: string) {
    await this.document(this.db, actor, kind, documentId, 'view');
    if (!idField().safeParse(id).success) throw notFound();
    const file = await this.db.salesFile.findFirst({ where: { id, documentId, removedAt: null } });
    if (!file) throw notFound();
    return new StreamableFile(file.content, { type: file.mime, disposition: disposition(file) });
  }

  async remove(actor: Actor, kind: SalesKind, documentId: string, id: string) {
    if (!idField().safeParse(id).success) throw notFound();
    return this.db.$transaction(async (tx) => {
      const doc = await this.lock(tx, actor, kind, documentId);
      const file = await tx.salesFile.findFirst({ where: { id, documentId, removedAt: null }, select: { name: true } });
      if (!file) throw notFound();
      await tx.salesFile.update({ where: { id }, data: { removedAt: new Date(), removedByName: actor.name }, select: { id: true } });
      await this.audit(tx, actor, kind, doc, 'FILE_REMOVE', [file.name, null]);
      return { id };
    });
  }

  private async document(client: Db | Tx, actor: Actor, kind: SalesKind, id: string, action: 'view' | 'edit') {
    if (!Object.hasOwn(SALES_PERMISSION, kind)) throw notFound();
    if (!can(actor.permissions, `${SALES_PERMISSION[kind]}.${action}`)) throw forbidden();
    return this.sales.find(client, actor, kind, id);
  }

  /** 锁住单据,同时上传几个时数量才不会超,也不会加到刚作废的单据上 */
  private async lock(tx: Tx, actor: Actor, kind: SalesKind, id: string) {
    if (!idField().safeParse(id).success) throw notFound();
    await tx.$queryRaw`SELECT id FROM "SalesDocument" WHERE id = ${id}::uuid FOR NO KEY UPDATE`;
    const doc = await this.document(tx, actor, kind, id, 'edit');
    if (doc.status === 'VOID') throw new AppError(422, 'salesStatus');
    return doc;
  }

  private audit(tx: Tx, actor: Actor, kind: SalesKind, doc: { id: string; code: string; customerName: string }, action: string, file: [string | null, string | null]) {
    return writeAudit(tx, actor, { entity: kind, entityId: doc.id, label: `${doc.code} ${doc.customerName}`, action, changes: { file } });
  }
}

/** 权限跟单据种类走,在 document() 里检查 */
@Controller('sales-files/:kind/:documentId')
export class SalesFilesController {
  constructor(private readonly files: SalesFilesService) {}

  @SignedIn()
  @Get()
  list(@CurrentActor() actor: Actor, @Param('kind') kind: SalesKind, @Param('documentId') documentId: string) {
    return this.files.list(actor, kind, documentId);
  }

  @SignedIn()
  @Post()
  add(@CurrentActor() actor: Actor, @Param('kind') kind: SalesKind, @Param('documentId') documentId: string, @Query() query: unknown, @Req() req: Request) {
    return this.files.add(actor, kind, documentId, query, req.body);
  }

  @SignedIn()
  @Get(':id')
  file(@CurrentActor() actor: Actor, @Param('kind') kind: SalesKind, @Param('documentId') documentId: string, @Param('id') id: string) {
    return this.files.file(actor, kind, documentId, id);
  }

  @SignedIn()
  @Post(':id/remove')
  @HttpCode(200)
  remove(@CurrentActor() actor: Actor, @Param('kind') kind: SalesKind, @Param('documentId') documentId: string, @Param('id') id: string) {
    return this.files.remove(actor, kind, documentId, id);
  }
}
