import { Body, Controller, Get, Header, HttpCode, Injectable, Param, Post, Query, Req, StreamableFile } from '@nestjs/common';
import { can, COMPANY_IMAGES, id as idField, PRODUCT_IMAGE_MAX, PRODUCT_IMAGE_TYPES, text } from '@erp/shared';
import type { Request } from 'express';
import { z } from 'zod';
import { writeAudit, type Actor } from '../audit.js';
import { CurrentActor, Need, SignedIn } from '../auth/auth.guard.js';
import { Db, type Tx } from '../db.js';
import { AppError, conflict, forbidden, notFound, parse } from '../errors.js';
import { sniff } from '../files.js';

// 打印单据用的公司标志和印章。换图时旧的留着给以前的单据用。规则见 docs/sales.md

const target = { kind: z.enum(COMPANY_IMAGES), version: z.coerce.number().int().min(1) };
const uploadQuery = z.object({ ...target, id: idField(), name: text(200) });
const removeInput = z.object(target);
const FIELD = { LOGO: 'logoId', SEAL: 'sealId' } as const;

@Injectable()
export class CompanyImagesService {
  constructor(private readonly db: Db) {}

  async upload(actor: Actor, query: unknown, content: unknown) {
    const { id, name, kind, version } = parse(uploadQuery, query);
    const mime = Buffer.isBuffer(content) ? sniff(content) : null;
    if (!mime || !(PRODUCT_IMAGE_TYPES as readonly string[]).includes(mime)) throw new AppError(422, 'fileType');
    const bytes = new Uint8Array(content as Buffer);
    if (bytes.length > PRODUCT_IMAGE_MAX) throw new AppError(413, 'tooLarge');
    return this.db.$transaction(async (tx) => {
      const company = await this.lock(tx);
      const repeated = await tx.companyImage.findUnique({ where: { id }, select: { kind: true, createdById: true } });
      if (repeated) {
        if (repeated.kind !== kind || repeated.createdById !== actor.id) throw conflict();
        return { version: company.version };
      }
      if (company.version !== version) throw conflict();
      await tx.companyImage.create({ data: { id, kind, name, mime, size: bytes.length, content: bytes, createdById: actor.id, createdByName: actor.name } });
      return this.change(tx, actor, company, kind, { id, name });
    });
  }

  async remove(actor: Actor, body: unknown) {
    const { kind, version } = parse(removeInput, body);
    return this.db.$transaction(async (tx) => {
      const company = await this.lock(tx);
      if (company.version !== version) throw conflict();
      return company[FIELD[kind]] ? this.change(tx, actor, company, kind, null) : { version };
    });
  }

  /** 印章只给能打印单据的人和管理公司资料的人看 */
  async image(actor: Actor, id: string) {
    if (!(['company.view', 'quotation.view', 'order.view', 'purchase.view', 'shipment.view'] as const).some((p) => can(actor.permissions, p))) throw forbidden();
    if (!idField().safeParse(id).success) throw notFound();
    const file = await this.db.companyImage.findUnique({ where: { id } });
    if (!file) throw notFound();
    return new StreamableFile(file.content, { type: file.mime, disposition: 'inline' });
  }

  private async lock(tx: Tx) {
    await tx.$queryRaw`SELECT id FROM "Company" WHERE id = 1 FOR UPDATE`;
    const name = { select: { name: true } };
    return tx.company.findUniqueOrThrow({ where: { id: 1 }, include: { logo: name, seal: name } });
  }

  private async change(
    tx: Tx,
    actor: Actor,
    company: Awaited<ReturnType<CompanyImagesService['lock']>>,
    kind: (typeof COMPANY_IMAGES)[number],
    image: { id: string; name: string } | null,
  ) {
    const field = FIELD[kind];
    const { version } = await tx.company.update({ where: { id: 1 }, data: { [field]: image?.id ?? null, version: { increment: 1 } } });
    await writeAudit(tx, actor, {
      entity: 'company',
      entityId: '1',
      label: company.nameZh,
      action: 'UPDATE',
      changes: { [field]: [(kind === 'LOGO' ? company.logo : company.seal)?.name ?? null, image?.name ?? null] },
    });
    return { version };
  }
}

@Controller('company-images')
export class CompanyImagesController {
  constructor(private readonly images: CompanyImagesService) {}

  @Need('company.edit')
  @Post()
  upload(@CurrentActor() actor: Actor, @Query() query: unknown, @Req() req: Request) {
    return this.images.upload(actor, query, req.body);
  }

  @Need('company.edit')
  @Post('remove')
  @HttpCode(200)
  remove(@CurrentActor() actor: Actor, @Body() body: unknown) {
    return this.images.remove(actor, body);
  }

  // 同一个 id 的内容永远不变,浏览器可以一直用自己存的
  @SignedIn()
  @Header('Cache-Control', 'private, max-age=31536000, immutable')
  @Get(':id')
  image(@CurrentActor() actor: Actor, @Param('id') id: string) {
    return this.images.image(actor, id);
  }
}
