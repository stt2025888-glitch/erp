import { Body, Controller, Get, Header, HttpCode, Injectable, Param, Post, Query, Req, StreamableFile } from '@nestjs/common';
import { can, id as idField, PRODUCT_IMAGE_MAX, PRODUCT_IMAGE_TYPES, text } from '@erp/shared';
import type { Request } from 'express';
import { z } from 'zod';
import { writeAudit, type Actor } from '../audit.js';
import { CurrentActor, Need, SignedIn } from '../auth/auth.guard.js';
import { Db, type Tx } from '../db.js';
import { AppError, conflict, forbidden, notFound, parse } from '../errors.js';
import { sniff } from '../files.js';

// 产品图片。每个产品一张,换图时旧的留着给以前的单据用。规则见 docs/phase-1.md

const target = { productId: idField(), version: z.coerce.number().int().min(1) };
const uploadQuery = z.object({ ...target, id: idField(), name: text(200) });
const removeInput = z.object(target);

@Injectable()
export class ProductImagesService {
  constructor(private readonly db: Db) {}

  async upload(actor: Actor, query: unknown, content: unknown) {
    const { id, name, productId, version } = parse(uploadQuery, query);
    const mime = Buffer.isBuffer(content) ? sniff(content) : null;
    if (!mime || !(PRODUCT_IMAGE_TYPES as readonly string[]).includes(mime)) throw new AppError(422, 'fileType');
    const bytes = new Uint8Array(content as Buffer);
    if (bytes.length > PRODUCT_IMAGE_MAX) throw new AppError(413, 'tooLarge');
    return this.db.$transaction(async (tx) => {
      const product = await this.lock(tx, productId);
      const repeated = await tx.productImage.findUnique({ where: { id }, select: { productId: true, createdById: true } });
      if (repeated) {
        if (repeated.productId !== productId || repeated.createdById !== actor.id) throw conflict();
        return { imageId: product.imageId, version: product.version };
      }
      if (product.version !== version) throw conflict();
      await tx.productImage.create({
        data: { id, productId, name, mime, size: bytes.length, content: bytes, createdById: actor.id, createdByName: actor.name },
      });
      return this.change(tx, actor, product, { id, name });
    });
  }

  async remove(actor: Actor, body: unknown) {
    const { productId, version } = parse(removeInput, body);
    return this.db.$transaction(async (tx) => {
      const product = await this.lock(tx, productId);
      if (product.version !== version) throw conflict();
      if (!product.imageId) return { imageId: null, version };
      return this.change(tx, actor, product, null);
    });
  }

  /** 产品资料、报价和订单里都会显示,所以能看其中一种就能看图 */
  async image(actor: Actor, id: string) {
    if (!(['product.view', 'quotation.view', 'order.view'] as const).some((p) => can(actor.permissions, p))) throw forbidden();
    if (!idField().safeParse(id).success) throw notFound();
    const file = await this.db.productImage.findUnique({ where: { id } });
    if (!file) throw notFound();
    return new StreamableFile(file.content, { type: file.mime, disposition: 'inline' });
  }

  private async lock(tx: Tx, id: string) {
    await tx.$queryRaw`SELECT id FROM "Product" WHERE id = ${id}::uuid FOR UPDATE`;
    const row = await tx.product.findUnique({ where: { id }, include: { image: { select: { name: true } } } });
    if (!row) throw notFound();
    return row;
  }

  private async change(
    tx: Tx,
    actor: Actor,
    product: Awaited<ReturnType<ProductImagesService['lock']>>,
    image: { id: string; name: string } | null,
  ) {
    const { imageId, version } = await tx.product.update({
      where: { id: product.id },
      data: { imageId: image?.id ?? null, version: { increment: 1 } },
    });
    await writeAudit(tx, actor, {
      entity: 'products',
      entityId: product.id,
      label: `${product.code} ${product.nameZh}`,
      action: 'UPDATE',
      changes: { image: [product.image?.name ?? null, image?.name ?? null] },
    });
    return { imageId, version };
  }
}

@Controller('product-images')
export class ProductImagesController {
  constructor(private readonly images: ProductImagesService) {}

  @Need('product.edit')
  @Post()
  upload(@CurrentActor() actor: Actor, @Query() query: unknown, @Req() req: Request) {
    return this.images.upload(actor, query, req.body);
  }

  @Need('product.edit')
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
