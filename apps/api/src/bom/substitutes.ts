import { Body, Controller, Get, HttpCode, Injectable, Param, Post } from '@nestjs/common';
import { id as idField, substituteSchema } from '@erp/shared';
import { writeAudit, type Actor } from '../audit.js';
import { CurrentActor, Need } from '../auth/auth.guard.js';
import { Db, type Tx } from '../db.js';
import { conflict, fieldError, notFound, parse } from '../errors.js';

// 替代料:缺料时可以用哪种料顶上。只给人参考,不会自动换。登记后不能改,停用再登记新的。规则见 docs/bom.md

const productFields = { id: true, code: true, nameZh: true, nameEn: true, spec: true, type: true, imageId: true, unitCode: true, active: true } as const;

/** 这些料现在有效的替代料,停用的产品不算 */
export const substitutesOf = (client: Db | Tx, materialIds: string[]) =>
  client.materialSubstitute.findMany({
    where: { materialId: { in: materialIds }, stoppedAt: null, substitute: { active: true } },
    select: { materialId: true, ratio: true, substitute: { select: productFields } },
    orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
  });

@Injectable()
export class SubstitutesService {
  constructor(private readonly db: Db) {}

  async list(materialId: string) {
    if (!idField().safeParse(materialId).success) throw notFound();
    const rows = await this.db.materialSubstitute.findMany({
      where: { materialId },
      omit: { createdById: true },
      include: { substitute: { select: productFields } },
      orderBy: [{ createdAt: 'desc' }, { id: 'asc' }],
    });
    return rows.map((r) => ({ ...r, ratio: r.ratio.toFixed() }));
  }

  async add(actor: Actor, materialId: string, body: unknown) {
    const input = parse(substituteSchema, body);
    return this.db.$transaction(async (tx) => {
      const material = await this.lock(tx, materialId);
      const same = await tx.materialSubstitute.findUnique({ where: { id: input.id } });
      if (same) {
        if (same.materialId !== materialId || same.createdById !== actor.id) throw conflict();
        return { id: same.id };
      }
      if (input.substituteId === materialId) throw fieldError('substituteId', 'bomSameMaterial');
      const other = await tx.product.findUnique({ where: { id: input.substituteId }, select: { code: true, active: true } });
      if (!other?.active) throw fieldError('substituteId', 'reference');
      if (await tx.materialSubstitute.count({ where: { materialId, substituteId: input.substituteId, stoppedAt: null } })) throw fieldError('substituteId', 'duplicate');
      await tx.materialSubstitute.create({ data: { ...input, materialId, createdById: actor.id, createdByName: actor.name } });
      await writeAudit(tx, actor, {
        entity: 'substitutes',
        entityId: materialId,
        label: `${material.code} ${material.nameZh}`,
        action: 'CREATE',
        changes: { substitute: [null, other.code], ratio: [null, input.ratio], ...(input.note && { note: [null, input.note] }) },
      });
      return { id: input.id };
    });
  }

  async stop(actor: Actor, materialId: string, id: string) {
    if (!idField().safeParse(id).success) throw notFound();
    return this.db.$transaction(async (tx) => {
      const material = await this.lock(tx, materialId);
      const row = await tx.materialSubstitute.findFirst({ where: { id, materialId }, include: { substitute: { select: { code: true } } } });
      if (!row) throw notFound();
      if (row.stoppedAt) throw conflict();
      await tx.materialSubstitute.update({ where: { id }, data: { stoppedAt: new Date(), stoppedByName: actor.name } });
      await writeAudit(tx, actor, {
        entity: 'substitutes',
        entityId: materialId,
        label: `${material.code} ${material.nameZh}`,
        action: 'DEACTIVATE',
        changes: { substitute: [row.substitute.code, null], ratio: [row.ratio.toFixed(), null] },
      });
      return { id };
    });
  }

  /** 锁住这种料,同时登记同一对时不会重复 */
  private async lock(tx: Tx, id: string) {
    if (!idField().safeParse(id).success) throw notFound();
    await tx.$queryRaw`SELECT id FROM "Product" WHERE id = ${id}::uuid FOR NO KEY UPDATE`;
    const material = await tx.product.findUnique({ where: { id }, select: { code: true, nameZh: true } });
    if (!material) throw notFound();
    return material;
  }
}

@Controller('substitutes')
export class SubstitutesController {
  constructor(private readonly substitutes: SubstitutesService) {}

  @Need('bom.view')
  @Get(':materialId')
  list(@Param('materialId') materialId: string) {
    return this.substitutes.list(materialId);
  }

  @Need('bom.edit')
  @Post(':materialId')
  add(@CurrentActor() actor: Actor, @Param('materialId') materialId: string, @Body() body: unknown) {
    return this.substitutes.add(actor, materialId, body);
  }

  @Need('bom.edit')
  @Post(':materialId/:id/stop')
  @HttpCode(200)
  stop(@CurrentActor() actor: Actor, @Param('materialId') materialId: string, @Param('id') id: string) {
    return this.substitutes.stop(actor, materialId, id);
  }
}
