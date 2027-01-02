import { Body, Controller, Get, HttpCode, Injectable, Param, Patch, Post, Query } from '@nestjs/common';
import {
  can,
  currencyCode as currencyField,
  day,
  fitsAmount,
  hasScale,
  id as idField,
  isZero,
  missingForPurchase,
  multiply,
  optionalText,
  purchaseSchema,
  purchaseSettingSchema,
  SALES_ACTIONS,
  SALES_STATUSES,
  salesTotals,
  text,
  type PurchaseInput,
  type PurchaseReason,
} from '@erp/shared';
import { z } from 'zod';
import { diff, toAuditEntry, writeAudit, type Actor, type Changes } from '../audit.js';
import { CurrentActor, Need } from '../auth/auth.guard.js';
import { Db, type Tx } from '../db.js';
import { D, dayOf, toDate } from '../decimal.js';
import { AppError, conflict, fieldError, forbidden, isUniqueViolation, notFound, parse } from '../errors.js';
import { Prisma } from '../generated/prisma/client.js';
import { nextCode } from '../numbering.js';
import { findRate } from '../rates.js';
import { orderDemand } from '../sales/follow.js';
import { lockBaseCurrency } from '../system/company.js';
import { hasPayments } from '../finance/payables.js';
import { NeedsService } from './needs.js';
import { lastBasePrices, lastPrices, priceHistory, receivedByLine } from './progress.js';

// 采购单。规则见 docs/purchase.md,状态、审批和变更的做法跟销售订单一样(sales/sales.ts)

const versionInput = z.object({ version: z.number().int().min(1) });
const newIdInput = z.object({ id: idField() });
const statusInput = versionInput.extend({ action: z.enum(SALES_ACTIONS), note: optionalText(500) });
const changeInput = versionInput.extend({ id: idField(), reason: text(500) });
const listQuery = z.object({
  page: z.coerce.number().int().min(1).max(1_000_000).default(1),
  pageSize: z.coerce.number().int().min(1).max(100).default(20),
  q: z.string().trim().max(100).default(''),
  /** LATE 是过了交货日期还没收齐的 */
  status: z.enum([...SALES_STATUSES, 'LATE', 'all']).optional(),
  supplierId: idField().optional(),
  /** 只看买过这个产品的 */
  productId: idField().optional(),
});
const optionQuery = z.object({
  q: z.string().trim().max(100).default(''),
  id: idField().optional(),
  supplierId: idField().optional(),
});
const rateQuery = z.object({ currencyCode: currencyField(), date: day() });

const full = {
  lines: { orderBy: { position: 'asc' } },
  changes: { orderBy: { createdAt: 'desc' } },
} as const satisfies Prisma.PurchaseOrderInclude;
type FullOrder = Prisma.PurchaseOrderGetPayload<{ include: typeof full }>;

interface Content extends Omit<PurchaseInput, 'lines'> {
  supplierCode: string;
  supplierName: string;
  supplierNameEn: string;
  supplierAddress: string;
  currencyDecimals: number;
  baseCurrencyCode: string;
  rate: string | null;
  rateDate: string | null;
  paymentTerm: Record<string, string | number> | null;
  buyer: Record<string, string>;
  total: string;
  baseTotal: string | null;
  lines: ContentLine[];
}
interface ContentLine {
  id: string;
  productId: string;
  productCode: string;
  nameZh: string;
  nameEn: string;
  spec: string;
  unitCode: string;
  quantity: string;
  unitPrice: string;
  amount: string;
  salesLineId: string | null;
  salesOrderCode: string;
  remark: string;
}

const contentOf = (d: FullOrder): Content => ({
  date: dayOf(d.date)!,
  supplierId: d.supplierId,
  supplierCode: d.supplierCode,
  supplierName: d.supplierName,
  supplierNameEn: d.supplierNameEn,
  supplierAddress: d.supplierAddress,
  contactName: d.contactName,
  currencyCode: d.currencyCode,
  currencyDecimals: d.currencyDecimals,
  baseCurrencyCode: d.baseCurrencyCode,
  rate: d.rate?.toFixed() ?? null,
  rateDate: dayOf(d.rateDate),
  paymentTermId: d.paymentTermId,
  paymentTerm: d.paymentTerm as Content['paymentTerm'],
  deliveryDate: dayOf(d.deliveryDate),
  deliverTo: d.deliverTo,
  tolerancePercent: d.tolerancePercent.toFixed(),
  buyer: d.buyer as Content['buyer'],
  total: d.total.toFixed(),
  baseTotal: d.baseTotal?.toFixed() ?? null,
  remark: d.remark,
  internalNote: d.internalNote,
  lines: d.lines.map(({ orderId: _, position: __, ...l }) => ({
    ...l,
    quantity: l.quantity.toFixed(),
    unitPrice: l.unitPrice.toFixed(),
    amount: l.amount.toFixed(),
  })),
});
const toRow = ({ lines: _, ...c }: Content) => ({
  ...c,
  date: toDate(c.date),
  rateDate: c.rateDate ? toDate(c.rateDate) : null,
  deliveryDate: c.deliveryDate ? toDate(c.deliveryDate) : null,
  paymentTerm: c.paymentTerm ?? Prisma.DbNull,
});
/** 操作记录里写名称和金额,不写内部 id */
const describe = (c: Content) => ({
  supplierId: `${c.supplierCode} ${c.supplierName}`,
  date: c.date,
  contactName: c.contactName,
  currencyCode: c.currencyCode,
  rate: c.rate,
  paymentTermId: c.paymentTerm?.code ?? '',
  deliveryDate: c.deliveryDate,
  deliverTo: c.deliverTo,
  tolerancePercent: c.tolerancePercent,
  items: c.lines.map((l) =>
    [`${l.productCode} ${l.nameZh} × ${l.quantity} ${l.unitCode} @ ${l.unitPrice}`, l.salesOrderCode, l.remark && `(${l.remark})`]
      .filter(Boolean)
      .join(' '),
  ),
  total: `${c.total} ${c.currencyCode}`,
  remark: c.remark,
  internalNote: c.internalNote,
});

const serialize = (d: FullOrder, received: Map<string, D>) => {
  const content = contentOf(d);
  return {
    id: d.id,
    code: d.code,
    status: d.status,
    revision: d.revision,
    version: d.version,
    statusNote: d.statusNote,
    approvalReasons: d.approvalReasons,
    createdByName: d.createdByName,
    createdAt: d.createdAt,
    ...content,
    lines: content.lines.map((l) => ({ ...l, received: received.get(l.id)?.toFixed() ?? '0' })),
    changes: d.changes.map(({ createdById: _, orderId: __, ...c }) => c),
  };
};
const label = (d: { code: string; supplierName: string }) => `${d.code} ${d.supplierName}`;
type Mode = 'draft' | 'submit' | 'change';

@Injectable()
export class PurchaseService {
  constructor(private readonly db: Db) {}

  /** take 给导出用:不分页,从头取这么多条 */
  async list(query: unknown, take?: number) {
    const { page, pageSize, q, status, supplierId, productId } = parse(listQuery, query);
    const contains = { contains: q, mode: 'insensitive' as const };
    const today = toDate(new Date().toISOString().slice(0, 10));
    const where: Prisma.PurchaseOrderWhereInput = {
      supplierId,
      ...(productId && { lines: { some: { productId } } }),
      AND: [
        status === undefined
          ? { status: { not: 'VOID' } }
          : status === 'PENDING'
            ? { OR: [{ status }, { changes: { some: { status: 'PENDING' } } }] }
            : status === 'LATE'
              ? { status: 'EFFECTIVE', deliveryDate: { lt: today } }
              : status === 'all'
                ? {}
                : { status },
        q
          ? {
              OR: [
                { code: contains },
                { supplierName: contains },
                { supplierCode: contains },
                { lines: { some: { OR: [{ productCode: contains }, { nameZh: contains }, { nameEn: contains }, { salesOrderCode: contains }] } } },
              ],
            }
          : {},
      ],
    };
    const [rows, total] = await Promise.all([
      this.db.purchaseOrder.findMany({
        where,
        include: { lines: { select: { id: true, quantity: true } }, _count: { select: { changes: { where: { status: 'PENDING' } } } } },
        orderBy: [{ date: 'desc' }, { code: 'desc' }],
        skip: take ? 0 : (page - 1) * pageSize,
        take: take ?? pageSize,
      }),
      this.db.purchaseOrder.count({ where }),
    ]);
    const received = await receivedByLine(this.db, rows.flatMap((r) => r.lines.map((l) => l.id)));
    return {
      items: rows.map((r) => ({
        id: r.id,
        code: r.code,
        status: r.status,
        revision: r.revision,
        date: dayOf(r.date),
        supplierCode: r.supplierCode,
        supplierName: r.supplierName,
        currencyCode: r.currencyCode,
        total: r.total.toFixed(),
        deliveryDate: dayOf(r.deliveryDate),
        createdByName: r.createdByName,
        changePending: r._count.changes > 0,
        lineCount: r.lines.length,
        receivedLines: r.lines.filter((l) => received.get(l.id)?.greaterThanOrEqualTo(l.quantity)).length,
        partly: r.lines.some((l) => received.get(l.id)?.greaterThan(0)),
      })),
      total,
    };
  }

  async get(id: string) {
    return this.shape(this.db, await this.find(this.db, id));
  }

  async history(id: string) {
    await this.find(this.db, id);
    const rows = await this.db.auditLog.findMany({ where: { entity: 'purchase-orders', entityId: id }, orderBy: { id: 'desc' }, take: 200 });
    return rows.map(toAuditEntry);
  }

  // ───────────── 填单时的选项 ─────────────

  async suppliers(query: unknown) {
    const { q, id } = parse(optionQuery, query);
    const contains = { contains: q, mode: 'insensitive' as const };
    return this.db.supplier.findMany({
      where: id ? { id } : { active: true, OR: [{ code: contains }, { name: contains }, { nameEn: contains }, { shortName: contains }] },
      select: {
        id: true, code: true, name: true, active: true, currencyCode: true, paymentTermId: true, leadTimeDays: true, contacts: true,
      },
      orderBy: { code: 'asc' },
      take: 30,
    });
  }

  /** 选产品时带出这家供应商上次的价格 */
  async products(query: unknown) {
    const { q, id, supplierId } = parse(optionQuery, query);
    const contains = { contains: q, mode: 'insensitive' as const };
    const rows = await this.db.product.findMany({
      where: id
        ? { id }
        : { active: true, OR: [{ code: contains }, { nameZh: contains }, { nameEn: contains }, { spec: contains }, { barcode: contains }] },
      select: { id: true, code: true, nameZh: true, nameEn: true, spec: true, type: true, unitCode: true, active: true },
      orderBy: { code: 'asc' },
      take: 30,
    });
    const last = await lastPrices(this.db, rows.map((r) => r.id), supplierId);
    return rows.map((r) => ({ ...r, last: last.get(r.id) ?? null }));
  }

  /** 哪些销售订单还要这个产品,用来把采购明细对上订单 */
  async demands(productId: string) {
    if (!idField().safeParse(productId).success) throw notFound();
    const lines = await this.db.salesLine.findMany({
      where: { productId, document: { kind: 'ORDER', status: 'EFFECTIVE' } },
      select: { id: true, documentId: true, deliveryDate: true, document: { select: { code: true, deliveryDate: true } } },
      orderBy: { document: { deliveryDate: 'asc' } },
      take: 100,
    });
    const result = [];
    for (const l of lines) {
      const [d] = await orderDemand(this.db, l.documentId, [l.id]);
      if (d && d.remaining !== '0') {
        result.push({ id: l.id, code: l.document.code, deliveryDate: dayOf(l.deliveryDate ?? l.document.deliveryDate), remaining: d.remaining, unitCode: d.unitCode });
      }
    }
    return result.sort((a, b) => ((a.deliveryDate ?? '9') < (b.deliveryDate ?? '9') ? -1 : 1));
  }

  async rate(query: unknown) {
    const { currencyCode, date } = parse(rateQuery, query);
    const { baseCurrencyCode } = await this.db.company.findUniqueOrThrow({ where: { id: 1 } });
    return findRate(this.db, currencyCode, baseCurrencyCode, date);
  }

  async prices(productId: string) {
    const product = idField().safeParse(productId).success ? await this.db.product.findUnique({ where: { id: productId }, select: { code: true, nameZh: true, nameEn: true, unitCode: true } }) : null;
    if (!product) throw notFound();
    const { baseCurrencyCode } = await this.db.company.findUniqueOrThrow({ where: { id: 1 } });
    return { ...product, baseCurrencyCode, items: await priceHistory(this.db, productId) };
  }

  async setting() {
    const s = await this.db.purchaseSetting.findUniqueOrThrow({ where: { id: 1 } });
    return { approvalLimit: s.approvalLimit?.toFixed() ?? null, priceRiseLimit: s.priceRiseLimit?.toFixed() ?? null, version: s.version };
  }

  async updateSetting(actor: Actor, body: unknown) {
    const { version } = parse(versionInput, body);
    const { approvalLimit, priceRiseLimit } = parse(purchaseSettingSchema, body);
    await this.db.$transaction(async (tx) => {
      const before = await tx.purchaseSetting.findUniqueOrThrow({ where: { id: 1 } });
      const { count } = await tx.purchaseSetting.updateMany({ where: { id: 1, version }, data: { approvalLimit, priceRiseLimit, version: { increment: 1 } } });
      if (count === 0) throw conflict();
      await writeAudit(tx, actor, {
        entity: 'purchase-settings',
        entityId: '1',
        label: '',
        action: 'UPDATE',
        changes: diff({ approvalLimit: before.approvalLimit?.toFixed() ?? null, priceRiseLimit: before.priceRiseLimit?.toFixed() ?? null }, { approvalLimit, priceRiseLimit }),
      });
    });
    return this.setting();
  }

  // ───────────── 草稿 ─────────────

  async create(actor: Actor, body: unknown) {
    const { id } = parse(newIdInput, body);
    const input = parse(purchaseSchema, body);
    const existing = async () => {
      const row = await this.db.purchaseOrder.findUnique({ where: { id }, include: full });
      if (row && row.createdById !== actor.id) throw conflict();
      return row && this.shape(this.db, row);
    };
    const created = await existing();
    if (created) return created;
    try {
      return await this.db.$transaction(async (tx) => this.shape(tx, await this.insert(tx, actor, id, input)));
    } catch (e) {
      const row = isUniqueViolation(e) ? await existing() : null;
      if (row) return row;
      throw e;
    }
  }

  /** 在别的模块的事务里建草稿,例如询价定下来以后 */
  async insert(tx: Tx, actor: Actor, id: string, body: unknown) {
    const input = parse(purchaseSchema, body);
    await lockBaseCurrency(tx);
    const content = await this.resolve(tx, input, null, 'draft');
    await tx.purchaseOrder.create({
      data: { ...toRow(content), id, code: await nextCode(tx, 'PO', content.date), createdById: actor.id, createdByName: actor.name },
    });
    await this.writeLines(tx, id, [], content.lines);
    const row = await this.find(tx, id);
    await this.audit(tx, actor, row, 'CREATE', diff(null, describe(content)));
    return row;
  }

  async update(actor: Actor, id: string, body: unknown) {
    const { version } = parse(versionInput, body);
    return this.db.$transaction(async (tx) => {
      const doc = await this.lock(tx, id);
      if (version !== doc.version) throw conflict();
      if (doc.status !== 'DRAFT') throw new AppError(422, 'salesStatus');
      const before = contentOf(doc);
      const input = parse(purchaseSchema, { ...before, ...(body as object) });
      const content = await this.resolve(tx, input, before, 'draft');
      if (Object.keys(diff({ ...before }, { ...content })).length === 0) return this.shape(tx, doc);
      await this.bump(tx, doc, toRow(content));
      await this.writeLines(tx, id, before.lines, content.lines);
      const row = await this.find(tx, id);
      const changes = diff(describe(before), describe(content));
      if (Object.keys(changes).length) await this.audit(tx, actor, row, 'UPDATE', changes);
      return this.shape(tx, row);
    });
  }

  // ───────────── 状态和变更 ─────────────

  async setStatus(actor: Actor, id: string, body: unknown) {
    const { version, action, note } = parse(statusInput, body);
    const approving = action === 'APPROVE' || action === 'REJECT';
    if (!can(actor.permissions, approving ? 'purchase.approve' : 'purchase.edit')) throw forbidden();
    return this.db.$transaction(async (tx) => {
      const doc = await this.lock(tx, id);
      if (version !== doc.version) throw conflict();
      const change = doc.changes.find((c) => c.status === 'PENDING');
      if (doc.status === 'EFFECTIVE' && change) {
        if (action === 'APPROVE') await this.applyChange(tx, actor, doc, change);
        else if (action === 'REJECT' || action === 'WITHDRAW') {
          if (action === 'REJECT' && !note) throw fieldError('note', 'required');
          await this.bump(tx, doc, {});
          await tx.purchaseChange.update({
            where: { id: change.id },
            data: { status: action === 'REJECT' ? 'REJECTED' : 'WITHDRAWN', note, decidedByName: actor.name, decidedAt: new Date() },
          });
        } else throw new AppError(422, 'salesChangePending');
        const row = await this.find(tx, id);
        await this.audit(tx, actor, row, `CHANGE_${action}`, {
          ...(action === 'APPROVE' && { revision: [doc.revision, row.revision] }),
          ...(note && { note: [null, note] }),
        });
        return this.shape(tx, row);
      }
      if (action === 'SUBMIT') return this.submit(tx, actor, doc);
      const steps: Record<Exclude<typeof action, 'SUBMIT'>, [from: string[], to: string]> = {
        APPROVE: [['PENDING'], 'EFFECTIVE'],
        REJECT: [['PENDING'], 'DRAFT'],
        WITHDRAW: [['PENDING'], 'DRAFT'],
        VOID: [['DRAFT', 'EFFECTIVE'], 'VOID'],
        COMPLETE: [['EFFECTIVE'], 'DONE'],
        REOPEN: [['DONE'], 'EFFECTIVE'],
      };
      const [from, status] = steps[action];
      if (!from.includes(doc.status)) throw new AppError(422, 'salesStatus');
      if (!note && (action === 'REJECT' || (action === 'VOID' && doc.status === 'EFFECTIVE'))) throw fieldError('note', 'required');
      if (action === 'VOID') {
        const received = await receivedByLine(tx, doc.lines.map((l) => l.id));
        if ([...received.values()].some((q) => !q.isZero())) throw new AppError(422, 'purchaseReceived');
        if (await hasPayments(tx, id)) throw new AppError(422, 'purchasePaid');
      }
      await this.bump(tx, doc, { status, statusNote: note });
      const row = await this.find(tx, id);
      await this.audit(tx, actor, row, action, note ? { note: [null, note] } : {});
      return this.shape(tx, row);
    });
  }

  private async submit(tx: Tx, actor: Actor, doc: FullOrder) {
    if (doc.status !== 'DRAFT') throw new AppError(422, 'salesStatus');
    const before = contentOf(doc);
    const input = parse(purchaseSchema, before);
    this.checkComplete(input);
    // 重新抄一次基础资料并取汇率:草稿可能放了好几天
    const content = await this.resolve(tx, input, before, 'submit');
    const reasons = await this.approvalReasons(tx, doc.id, content);
    const effective = reasons.length === 0 || can(actor.permissions, 'purchase.approve');
    await this.bump(tx, doc, { ...toRow(content), approvalReasons: reasons, statusNote: '' });
    await this.writeLines(tx, doc.id, before.lines, content.lines);
    await tx.purchaseOrder.update({ where: { id: doc.id }, data: { status: effective ? 'EFFECTIVE' : 'PENDING' } });
    const row = await this.find(tx, doc.id);
    await this.audit(tx, actor, row, effective ? 'EFFECTIVE' : 'SUBMIT', diff(describe(before), describe(content)));
    return this.shape(tx, row);
  }

  async change(actor: Actor, id: string, body: unknown) {
    const { version, id: changeId, reason } = parse(changeInput, body);
    return this.db.$transaction(async (tx) => {
      const doc = await this.lock(tx, id);
      if (doc.changes.some((c) => c.id === changeId)) return this.shape(tx, doc); // 同一个变更重复提交
      if (version !== doc.version) throw conflict();
      if (doc.status !== 'EFFECTIVE') throw new AppError(422, 'salesStatus');
      if (doc.changes.some((c) => c.status === 'PENDING')) throw new AppError(422, 'salesChangePending');
      const before = contentOf(doc);
      const input = parse(purchaseSchema, { ...before, ...(body as object) });
      for (const field of ['supplierId', 'currencyCode', 'date'] as const) {
        if (input[field] !== before[field]) throw fieldError(field, 'immutable');
      }
      this.checkComplete(input);
      const content = await this.resolve(tx, input, before, 'change');
      if (Object.keys(diff({ ...before }, { ...content })).length === 0) throw new AppError(422, 'salesNoChange');
      await this.checkReceived(tx, before.lines, content.lines);
      const reasons = await this.approvalReasons(tx, id, content, before);
      const change = await tx.purchaseChange.create({
        data: {
          id: changeId,
          orderId: id,
          status: 'PENDING',
          reason,
          content: content as unknown as Prisma.InputJsonValue,
          approvalReasons: reasons,
          createdById: actor.id,
          createdByName: actor.name,
        },
      });
      const effective = reasons.length === 0 || can(actor.permissions, 'purchase.approve');
      if (effective) await this.applyChange(tx, actor, doc, change);
      else await this.bump(tx, doc, {});
      const row = await this.find(tx, id);
      await this.audit(tx, actor, row, effective ? 'CHANGE' : 'CHANGE_SUBMIT', {
        reason: [null, reason],
        ...(effective && { revision: [doc.revision, row.revision] }),
        ...diff(describe(before), describe(content)),
      });
      return this.shape(tx, row);
    });
  }

  private async applyChange(tx: Tx, actor: Actor, doc: FullOrder, change: { id: string; content: unknown }) {
    const before = contentOf(doc);
    const content = change.content as Content;
    await this.checkReceived(tx, before.lines, content.lines); // 等审批的时候可能又收了货
    await tx.$executeRaw`SELECT set_config('erp.purchase_change', ${doc.id}, true)`;
    await this.bump(tx, doc, { ...toRow(content), revision: doc.revision + 1 });
    await this.writeLines(tx, doc.id, before.lines, content.lines);
    await tx.purchaseChange.update({
      where: { id: change.id },
      data: {
        status: 'APPLIED',
        revision: doc.revision + 1,
        before: before as unknown as Prisma.InputJsonValue,
        decidedByName: actor.name,
        decidedAt: new Date(),
      },
    });
  }

  /** 已经收过货的行:不能去掉、换产品、改价格,数量不能少于已收的 */
  private async checkReceived(tx: Tx, before: ContentLine[], after: ContentLine[]) {
    const received = await receivedByLine(tx, before.map((l) => l.id));
    for (const old of before) {
      const done = received.get(old.id);
      if (!done || done.isZero()) continue;
      const at = after.findIndex((l) => l.id === old.id);
      const line = after[at];
      if (!line) throw fieldError('lines', 'lineReceived');
      if (line.productId !== old.productId) throw fieldError(`lines.${at}.productId`, 'lineReceived');
      if (line.unitPrice !== old.unitPrice) throw fieldError(`lines.${at}.unitPrice`, 'lineReceived');
      if (done.greaterThan(line.quantity)) throw fieldError(`lines.${at}.quantity`, 'lineReceived');
    }
  }

  // ───────────── 内部 ─────────────

  private async shape(client: Db | Tx, row: FullOrder) {
    return serialize(row, await receivedByLine(client, row.lines.map((l) => l.id)));
  }

  private async find(client: Db | Tx, id: string): Promise<FullOrder> {
    if (!idField().safeParse(id).success) throw notFound();
    const row = await client.purchaseOrder.findUnique({ where: { id }, include: full });
    if (!row) throw notFound();
    return row;
  }
  /** 收货、变更和改状态一个一个来 */
  private async lock(tx: Tx, id: string) {
    if (!idField().safeParse(id).success) throw notFound();
    await tx.$queryRaw`SELECT id FROM "PurchaseOrder" WHERE id = ${id}::uuid FOR UPDATE`;
    return this.find(tx, id);
  }

  private checkComplete(input: PurchaseInput) {
    const missing = missingForPurchase(input);
    if (missing.length) throw new AppError(422, 'validation', missing);
  }

  /** before 是变更前的内容:价格没变的行不用再看有没有涨价 */
  private async approvalReasons(tx: Tx, id: string, c: Content, before?: Content): Promise<PurchaseReason[]> {
    const { approvalLimit, priceRiseLimit } = await tx.purchaseSetting.findUniqueOrThrow({ where: { id: 1 } });
    const reasons: PurchaseReason[] = [];
    if (approvalLimit !== null && new D(c.baseTotal!).greaterThan(approvalLimit)) reasons.push('LIMIT');
    if (c.lines.some((l) => isZero(l.amount))) reasons.push('ZERO_PRICE');
    if (priceRiseLimit !== null) {
      const last = await lastBasePrices(tx, c.lines.map((l) => l.productId), id);
      const most = priceRiseLimit.div(100).plus(1);
      const dearer = (l: ContentLine) => {
        const old = last.get(l.productId);
        return old && !before?.lines.some((b) => b.productId === l.productId && b.unitPrice === l.unitPrice) && new D(l.unitPrice).times(c.rate!).greaterThan(old.times(most));
      };
      if (c.lines.some(dearer)) reasons.push('PRICE_UP');
    }
    return reasons;
  }

  private async resolve(tx: Tx, input: PurchaseInput, before: Content | null, mode: Mode): Promise<Content> {
    const keep = mode === 'change' ? before : null;
    const check = <T extends { active: boolean }>(row: T | null, path: string, unchanged: boolean): T => {
      if (!row) throw fieldError(path, 'reference');
      if (!row.active && (mode === 'submit' || !unchanged)) throw fieldError(path, 'referenceInactive');
      return row;
    };
    if (input.date > new Date(Date.now() + 86_400_000).toISOString().slice(0, 10)) throw fieldError('date', 'futureDate');
    const company = await tx.company.findUniqueOrThrow({ where: { id: 1 }, include: { baseCurrency: true } });
    const supplier = check(
      await tx.supplier.findUnique({ where: { id: input.supplierId } }),
      'supplierId',
      input.supplierId === before?.supplierId,
    );
    const currency = check(
      await tx.currency.findUnique({ where: { code: input.currencyCode } }),
      'currencyCode',
      input.currencyCode === before?.currencyCode,
    );
    let paymentTerm: Content['paymentTerm'] = null;
    if (input.paymentTermId) {
      if (keep?.paymentTermId === input.paymentTermId) paymentTerm = keep.paymentTerm;
      else {
        const row = check(
          await tx.paymentTerm.findUnique({ where: { id: input.paymentTermId } }),
          'paymentTermId',
          before?.paymentTermId === input.paymentTermId,
        );
        const { code, nameZh, nameEn, balanceTrigger, balanceDays } = row;
        paymentTerm = { code, nameZh, nameEn, balanceTrigger, balanceDays, depositPercent: row.depositPercent.toFixed() };
      }
    }
    const { rate, rateDate } = keep ?? (await findRate(tx, input.currencyCode, company.baseCurrencyCode, input.date));
    if (rate === null && mode !== 'draft') throw fieldError('currencyCode', 'rateMissing');

    const ids = [...new Set(input.lines.map((l) => l.productId))];
    await tx.$queryRaw`SELECT id FROM "Product" WHERE id = ANY(${ids}::uuid[]) ORDER BY id FOR SHARE`;
    const products = await tx.product.findMany({ where: { id: { in: ids } }, include: { unit: { select: { decimals: true } } } });
    const salesLines = await tx.salesLine.findMany({
      where: { id: { in: input.lines.flatMap((l) => l.salesLineId ?? []) }, document: { kind: 'ORDER' } },
      select: { id: true, productId: true, document: { select: { code: true, status: true } } },
    });
    const decimals = keep?.currencyDecimals ?? currency.decimals;
    const totals = salesTotals({ lines: input.lines, charges: [], discount: '0' }, decimals)!;
    const lines = input.lines.map((l, i): ContentLine => {
      const old = before?.lines.find((x) => x.id === l.id);
      const same = before?.lines.some((x) => x.productId === l.productId) ?? false;
      const p = check(products.find((x) => x.id === l.productId) ?? null, `lines.${i}.productId`, same);
      if (!hasScale(l.quantity, p.unit.decimals)) throw fieldError(`lines.${i}.quantity`, 'scale');
      if (!fitsAmount(totals.amounts[i]!)) throw fieldError(`lines.${i}.unitPrice`, 'range');
      let salesOrderCode = '';
      if (l.salesLineId) {
        if (old?.salesLineId === l.salesLineId && old.productId === l.productId) salesOrderCode = old.salesOrderCode;
        else {
          const s = salesLines.find((x) => x.id === l.salesLineId);
          if (!s || s.productId !== l.productId) throw fieldError(`lines.${i}.salesLineId`, 'reference');
          if (s.document.status !== 'EFFECTIVE') throw fieldError(`lines.${i}.salesLineId`, 'orderClosed');
          salesOrderCode = s.document.code;
        }
      }
      const kept = keep?.lines.find((x) => x.id === l.id && x.productId === l.productId);
      const copy = kept ?? { productCode: p.code, nameZh: p.nameZh, nameEn: p.nameEn, spec: p.spec, unitCode: p.unitCode };
      const { productCode, nameZh, nameEn, spec, unitCode } = copy;
      return { ...l, productCode, nameZh, nameEn, spec, unitCode, salesOrderCode, amount: totals.amounts[i]! };
    });
    const baseTotal = rate === null ? null : multiply(totals.total, rate, company.baseCurrency.decimals);
    if (![totals.total, baseTotal ?? '0'].every(fitsAmount)) throw new AppError(422, 'salesTooLarge');
    return {
      ...input,
      supplierCode: keep?.supplierCode ?? supplier.code,
      supplierName: keep?.supplierName ?? supplier.name,
      supplierNameEn: keep?.supplierNameEn ?? supplier.nameEn,
      supplierAddress: keep?.supplierAddress ?? supplier.address,
      currencyDecimals: decimals,
      baseCurrencyCode: keep?.baseCurrencyCode ?? company.baseCurrencyCode,
      rate,
      rateDate,
      paymentTerm,
      buyer: keep?.buyer ?? {
        nameZh: company.nameZh,
        nameEn: company.nameEn,
        addressZh: company.addressZh,
        addressEn: company.addressEn,
        phone: company.phone,
        email: company.email,
        logoId: company.logoId ?? '',
        sealId: company.sealId ?? '',
      },
      total: totals.total,
      baseTotal,
      lines,
    };
  }

  private async writeLines(tx: Tx, orderId: string, before: ContentLine[], after: ContentLine[]) {
    const removed = before.filter((b) => !after.some((l) => l.id === b.id)).map((b) => b.id);
    if (removed.length) await tx.purchaseLine.deleteMany({ where: { orderId, id: { in: removed } } });
    const added: Prisma.PurchaseLineCreateManyInput[] = [];
    for (const [i, line] of after.entries()) {
      const at = before.findIndex((b) => b.id === line.id);
      const data = { ...line, position: i + 1 };
      if (at < 0) added.push({ ...data, orderId });
      else if (at !== i || removed.length || Object.keys(diff({ ...before[at]! }, { ...line })).length) {
        await tx.purchaseLine.updateMany({ where: { id: line.id, orderId }, data });
      }
    }
    if (added.length) await tx.purchaseLine.createMany({ data: added });
  }

  private async bump(tx: Tx, doc: { id: string; version: number }, data: Prisma.PurchaseOrderUncheckedUpdateManyInput) {
    const { count } = await tx.purchaseOrder.updateMany({
      where: { id: doc.id, version: doc.version },
      data: { ...data, version: { increment: 1 } },
    });
    if (count === 0) throw conflict();
  }

  private audit(tx: Tx, actor: Actor, doc: FullOrder, action: string, changes: Changes) {
    return writeAudit(tx, actor, { entity: 'purchase-orders', entityId: doc.id, label: label(doc), action, changes });
  }
}

@Controller('purchase')
export class PurchaseController {
  constructor(
    private readonly purchase: PurchaseService,
    private readonly needs: NeedsService,
  ) {}

  @Need('purchase.view')
  @Get('orders')
  list(@Query() query: unknown) {
    return this.purchase.list(query);
  }

  @Need('purchase.edit')
  @Post('orders')
  create(@CurrentActor() actor: Actor, @Body() body: unknown) {
    return this.purchase.create(actor, body);
  }

  @Need('purchase.view')
  @Get('orders/:id')
  get(@Param('id') id: string) {
    return this.purchase.get(id);
  }

  @Need('purchase.view')
  @Get('orders/:id/history')
  history(@Param('id') id: string) {
    return this.purchase.history(id);
  }

  @Need('purchase.edit')
  @Patch('orders/:id')
  update(@CurrentActor() actor: Actor, @Param('id') id: string, @Body() body: unknown) {
    return this.purchase.update(actor, id, body);
  }

  @Need('purchase.view') // 审批要 purchase.approve,其他要 purchase.edit,在服务里检查
  @Post('orders/:id/status')
  @HttpCode(200)
  setStatus(@CurrentActor() actor: Actor, @Param('id') id: string, @Body() body: unknown) {
    return this.purchase.setStatus(actor, id, body);
  }

  @Need('purchase.edit')
  @Post('orders/:id/change')
  @HttpCode(200)
  change(@CurrentActor() actor: Actor, @Param('id') id: string, @Body() body: unknown) {
    return this.purchase.change(actor, id, body);
  }

  @Need('purchase.view')
  @Get('needs')
  needsList() {
    return this.needs.list();
  }

  @Need('purchase.view')
  @Get('prices/:productId')
  prices(@Param('productId') productId: string) {
    return this.purchase.prices(productId);
  }

  @Need('purchase.view')
  @Get('options/suppliers')
  suppliers(@Query() query: unknown) {
    return this.purchase.suppliers(query);
  }

  @Need('purchase.view')
  @Get('options/products')
  products(@Query() query: unknown) {
    return this.purchase.products(query);
  }

  @Need('purchase.view')
  @Get('options/demands/:productId')
  demands(@Param('productId') productId: string) {
    return this.purchase.demands(productId);
  }

  @Need('purchase.view')
  @Get('options/rate')
  rate(@Query() query: unknown) {
    return this.purchase.rate(query);
  }

  @Need('purchase.view')
  @Get('settings')
  setting() {
    return this.purchase.setting();
  }

  @Need('purchase.approve')
  @Patch('settings')
  updateSetting(@CurrentActor() actor: Actor, @Body() body: unknown) {
    return this.purchase.updateSetting(actor, body);
  }
}
