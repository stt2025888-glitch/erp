import { Controller, Get, HttpCode, Injectable, Param, Post, Query, Req, StreamableFile } from '@nestjs/common';
import { can, id as idField, QUALITY_FILE_MAX, SALES_FILE_COUNT, text, type SalesFileKind } from '@erp/shared';
import type { Request } from 'express';
import { z } from 'zod';
import { writeAudit, type Actor } from '../audit.js';
import { CurrentActor, SignedIn } from '../auth/auth.guard.js';
import { ownerScope } from '../auth/scope.js';
import { Db, type Tx } from '../db.js';
import { AppError, conflict, forbidden, notFound, parse } from '../errors.js';
import { disposition, sniffDocument } from '../files.js';
import { Prisma } from '../generated/prisma/client.js';
import { InquiriesService } from './inquiries.js';
import { SalesService } from './sales.js';
import { SamplesService } from './samples.js';

// 单据的附件:报价单、订单、询盘、样品单、采购单、发货单、退货单、付款和费用。能看单据就能看附件,能改单据就能添加和移除。规则见 docs/sales.md

const uploadQuery = z.object({ id: idField(), name: text(200) });
const fields = { id: true, name: true, mime: true, size: true, createdByName: true, createdAt: true } as const;
/** 每种单据的权限、单据表、附件存在哪张表和哪个字段 */
const KINDS = {
  quotations: { permission: 'quotation', record: 'SalesDocument', files: 'salesFile', key: 'documentId' },
  orders: { permission: 'order', record: 'SalesDocument', files: 'salesFile', key: 'documentId' },
  inquiries: { permission: 'inquiry', record: 'Inquiry', files: 'recordFile', key: 'inquiryId' },
  samples: { permission: 'sample', record: 'Sample', files: 'recordFile', key: 'sampleId' },
  'purchase-orders': { permission: 'purchase', record: 'PurchaseOrder', files: 'operationFile', key: 'purchaseOrderId' },
  shipments: { permission: 'shipment', record: 'Shipment', files: 'operationFile', key: 'shipmentId' },
  'customer-returns': { permission: 'shipment', record: 'CustomerReturn', files: 'operationFile', key: 'customerReturnId' },
  payments: { permission: 'payment', record: 'Payment', files: 'operationFile', key: 'paymentId' },
  expenses: { permission: 'expense', record: 'Expense', files: 'operationFile', key: 'expenseId' },
  'expense-claims': { permission: 'claim', record: 'ExpenseClaim', files: 'expenseClaimFile', key: 'claimId' },
  inspections: { permission: 'inspection', record: 'Inspection', files: 'inspectionFile', key: 'inspectionId' },
} as const;
// 几张附件表除了指向单据的字段,其他完全一样
const table = (client: Db | Tx, kind: SalesFileKind) => client[KINDS[kind].files] as Tx['salesFile'];
const of = (kind: SalesFileKind, documentId: string) => ({ [KINDS[kind].key]: documentId }) as { documentId: string };

@Injectable()
export class SalesFilesService {
  constructor(
    private readonly db: Db,
    private readonly sales: SalesService,
    private readonly inquiries: InquiriesService,
    private readonly samples: SamplesService,
  ) {}

  async list(actor: Actor, kind: SalesFileKind, documentId: string) {
    await this.document(this.db, actor, kind, documentId, 'view');
    return table(this.db, kind).findMany({ where: { ...of(kind, documentId), removedAt: null }, select: fields, orderBy: [{ createdAt: 'asc' }, { id: 'asc' }] });
  }

  async add(actor: Actor, kind: SalesFileKind, documentId: string, query: unknown, content: unknown) {
    const { id, name } = parse(uploadQuery, query);
    const mime = Buffer.isBuffer(content) ? sniffDocument(content) : null;
    if (!mime) throw new AppError(422, 'salesFileType');
    const bytes = new Uint8Array(content as Buffer);
    if (bytes.length > QUALITY_FILE_MAX) throw new AppError(413, 'tooLarge');
    return this.db.$transaction(async (tx) => {
      const doc = await this.lock(tx, actor, kind, documentId);
      const repeated = await table(tx, kind).findUnique({ where: { id }, select: { createdById: true, [KINDS[kind].key]: true } });
      if (repeated) {
        if ((repeated as Record<string, unknown>)[KINDS[kind].key] !== documentId || repeated.createdById !== actor.id) throw conflict();
        return { id };
      }
      if ((await table(tx, kind).count({ where: { ...of(kind, documentId), removedAt: null } })) >= SALES_FILE_COUNT) throw new AppError(422, 'salesFileCount');
      await table(tx, kind).create({ data: { id, ...of(kind, documentId), name, mime, size: bytes.length, content: bytes, createdById: actor.id, createdByName: actor.name } });
      await this.audit(tx, actor, kind, doc, 'FILE_ADD', [null, name]);
      return { id };
    });
  }

  async file(actor: Actor, kind: SalesFileKind, documentId: string, id: string) {
    await this.document(this.db, actor, kind, documentId, 'view');
    if (!idField().safeParse(id).success) throw notFound();
    const file = await table(this.db, kind).findFirst({ where: { id, ...of(kind, documentId), removedAt: null } });
    if (!file) throw notFound();
    return new StreamableFile(file.content, { type: file.mime, disposition: disposition(file) });
  }

  async remove(actor: Actor, kind: SalesFileKind, documentId: string, id: string) {
    if (!idField().safeParse(id).success) throw notFound();
    return this.db.$transaction(async (tx) => {
      const doc = await this.lock(tx, actor, kind, documentId);
      const file = await table(tx, kind).findFirst({ where: { id, ...of(kind, documentId), removedAt: null }, select: { name: true } });
      if (!file) throw notFound();
      await table(tx, kind).update({ where: { id }, data: { removedAt: new Date(), removedByName: actor.name }, select: { id: true } });
      await this.audit(tx, actor, kind, doc, 'FILE_REMOVE', [file.name, null]);
      return { id };
    });
  }

  private async document(client: Db | Tx, actor: Actor, kind: SalesFileKind, id: string, action: 'view' | 'edit') {
    if (!Object.hasOwn(KINDS, kind)) throw notFound();
    if (!can(actor.permissions, `${KINDS[kind].permission}.${action}`)) throw forbidden();
    if (kind === 'inquiries') {
      const row = await this.inquiries.find(client, actor, id);
      return { ...row, customerName: row.companyName };
    }
    if (kind === 'samples') return this.samples.find(client, actor, id);
    if (kind === 'quotations' || kind === 'orders') return this.sales.find(client, actor, kind, id);
    const row = kind === 'expense-claims' ? await this.claim(client, actor, id, action) : await this.operation(client, actor, kind, id);
    if (!row) throw notFound();
    return row;
  }

  /** 报销单:自己的,或者能看所有人的。票据只能自己加,批准以后不能再动 */
  private async claim(client: Db | Tx, actor: Actor, id: string, action: 'view' | 'edit') {
    if (!idField().safeParse(id).success) throw notFound();
    const row = await client.expenseClaim.findUnique({ where: { id }, select: { id: true, code: true, status: true, personId: true, personName: true } });
    if (!row || (row.personId !== actor.id && !can(actor.permissions, 'claim.viewAll'))) return null;
    if (action === 'edit' && row.personId !== actor.id) throw forbidden();
    if (action === 'edit' && !['DRAFT', 'PENDING'].includes(row.status)) throw new AppError(422, 'salesStatus');
    return { id: row.id, code: row.code, status: row.status, customerName: row.personName };
  }

  /** 采购、发货和财务的单据只要编号、名称和状态 */
  private async operation(
    client: Db | Tx,
    actor: Actor,
    kind: Exclude<SalesFileKind, 'quotations' | 'orders' | 'inquiries' | 'samples' | 'expense-claims'>,
    id: string,
  ): Promise<{ id: string; code: string; status: string; customerName: string } | null> {
    if (!idField().safeParse(id).success) throw notFound();
    const head = { id: true, code: true, status: true } as const;
    if (kind === 'shipments' || kind === 'customer-returns') {
      const query = { where: { id, customer: ownerScope(actor, 'customer') }, select: { ...head, customerName: true } };
      return kind === 'shipments' ? client.shipment.findFirst(query) : client.customerReturn.findFirst(query);
    }
    if (kind === 'purchase-orders') {
      const row = await client.purchaseOrder.findUnique({ where: { id }, select: { ...head, supplierName: true } });
      return row && { ...row, customerName: row.supplierName };
    }
    if (kind === 'inspections') {
      const row = await client.inspection.findUnique({ where: { id }, select: { ...head, nameZh: true } });
      return row && { ...row, customerName: row.nameZh };
    }
    const query = { where: { id }, select: { ...head, payeeName: true } };
    const row = kind === 'payments' ? await client.payment.findUnique(query) : await client.expense.findUnique(query);
    return row && { ...row, customerName: row.payeeName };
  }

  /** 锁住单据,同时上传几个时数量才不会超,也不会加到刚作废的单据上 */
  private async lock(tx: Tx, actor: Actor, kind: SalesFileKind, id: string) {
    if (!idField().safeParse(id).success || !Object.hasOwn(KINDS, kind)) throw notFound();
    await tx.$queryRaw`SELECT id FROM ${Prisma.raw(`"${KINDS[kind].record}"`)} WHERE id = ${id}::uuid FOR NO KEY UPDATE`;
    const doc = await this.document(tx, actor, kind, id, 'edit');
    if (doc.status === 'VOID') throw new AppError(422, 'salesStatus');
    return doc;
  }

  private audit(tx: Tx, actor: Actor, kind: SalesFileKind, doc: { id: string; code: string; customerName: string }, action: string, file: [string | null, string | null]) {
    return writeAudit(tx, actor, { entity: kind, entityId: doc.id, label: `${doc.code} ${doc.customerName}`, action, changes: { file } });
  }
}

/** 权限跟单据种类走,在 document() 里检查 */
@Controller('sales-files/:kind/:documentId')
export class SalesFilesController {
  constructor(private readonly files: SalesFilesService) {}

  @SignedIn()
  @Get()
  list(@CurrentActor() actor: Actor, @Param('kind') kind: SalesFileKind, @Param('documentId') documentId: string) {
    return this.files.list(actor, kind, documentId);
  }

  @SignedIn()
  @Post()
  add(@CurrentActor() actor: Actor, @Param('kind') kind: SalesFileKind, @Param('documentId') documentId: string, @Query() query: unknown, @Req() req: Request) {
    return this.files.add(actor, kind, documentId, query, req.body);
  }

  @SignedIn()
  @Get(':id')
  file(@CurrentActor() actor: Actor, @Param('kind') kind: SalesFileKind, @Param('documentId') documentId: string, @Param('id') id: string) {
    return this.files.file(actor, kind, documentId, id);
  }

  @SignedIn()
  @Post(':id/remove')
  @HttpCode(200)
  remove(@CurrentActor() actor: Actor, @Param('kind') kind: SalesFileKind, @Param('documentId') documentId: string, @Param('id') id: string) {
    return this.files.remove(actor, kind, documentId, id);
  }
}
