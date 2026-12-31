import { Body, Controller, HttpCode, Injectable, Param, Post } from '@nestjs/common';
import { id as idField, lossSchema } from '@erp/shared';
import { z } from 'zod';
import { writeAudit, type Actor } from '../audit.js';
import { CurrentActor, Need } from '../auth/auth.guard.js';
import { Db, type Tx } from '../db.js';
import { AppError, conflict, notFound, parse } from '../errors.js';
import { SalesService } from './sales.js';

// 报价没成交:记下原因,不再提醒,也不能转订单。客户回头时可以取消。规则见 docs/sales.md

const createInput = z.object({ id: idField() });

@Injectable()
export class LossService {
  constructor(
    private readonly db: Db,
    private readonly sales: SalesService,
  ) {}

  async mark(actor: Actor, quotationId: string, body: unknown) {
    const { id } = parse(createInput, body);
    const { reason, note } = parse(lossSchema, body);
    return this.db.$transaction(async (tx) => {
      const doc = await this.lock(tx, actor, quotationId);
      const same = await tx.quotationLoss.findUnique({ where: { id } });
      if (same) {
        if (same.documentId !== quotationId || same.createdById !== actor.id) throw conflict();
        return { id };
      }
      if (doc.status !== 'EFFECTIVE') throw new AppError(422, 'salesStatus');
      if (doc.changes.some((c) => c.status === 'PENDING')) throw new AppError(422, 'salesChangePending');
      if (doc.orders.some((o) => o.status !== 'VOID')) throw new AppError(422, 'quotationHasOrders');
      if (doc.losses.length) throw conflict();
      await tx.quotationLoss.create({ data: { id, documentId: quotationId, reason, note, createdById: actor.id, createdByName: actor.name } });
      await this.audit(tx, actor, doc, 'LOST', { lossReason: [null, reason], note: [null, note] });
      return { id };
    });
  }

  async undo(actor: Actor, quotationId: string) {
    return this.db.$transaction(async (tx) => {
      const doc = await this.lock(tx, actor, quotationId);
      const loss = doc.losses[0];
      if (!loss) throw conflict();
      await tx.quotationLoss.update({ where: { id: loss.id }, data: { status: 'UNDONE', undoneByName: actor.name, undoneAt: new Date() } });
      await this.audit(tx, actor, doc, 'LOST_UNDO', { lossReason: [loss.reason, null] });
      return { id: loss.id };
    });
  }

  /** 和转订单互斥,不然可能一边标没成交一边转出订单 */
  private async lock(tx: Tx, actor: Actor, id: string) {
    if (!idField().safeParse(id).success) throw notFound();
    await tx.$queryRaw`SELECT id FROM "SalesDocument" WHERE id = ${id}::uuid FOR UPDATE`;
    return this.sales.find(tx, actor, 'quotations', id);
  }

  private audit(tx: Tx, actor: Actor, doc: { id: string; code: string; customerName: string }, action: string, changes: Record<string, [unknown, unknown]>) {
    return writeAudit(tx, actor, { entity: 'quotations', entityId: doc.id, label: `${doc.code} ${doc.customerName}`, action, changes });
  }
}

@Controller('quotation-loss')
export class LossController {
  constructor(private readonly loss: LossService) {}

  @Need('quotation.edit')
  @Post(':quotationId')
  @HttpCode(200)
  mark(@CurrentActor() actor: Actor, @Param('quotationId') id: string, @Body() body: unknown) {
    return this.loss.mark(actor, id, body);
  }

  @Need('quotation.edit')
  @Post(':quotationId/undo')
  @HttpCode(200)
  undo(@CurrentActor() actor: Actor, @Param('quotationId') id: string) {
    return this.loss.undo(actor, id);
  }
}
