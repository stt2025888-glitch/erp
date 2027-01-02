import {
  Body,
  Controller,
  Get,
  HttpCode,
  Injectable,
  Param,
  Patch,
  Post,
  Query,
  Req,
  StreamableFile,
} from '@nestjs/common';
import {
  can,
  CAUSE_TYPES,
  day,
  id as idField,
  missingForSolution,
  optionalText,
  QUALITY_ACTIONS,
  QUALITY_FILE_COUNT,
  QUALITY_FILE_STAGES,
  QUALITY_FLOW,
  QUALITY_REPORT_FIELDS,
  QUALITY_STATUSES,
  QUALITY_TASK_MAX,
  qualityAssignSchema,
  qualityFeedbackSchema,
  qualityReplySchema,
  qualityReportSchema,
  qualitySolutionSchema,
  qualityTaskSchema,
  SEVERITIES,
  text,
  type Permission,
  type QualityFeedback,
} from '@erp/shared';
import type { Request } from 'express';
import { z } from 'zod';
import { diff, toAuditEntry, writeAudit, type Actor, type Changes } from '../audit.js';
import { CurrentActor, Need, SignedIn } from '../auth/auth.guard.js';
import { ownerScope } from '../auth/scope.js';
import { Db, type Tx } from '../db.js';
import { AppError, conflict, fieldError, forbidden, isUniqueViolation, notFound, parse } from '../errors.js';
import { disposition, sniff } from '../files.js';
import { canSeePartner } from '../stock/stock.js';
import { Prisma } from '../generated/prisma/client.js';

// 客户质量反馈。业务规则见 docs/quality.md,字段和状态流程在 @erp/shared 的 quality.ts

const ENTITY = 'quality-cases';
/** 还可以改内容、加照片的状态 */
const LIVE = ['OPEN', 'PROCESSING', 'REVIEW'];

const newIdInput = z.object({ id: idField() });
const versionInput = z.object({ version: z.number().int().min(1) });
const statusInput = versionInput.extend({ action: z.enum(QUALITY_ACTIONS), note: optionalText(2000) });
const createAssign = qualityAssignSchema.extend({ assigneeId: idField().nullish().transform((v) => v ?? null) });
const taskStatusInput = versionInput.extend({ action: z.enum(['DONE', 'REOPEN', 'VOID']), doneDate: day().optional() });
const reportInput = qualityReportSchema.extend({ version: z.number().int().min(0) });
const batchQuery = z.object({ customerId: idField(), productId: idField(), orderId: idField().optional() });
const noteInput = newIdInput.extend({ text: text(5000) });
const fileQuery = z.object({
  id: idField(),
  name: text(200),
  stage: z.enum(QUALITY_FILE_STAGES),
});
const optionQuery = z.object({
  q: z.string().trim().max(100).default(''),
  id: idField().optional(),
  customerId: idField().optional(),
  orderId: idField().optional(),
});
/** 追溯里最多列几行发货 */
const TRACE_LINES = 8;
const today = () => new Date().toISOString().slice(0, 10);
const filterQuery = z.object({
  q: z.string().trim().max(100).default(''),
  /** 默认不列作废的。UNFINISHED 没结案;TODO 轮到我处理;OVERDUE 过了期限;ACTIONS 整改事项没做完 */
  status: z.enum([...QUALITY_STATUSES, 'UNFINISHED', 'TODO', 'OVERDUE', 'ACTIONS', 'all']).optional(),
  customerId: idField().optional(),
  productId: idField().optional(),
  orderId: idField().optional(),
  defectTypeId: idField().optional(),
  assigneeId: idField().optional(),
  severity: z.enum(SEVERITIES).optional(),
  causeType: z.enum(CAUSE_TYPES).optional(),
  from: day().optional(),
  to: day().optional(),
  /** 浏览器所在时区的今天,用来判断有没有过期 */
  today: day().default(today),
});
const listQuery = filterQuery.extend({
  page: z.coerce.number().int().min(1).max(1_000_000).default(1),
  pageSize: z.coerce.number().int().min(1).max(100).default(20),
});

const fileFields = {
  id: true,
  stage: true,
  name: true,
  mime: true,
  size: true,
  createdByName: true,
  createdAt: true,
} as const;
const full = {
  assignee: { select: { name: true } },
  customer: { select: { owner: { select: { name: true } } } },
  notes: { orderBy: [{ createdAt: 'desc' }, { id: 'asc' }] },
  tasks: { where: { status: { not: 'VOID' } }, include: { assignee: { select: { name: true } } }, orderBy: [{ dueDate: 'asc' }, { createdAt: 'asc' }] },
  files: { where: { removedAt: null }, select: fileFields, orderBy: [{ createdAt: 'asc' }, { id: 'asc' }] },
} as const satisfies Prisma.QualityCaseInclude;
type FullCase = Prisma.QualityCaseGetPayload<{ include: typeof full }>;

const dayOf = (d: Date | null) => d?.toISOString().slice(0, 10) ?? null;
const toDate = (d: string | null) => (d ? new Date(`${d}T00:00:00Z`) : null);

const serialize = ({ customer, assignee, ...c }: FullCase) => ({
  ...c,
  date: dayOf(c.date)!,
  dueDate: dayOf(c.dueDate),
  quantity: c.quantity?.toFixed() ?? null,
  /** 写好回复以后,方案又重新提交过 */
  replyOutdated: !!c.customerReply && !!c.repliedAt && !!c.submittedAt && c.repliedAt < c.submittedAt,
  tasks: c.tasks.map(({ assignee, ...k }) => ({ ...k, dueDate: dayOf(k.dueDate), doneDate: dayOf(k.doneDate), assigneeName: assignee.name })),
  ownerName: customer.owner.name,
  assigneeName: assignee?.name ?? null,
});

/** 操作记录里写名称,不写内部 id。字段名和表单一致,前端用同一份文字 */
const describe = (c: FullCase) => ({
  date: dayOf(c.date),
  customerId: `${c.customerCode} ${c.customerName}`,
  contactName: c.contactName,
  orderId: c.orderCode,
  productId: [c.productCode, c.productNameZh].filter(Boolean).join(' '),
  batchNo: c.batchNo,
  defectQuantity: c.quantity ? `${c.quantity.toFixed()} ${c.unitCode}`.trim() : null,
  defectTypeId: c.defectTypeZh,
  severity: c.severity,
  caseTitle: c.title,
  caseDescription: c.description,
  customerRequest: c.customerRequest,
  sourceText: c.sourceText,
  assigneeId: c.assignee?.name ?? null,
  dueDate: dayOf(c.dueDate),
  containment: c.containment,
  rootCause: c.rootCause,
  causeType: c.causeType,
  corrective: c.corrective,
  preventive: c.preventive,
  customerReply: c.customerReply,
});

/** 只看自己客户的,加上指派给自己的、有整改事项要自己做的。有 quality.viewAll 的看全部 */
const customerScope = (actor: Actor): Prisma.CustomerWhereInput =>
  can(actor.permissions, 'quality.viewAll') ? {} : ownerScope(actor, 'customer');
const scope = (actor: Actor): Prisma.QualityCaseWhereInput =>
  can(actor.permissions, 'quality.viewAll') ? {} : { OR: [{ customer: customerScope(actor) }, { assigneeId: actor.id }, { tasks: { some: { assigneeId: actor.id, status: { not: 'VOID' } } } }] };

@Injectable()
export class QualityService {
  constructor(private readonly db: Db) {}

  // ───────────── 查询和汇总 ─────────────

  private where(actor: Actor, f: z.output<typeof filterQuery>): Prisma.QualityCaseWhereInput {
    const contains = { contains: f.q, mode: 'insensitive' as const };
    const todo: Prisma.QualityCaseWhereInput[] = [{ status: 'PROCESSING', assigneeId: actor.id }];
    if (can(actor.permissions, 'quality.solve')) todo.push({ status: 'OPEN' });
    if (can(actor.permissions, 'quality.edit')) todo.push({ status: 'REVIEW' });
    const status = (): Prisma.QualityCaseWhereInput => {
      switch (f.status) {
        case undefined:
          return { status: { not: 'VOID' } };
        case 'all':
          return {};
        case 'UNFINISHED':
          return { status: { in: LIVE } };
        case 'TODO':
          return { OR: todo };
        case 'OVERDUE':
          return { status: { in: ['OPEN', 'PROCESSING'] }, dueDate: { lt: toDate(f.today)! } };
        case 'ACTIONS':
          return { status: { not: 'VOID' }, tasks: { some: { status: 'TODO' } } };
        default:
          return { status: f.status };
      }
    };
    return {
      customerId: f.customerId,
      productId: f.productId,
      orderId: f.orderId,
      defectTypeId: f.defectTypeId,
      assigneeId: f.assigneeId,
      severity: f.severity,
      causeType: f.causeType,
      date: { gte: toDate(f.from ?? null) ?? undefined, lte: toDate(f.to ?? null) ?? undefined },
      AND: [
        scope(actor),
        status(),
        f.q
          ? {
              OR: (
                [
                  'code', 'title', 'description', 'customerName', 'customerCode', 'orderCode', 'productCode',
                  'productNameZh', 'productNameEn', 'batchNo', 'rootCause', 'corrective', 'sourceText',
                ] as const
              ).map((field) => ({ [field]: contains })),
            }
          : {},
      ],
    };
  }

  /** take 给导出用:不分页,从头取这么多条 */
  async list(actor: Actor, query: unknown, take?: number) {
    const { page, pageSize, ...filter } = parse(listQuery, query);
    const where = this.where(actor, filter);
    const [rows, total] = await Promise.all([
      this.db.qualityCase.findMany({
        where,
        select: {
          id: true, code: true, status: true, date: true, title: true, severity: true, dueDate: true, closedAt: true,
          customerCode: true, customerName: true, orderCode: true,
          productCode: true, productNameZh: true, productNameEn: true,
          defectTypeZh: true, defectTypeEn: true, causeType: true,
          assignee: { select: { name: true } },
          ...(take && { description: true, quantity: true, unitCode: true, batchNo: true, containment: true, rootCause: true, corrective: true, preventive: true }),
        },
        orderBy: [{ date: 'desc' }, { code: 'desc' }],
        skip: take ? 0 : (page - 1) * pageSize,
        take: take ?? pageSize,
      }),
      this.db.qualityCase.count({ where }),
    ]);
    return {
      items: rows.map(({ assignee, ...r }) => ({
        ...r,
        date: dayOf(r.date),
        dueDate: dayOf(r.dueDate),
        ...(take && { quantity: r.quantity?.toFixed() ?? null }),
        assigneeName: assignee?.name ?? null,
      })),
      total,
    };
  }

  /** 汇总只算没作废的,筛选条件和列表相同 */
  async stats(actor: Actor, query: unknown) {
    const filter = parse(filterQuery, query);
    const rows = await this.db.qualityCase.findMany({
      where: { AND: [this.where(actor, filter), { status: { not: 'VOID' } }] },
      select: {
        date: true, status: true, severity: true, causeType: true, dueDate: true, closedAt: true, createdAt: true,
        defectTypeId: true, defectTypeZh: true, defectTypeEn: true,
        customerId: true, customerName: true,
        productId: true, productCode: true, productNameZh: true, productNameEn: true,
        assigneeId: true, assignee: { select: { name: true } },
        tasks: { where: { status: { not: 'VOID' } }, select: { status: true, dueDate: true, doneDate: true } },
      },
      // 名称以最近一次的为准
      orderBy: [{ date: 'asc' }, { code: 'asc' }],
    });
    type Item = (typeof rows)[number];
    const top = (key: (r: Item) => string | null, names: (r: Item) => { nameZh: string; nameEn: string }) => {
      const groups = new Map<string, { id: string; nameZh: string; nameEn: string; count: number }>();
      for (const r of rows) {
        const id = key(r);
        if (id) groups.set(id, { id, ...names(r), count: (groups.get(id)?.count ?? 0) + 1 });
      }
      return [...groups.values()].sort((a, b) => b.count - a.count || (a.nameZh < b.nameZh ? -1 : 1)).slice(0, 10);
    };
    const same = (name: string) => ({ nameZh: name, nameEn: name });
    const months: Record<string, number> = {};
    for (const r of rows) {
      const month = dayOf(r.date)!.slice(0, 7);
      months[month] = (months[month] ?? 0) + 1;
    }
    const closed = rows.filter((r) => r.status === 'CLOSED');
    const days = closed.map((r) => Math.max(0, r.closedAt!.getTime() - r.date.getTime()) / 86_400_000);
    // 只有指派给自己的才看得到的人,发货次数和反馈对不上,不算
    const counted = can(actor.permissions, 'quality.viewAll') || can(actor.permissions, 'quality.edit');
    const shipments = counted
      ? await this.db.shipment.count({
          where: {
            status: 'SHIPPED',
            customer: customerScope(actor),
            customerId: filter.customerId,
            ...(filter.productId && { lines: { some: { productId: filter.productId } } }),
            shippedOn: { gte: toDate(filter.from ?? null) ?? undefined, lte: toDate(filter.to ?? null) ?? undefined },
          },
        })
      : 0;
    const tasks = rows.flatMap((r) => r.tasks);
    return {
      /** 整改事项:按时是在期限当天或以前做好 */
      actions: {
        total: tasks.length,
        done: tasks.filter((k) => k.status === 'DONE').length,
        onTime: tasks.filter((k) => k.status === 'DONE' && k.doneDate! <= k.dueDate).length,
        overdue: tasks.filter((k) => k.status === 'TODO' && dayOf(k.dueDate)! < filter.today).length,
      },
      shipments,
      /** 每 100 次发货有几条反馈 */
      perHundred: shipments ? ((rows.length / shipments) * 100).toFixed(1) : null,
      /** 同一个产品、同一种问题出现两次以上 */
      repeats: top(
        (r) => r.productId && `${r.productId}|${r.defectTypeId}`,
        (r) => ({
          nameZh: `${r.productCode} ${r.productNameZh} · ${r.defectTypeZh}`,
          nameEn: `${r.productCode} ${r.productNameEn || r.productNameZh} · ${r.defectTypeEn}`,
        }),
      ).filter((g) => g.count > 1),
      solvers: top((r) => r.assigneeId, (r) => same(r.assignee!.name)),
      total: rows.length,
      closed: closed.length,
      unfinished: rows.length - closed.length,
      overdue: rows.filter((r) => ['OPEN', 'PROCESSING'].includes(r.status) && r.dueDate && dayOf(r.dueDate)! < filter.today).length,
      averageDays: days.length ? (days.reduce((a, b) => a + b, 0) / days.length).toFixed(1) : null,
      months: Object.entries(months).map(([month, count]) => ({ month, count })),
      defectTypes: top((r) => r.defectTypeId, (r) => ({ nameZh: r.defectTypeZh, nameEn: r.defectTypeEn })),
      causeTypes: top((r) => r.causeType, (r) => same(r.causeType!)),
      severities: top((r) => r.severity, (r) => same(r.severity)),
      products: top(
        (r) => r.productId,
        (r) => ({ nameZh: `${r.productCode} ${r.productNameZh}`, nameEn: `${r.productCode} ${r.productNameEn || r.productNameZh}` }),
      ),
      customers: top((r) => r.customerId, (r) => same(r.customerName)),
    };
  }

  async get(actor: Actor, id: string) {
    return serialize(await this.find(this.db, actor, id));
  }

  async history(actor: Actor, id: string) {
    await this.find(this.db, actor, id);
    const rows = await this.db.auditLog.findMany({
      where: { entity: ENTITY, entityId: id },
      orderBy: { id: 'desc' },
      take: 200,
    });
    return rows.map(toAuditEntry);
  }

  /** 以前结案的同类问题:先列同一个产品的,再列同一种问题类型的 */
  async similar(actor: Actor, id: string) {
    const c = await this.find(this.db, actor, id);
    const search = (match: Prisma.QualityCaseWhereInput, take: number) =>
      this.db.qualityCase.findMany({
        where: { AND: [scope(actor), { status: 'CLOSED', id: { not: id } }, match] },
        select: {
          id: true, code: true, date: true, title: true, customerName: true,
          productCode: true, productNameZh: true, productNameEn: true, defectTypeZh: true, defectTypeEn: true,
          containment: true, rootCause: true, causeType: true, corrective: true, preventive: true,
        },
        orderBy: [{ date: 'desc' }, { code: 'desc' }],
        take,
      });
    const { productId, defectTypeId } = c;
    const both = productId ? await search({ productId, defectTypeId }, 5) : [];
    const product = productId && both.length < 5 ? await search({ productId, defectTypeId: { not: defectTypeId } }, 5) : [];
    const type = await search({ defectTypeId, ...(productId && { OR: [{ productId: null }, { productId: { not: productId } }] }) }, 5);
    return [...both, ...product, ...type].slice(0, 5).map((r) => ({ ...r, date: dayOf(r.date) }));
  }

  /**
   * 这个产品以前出过的质量问题,给做生产和验货的人看,免得再犯。按问题类型合并,次数多的在前。
   * 不返回客户、标题和描述;看得到反馈的人另外给一个 id,可以点进去。
   */
  async lessons(actor: Actor, id: string) {
    this.any(actor, ['quality.view', 'production.view', 'inspection.view']);
    const { id: productId } = parse(newIdInput, { id });
    const rows = await this.db.qualityCase.findMany({
      where: { productId, status: { not: 'VOID' } },
      select: {
        id: true, date: true, status: true, severity: true, defectTypeId: true, defectTypeZh: true, defectTypeEn: true,
        rootCause: true, corrective: true, preventive: true,
      },
      orderBy: [{ date: 'desc' }, { code: 'desc' }],
      take: 200,
    });
    const groups = new Map<string, typeof rows>();
    for (const r of rows) groups.set(r.defectTypeId, [...(groups.get(r.defectTypeId) ?? []), r]);
    const items = [...groups.values()]
      .sort((a, b) => b.length - a.length)
      .slice(0, 5)
      .map((list) => {
        // 提交过的方案才算数,取最近的一条
        const solved = list.find((r) => r.status === 'REVIEW' || r.status === 'CLOSED');
        const shown = solved ?? list[0]!;
        return {
          caseId: shown.id,
          defectTypeZh: list[0]!.defectTypeZh,
          defectTypeEn: list[0]!.defectTypeEn,
          count: list.length,
          open: list.filter((r) => r.status !== 'CLOSED').length,
          serious: list.some((r) => r.severity === 'CRITICAL'),
          date: dayOf(list[0]!.date),
          rootCause: solved?.rootCause ?? '',
          corrective: solved?.corrective ?? '',
          preventive: solved?.preventive ?? '',
        };
      });
    const visible = can(actor.permissions, 'quality.view')
      ? await this.db.qualityCase.findMany({ where: { AND: [scope(actor), { id: { in: items.map((i) => i.caseId) } }] }, select: { id: true } })
      : [];
    return items.map((i) => ({ ...i, caseId: visible.some((v) => v.id === i.caseId) ? i.caseId : null }));
  }

  // ───────────── 追溯 ─────────────

  /**
   * 这批货从哪里来、怎么出的:发货单、批次、生产单、退货扣款,还有同一个产品的同类反馈。
   * 能看到反馈的人都能看单号和数量,不返回价格;供应商名称和库存页面的规则一样。
   */
  async trace(actor: Actor, id: string) {
    const c = await this.find(this.db, actor, id);
    const repeats = c.productId
      ? await this.db.qualityCase.count({
          where: { AND: [scope(actor), { id: { not: id }, productId: c.productId, defectTypeId: c.defectTypeId, status: { not: 'VOID' } }] },
        })
      : 0;
    if (!c.orderId && !c.productId) return { repeats, shipments: [], more: false, productions: [] };
    const match = { productId: c.productId ?? undefined, orderId: c.orderId ?? undefined };
    const [lines, productions] = await Promise.all([
      this.db.shipmentLine.findMany({
        where: { ...match, shipment: { status: 'SHIPPED', customerId: c.customerId, shippedOn: { lte: c.date } } },
        select: {
          id: true, productId: true, productCode: true, nameZh: true, nameEn: true, quantity: true, unitCode: true, orderCode: true,
          shipment: { select: { id: true, code: true, shippedOn: true } },
          returnLines: {
            where: { return: { status: { not: 'VOID' } } },
            select: { quantity: true, return: { select: { id: true, code: true, status: true, goodsBack: true, replace: true } } },
          },
        },
        orderBy: [{ shipment: { shippedOn: 'desc' } }, { shipment: { code: 'desc' } }, { position: 'asc' }],
        take: TRACE_LINES + 1,
      }),
      c.orderId
        ? this.db.productionOrder.findMany({
            where: { status: { not: 'VOID' }, productId: match.productId, salesLine: { documentId: c.orderId } },
            select: { id: true, code: true, status: true, productCode: true, quantity: true, unitCode: true },
            orderBy: { code: 'asc' },
            take: 20,
          })
        : [],
    ]);
    const shown = lines.slice(0, TRACE_LINES);
    const moves = await this.shippedBatches(shown.map((l) => l.id));
    const batches = await this.db.stockBatch.findMany({
      where: { OR: [...new Map(moves.map((m) => [`${m.productId}|${m.batchNo}`, { productId: m.productId, batchNo: m.batchNo }])).values()] },
      select: { productId: true, batchNo: true, sourceCode: true, partnerName: true, date: true },
    });
    const supplier = canSeePartner(actor, 'PURCHASE');
    return {
      repeats,
      more: lines.length > TRACE_LINES,
      shipments: shown.map(({ shipment, returnLines, quantity, ...l }) => ({
        ...l,
        quantity: quantity.toFixed(),
        shipmentId: shipment.id,
        code: shipment.code,
        shippedOn: dayOf(shipment.shippedOn),
        batches: moves
          .filter((m) => m.refId === l.id)
          .map((m) => {
            const from = batches.find((b) => b.productId === m.productId && b.batchNo === m.batchNo);
            return {
              batchNo: m.batchNo,
              quantity: m.quantity.toFixed(),
              date: dayOf(from?.date ?? null),
              sourceCode: from?.sourceCode ?? '',
              partnerName: supplier ? (from?.partnerName ?? '') : '',
            };
          }),
        returns: returnLines.map((r) => ({ ...r.return, quantity: r.quantity.toFixed() })),
      })),
      productions: productions.map((p) => ({ ...p, quantity: p.quantity.toFixed() })),
    };
  }

  /** 发货单的这几行各出了哪些批次 */
  private async shippedBatches(lineIds: string[]) {
    if (lineIds.length === 0) return [];
    const rows = await this.db.stockMove.groupBy({
      by: ['refId', 'productId', 'batchNo'],
      where: { refId: { in: lineIds }, batchNo: { not: '' }, document: { kind: 'SHIPMENT', reversalOfId: null, reversedBy: null } },
      _sum: { quantity: true },
      orderBy: { batchNo: 'asc' },
    });
    return rows.map(({ _sum, ...r }) => ({ ...r, quantity: _sum.quantity!.abs() }));
  }

  /** 登记时可以直接选:给这个客户出过的批次,新的在前 */
  async batches(actor: Actor, query: unknown) {
    const { customerId, productId, orderId } = parse(batchQuery, query);
    const lines = await this.db.shipmentLine.findMany({
      where: { productId, orderId, shipment: { status: 'SHIPPED', customerId, customer: customerScope(actor) } },
      select: { id: true, shipment: { select: { code: true, shippedOn: true } } },
      orderBy: { shipment: { shippedOn: 'desc' } },
      take: 50,
    });
    const moves = await this.shippedBatches(lines.map((l) => l.id));
    const found = new Map<string, { batchNo: string; code: string; shippedOn: string | null }>();
    for (const l of lines) {
      for (const m of moves) {
        if (m.refId === l.id && !found.has(m.batchNo)) found.set(m.batchNo, { batchNo: m.batchNo, code: l.shipment.code, shippedOn: dayOf(l.shipment.shippedOn) });
      }
    }
    return [...found.values()];
  }

  // ───────────── 给客户的处理报告 ─────────────

  async report(actor: Actor, id: string) {
    return this.reportOf(this.db, await this.find(this.db, actor, id));
  }

  private async reportOf(client: Db | Tx, c: FullCase) {
    const [company, english] = [
      await client.company.findUniqueOrThrow({
        where: { id: 1 },
        select: { nameZh: true, nameEn: true, addressZh: true, addressEn: true, phone: true, email: true, logoId: true },
      }),
      await client.qualityReport.findUnique({ where: { caseId: c.id } }),
    ];
    const basis = english?.basis as Record<string, string> | undefined;
    // 只给打印用得到的。客户原话、责任归类、跟进和处理人是内部的
    return {
      id: c.id, code: c.code, status: c.status, date: dayOf(c.date), closedAt: c.closedAt, submittedAt: c.submittedAt,
      customerName: c.customerName, contactName: c.contactName, orderCode: c.orderCode,
      productCode: c.productCode, productNameZh: c.productNameZh, productNameEn: c.productNameEn, productSpec: c.productSpec,
      batchNo: c.batchNo, quantity: c.quantity?.toFixed() ?? null, unitCode: c.unitCode,
      defectTypeZh: c.defectTypeZh, defectTypeEn: c.defectTypeEn,
      ...Object.fromEntries(QUALITY_REPORT_FIELDS.map((f) => [f, c[f]])),
      files: c.files.filter((f) => f.mime.startsWith('image/')),
      seller: { ...company, logoId: company.logoId ?? '' },
      english: {
        version: english?.version ?? 0,
        ...Object.fromEntries(QUALITY_REPORT_FIELDS.map((f) => [f, english?.[f] ?? ''])),
      },
      /** 写了英文以后,中文又改过的几段 */
      outdated: QUALITY_REPORT_FIELDS.filter((f) => english?.[f] && basis?.[f] !== c[f]),
    };
  }

  /** 写英文内容。结案以后也可以写,不影响反馈单本身 */
  async saveReport(actor: Actor, id: string, body: unknown) {
    this.any(actor, ['quality.edit', 'quality.solve']);
    const { version, ...input } = parse(reportInput, body);
    return this.db.$transaction(async (tx) => {
      const c = await this.lock(tx, actor, id);
      if (c.status === 'VOID') throw new AppError(422, 'qualityStatus');
      const before = await tx.qualityReport.findUnique({ where: { caseId: id } });
      if (version !== (before?.version ?? 0)) throw conflict();
      const named = (v: Record<string, unknown> | null) => v && Object.fromEntries(QUALITY_REPORT_FIELDS.map((f) => [`english.${f}`, v[f]]));
      const basis = Object.fromEntries(QUALITY_REPORT_FIELDS.map((f) => [f, c[f]]));
      const data = { ...input, basis, updatedByName: actor.name };
      await tx.qualityReport.upsert({
        where: { caseId: id },
        create: { ...data, caseId: id },
        update: { ...data, version: { increment: 1 } },
      });
      const changes = diff(named(before), named(input)!);
      if (Object.keys(changes).length) await this.audit(tx, actor, c, 'UPDATE', changes);
      return this.reportOf(tx, c);
    });
  }

  // ───────────── 填单时的选项 ─────────────
  // 单独提供,这样不需要另外给客户、订单或产品的查看权限。不返回价格

  async customers(actor: Actor, query: unknown) {
    const { q, id } = parse(optionQuery, query);
    const contains = { contains: q, mode: 'insensitive' as const };
    const rows = await this.db.customer.findMany({
      where: {
        AND: [
          customerScope(actor),
          id ? { id } : { active: true, OR: [{ code: contains }, { name: contains }, { shortName: contains }] },
        ],
      },
      select: { id: true, code: true, name: true, active: true, contacts: true },
      orderBy: { code: 'asc' },
      take: 30,
    });
    return rows.map((r) => ({ ...r, contacts: (r.contacts as { name: string }[]).map((c) => c.name) }));
  }

  async orders(actor: Actor, query: unknown) {
    const { q, id, customerId } = parse(optionQuery, query);
    const contains = { contains: q, mode: 'insensitive' as const };
    const rows = await this.db.salesDocument.findMany({
      where: {
        kind: 'ORDER',
        customer: customerScope(actor),
        customerId,
        ...(id
          ? { id }
          : {
              status: { in: ['EFFECTIVE', 'DONE'] },
              OR: [{ code: contains }, { customerRef: contains }, { customerName: contains }],
            }),
      },
      select: {
        id: true, code: true, customerRef: true, customerId: true, customerName: true, date: true,
        lines: { select: { productId: true }, orderBy: { position: 'asc' } },
      },
      orderBy: [{ date: 'desc' }, { code: 'desc' }],
      take: 30,
    });
    return rows.map(({ lines, ...r }) => ({
      ...r,
      active: true,
      date: dayOf(r.date),
      productIds: [...new Set(lines.map((l) => l.productId))],
    }));
  }

  async products(actor: Actor, query: unknown) {
    const { q, id, orderId } = parse(optionQuery, query);
    const contains = { contains: q, mode: 'insensitive' as const };
    return this.db.product.findMany({
      where: id
        ? { id }
        : {
            // 选了订单就只列订单里的产品,停用的也要能选到
            ...(orderId
              ? { salesLines: { some: { documentId: orderId, document: { customer: customerScope(actor) } } } }
              : { active: true }),
            OR: [{ code: contains }, { nameZh: contains }, { nameEn: contains }, { spec: contains }],
          },
      select: { id: true, code: true, nameZh: true, nameEn: true, spec: true, type: true, unitCode: true, active: true, imageId: true },
      orderBy: { code: 'asc' },
      take: 30,
    });
  }

  /** 可以被指派的人:启用的、有处理权限的 */
  async solvers() {
    return this.db.user.findMany({
      where: this.solver,
      select: { id: true, name: true, department: { select: { nameZh: true, nameEn: true } } },
      orderBy: { name: 'asc' },
    });
  }
  private readonly solver = {
    active: true,
    roles: { some: { role: { active: true, permissions: { hasSome: ['quality.solve', '*'] } } } },
  } satisfies Prisma.UserWhereInput;

  // ───────────── 登记和修改 ─────────────

  async create(actor: Actor, body: unknown) {
    const { id } = parse(newIdInput, body);
    const alreadyCreated = async () => {
      const row = await this.db.qualityCase.findUnique({ where: { id }, select: { createdById: true } });
      if (!row) return null;
      if (row.createdById !== actor.id) throw conflict();
      return this.get(actor, id);
    };
    const created = await alreadyCreated();
    if (created) return created;
    const input = parse(qualityFeedbackSchema, body);
    const { assigneeId, dueDate } = parse(createAssign, body);
    try {
      return await this.db.$transaction(async (tx) => {
        const data = await this.resolve(tx, actor, input, null);
        if (assigneeId) await this.checkSolver(tx, assigneeId);
        await tx.qualityCase.create({
          data: {
            ...data,
            id,
            code: await this.nextCode(tx, input.date),
            status: assigneeId ? 'PROCESSING' : 'OPEN',
            assigneeId,
            dueDate: toDate(dueDate),
            createdById: actor.id,
            createdByName: actor.name,
          },
        });
        const row = await this.find(tx, actor, id);
        await this.audit(tx, actor, row, 'CREATE', diff(null, describe(row)));
        return serialize(row);
      });
    } catch (e) {
      // 同一个请求同时到达两次:后到的返回先建好的那张
      const row = isUniqueViolation(e) ? await alreadyCreated() : null;
      if (row) return row;
      throw e;
    }
  }

  /** 改客户反馈的内容。只传要改的字段,没传的保留原值 */
  update(actor: Actor, id: string, body: unknown) {
    return this.change(actor, id, body, 'UPDATE', LIVE, (tx, c) =>
      this.resolve(tx, actor, parse(qualityFeedbackSchema, { ...serialize(c), ...(body as object) }), c),
    );
  }

  /** 写原因和解决方案。等客户确认时要先撤回 */
  updateSolution(actor: Actor, id: string, body: unknown) {
    return this.change(actor, id, body, 'UPDATE', ['PROCESSING'], async (_, c) =>
      parse(qualitySolutionSchema, { ...c, ...(body as object) }),
    );
  }

  updateReply(actor: Actor, id: string, body: unknown) {
    this.any(actor, ['quality.edit', 'quality.solve']);
    return this.change(actor, id, body, 'UPDATE', ['PROCESSING', 'REVIEW'], async (_, c) =>
      parse(qualityReplySchema, { ...c, ...(body as object) }),
    );
  }

  /** 指派、改派或改期限 */
  assign(actor: Actor, id: string, body: unknown) {
    const { from, any } = QUALITY_FLOW.ASSIGN;
    this.any(actor, any);
    return this.change(actor, id, body, 'ASSIGN', from, async (tx, c) => {
      const { assigneeId, dueDate } = parse(qualityAssignSchema, body);
      if (assigneeId !== c.assigneeId) await this.checkSolver(tx, assigneeId);
      return { assigneeId, dueDate: toDate(dueDate), status: 'PROCESSING' };
    });
  }

  private async change(
    actor: Actor,
    id: string,
    body: unknown,
    action: string,
    from: readonly string[],
    prepare: (tx: Tx, c: FullCase) => Promise<Prisma.QualityCaseUncheckedUpdateManyInput>,
  ) {
    const { version } = parse(versionInput, body);
    return this.db.$transaction(async (tx) => {
      const existing = await this.find(tx, actor, id);
      if (version !== existing.version) throw conflict();
      if (!from.includes(existing.status)) throw new AppError(422, 'qualityStatus');
      const data = await prepare(tx, existing);
      if (Object.keys(diff({ ...existing }, { ...data })).length === 0) return serialize(existing);
      await this.bump(tx, existing, data.customerReply === undefined ? data : { ...data, repliedAt: new Date() });
      if (action === 'ASSIGN') {
        const { name } = await tx.user.findUniqueOrThrow({ where: { id: data.assigneeId as string } });
        await this.note(tx, actor, id, 'ASSIGN', [name, dayOf(data.dueDate as Date | null)].filter(Boolean).join(' · '));
      }
      const row = await this.find(tx, actor, id);
      await this.audit(tx, actor, row, action, diff(describe(existing), describe(row)));
      return serialize(row);
    });
  }

  /** 提交方案、退回、结案、重新打开、作废 */
  async setStatus(actor: Actor, id: string, body: unknown) {
    const { version, action, note } = parse(statusInput, body);
    if (action === 'ASSIGN') return this.assign(actor, id, body);
    const flow = QUALITY_FLOW[action];
    this.any(actor, flow.any);
    if (flow.note && !note) throw fieldError('note', 'required');
    return this.db.$transaction(async (tx) => {
      const existing = await this.find(tx, actor, id);
      if (version !== existing.version) throw conflict();
      if (!flow.from.includes(existing.status as never)) throw new AppError(422, 'qualityStatus');
      if (action === 'SUBMIT') {
        const missing = missingForSolution(parse(qualitySolutionSchema, existing));
        if (missing.length) throw new AppError(422, 'validation', missing);
      }
      await this.bump(tx, existing, {
        status: flow.to,
        statusNote: flow.note ? note : '',
        ...(action === 'SUBMIT' && { submittedAt: new Date() }),
        ...(action === 'CLOSE' && { closedAt: new Date() }),
        ...(action === 'REOPEN' && { closedAt: null }),
      });
      await this.note(tx, actor, id, action, note);
      const row = await this.find(tx, actor, id);
      await this.audit(tx, actor, row, `QUALITY_${action}`, note ? { note: [null, note] } : {});
      return serialize(row);
    });
  }

  // ───────────── 跟进记录和照片 ─────────────

  /** 能看到这张单的人都能写跟进,结案以后也可以补充 */
  async addNote(actor: Actor, id: string, body: unknown) {
    const input = parse(noteInput, body);
    this.any(actor, ['quality.edit', 'quality.solve']);
    return this.db.$transaction(async (tx) => {
      const c = await this.lock(tx, actor, id);
      if (c.notes.some((n) => n.id === input.id)) return serialize(c);
      if (c.status === 'VOID') throw new AppError(422, 'qualityStatus');
      await this.note(tx, actor, id, 'NOTE', input.text, input.id);
      await this.audit(tx, actor, c, 'NOTE', { note: [null, input.text] });
      return serialize(await this.find(tx, actor, id));
    });
  }

  async addFile(actor: Actor, caseId: string, query: unknown, content: unknown) {
    const { id, name, stage } = parse(fileQuery, query);
    this.any(actor, stage === 'FEEDBACK' ? ['quality.edit'] : ['quality.solve']);
    const mime = Buffer.isBuffer(content) ? sniff(content) : null;
    if (!mime) throw new AppError(422, 'fileType');
    return this.db.$transaction(async (tx) => {
      const c = await this.lock(tx, actor, caseId);
      if (c.files.some((f) => f.id === id)) return serialize(c);
      if (!LIVE.includes(c.status)) throw new AppError(422, 'qualityStatus');
      if (c.files.length >= QUALITY_FILE_COUNT) throw new AppError(422, 'tooManyFiles');
      const bytes = new Uint8Array(content as Buffer);
      await tx.qualityFile.create({
        data: { id, caseId, stage, name, mime, size: bytes.length, content: bytes, createdById: actor.id, createdByName: actor.name },
      });
      await this.audit(tx, actor, c, 'FILE_ADD', { file: [null, name] });
      return serialize(await this.find(tx, actor, caseId));
    });
  }

  async file(actor: Actor, caseId: string, fileId: string) {
    await this.find(this.db, actor, caseId);
    if (!idField().safeParse(fileId).success) throw notFound();
    const file = await this.db.qualityFile.findFirst({ where: { id: fileId, caseId, removedAt: null } });
    if (!file) throw notFound();
    return new StreamableFile(file.content, { type: file.mime, disposition: disposition(file) });
  }

  async removeFile(actor: Actor, caseId: string, fileId: string) {
    return this.db.$transaction(async (tx) => {
      const c = await this.lock(tx, actor, caseId);
      const file = c.files.find((f) => f.id === fileId);
      if (!file) throw notFound();
      this.any(actor, file.stage === 'FEEDBACK' ? ['quality.edit'] : ['quality.solve']);
      if (!LIVE.includes(c.status)) throw new AppError(422, 'qualityStatus');
      await tx.qualityFile.update({ where: { id: fileId }, data: { removedAt: new Date(), removedByName: actor.name } });
      await this.audit(tx, actor, c, 'FILE_REMOVE', { file: [file.name, null] });
      return serialize(await this.find(tx, actor, caseId));
    });
  }

  // ───────────── 整改事项 ─────────────

  /** 可以做整改事项的人:启用的、能看质量反馈的 */
  async helpers() {
    return this.db.user.findMany({
      where: this.helper,
      select: { id: true, name: true, department: { select: { nameZh: true, nameEn: true } } },
      orderBy: { name: 'asc' },
    });
  }
  private readonly helper = {
    active: true,
    roles: { some: { role: { active: true, permissions: { hasSome: ['quality.view', '*'] } } } },
  } satisfies Prisma.UserWhereInput;

  /** 首页提醒:自己还没做好的 */
  async myTasks(actor: Actor) {
    const where = { assigneeId: actor.id, status: 'TODO', case: { status: { not: 'VOID' } } } satisfies Prisma.QualityTaskWhereInput;
    const [items, total] = await Promise.all([
      this.db.qualityTask.findMany({
        where,
        select: { id: true, title: true, dueDate: true, caseId: true, case: { select: { code: true, title: true } } },
        orderBy: [{ dueDate: 'asc' }, { createdAt: 'asc' }],
        take: 5,
      }),
      this.db.qualityTask.count({ where }),
    ]);
    return { items: items.map((k) => ({ ...k, dueDate: dayOf(k.dueDate) })), total };
  }

  async addTask(actor: Actor, caseId: string, body: unknown) {
    this.any(actor, ['quality.edit', 'quality.solve']);
    const { id } = parse(newIdInput, body);
    const input = parse(qualityTaskSchema, body);
    return this.db.$transaction(async (tx) => {
      const c = await this.lock(tx, actor, caseId);
      const same = await tx.qualityTask.findUnique({ where: { id } });
      if (same) {
        if (same.caseId !== caseId || same.createdById !== actor.id) throw conflict();
        return serialize(c);
      }
      if (c.status === 'VOID') throw new AppError(422, 'qualityStatus');
      if (c.tasks.length >= QUALITY_TASK_MAX) throw new AppError(422, 'qualityTaskMax');
      const name = await this.checkHelper(tx, input.assigneeId);
      await tx.qualityTask.create({
        data: { id, caseId, ...input, dueDate: toDate(input.dueDate)!, createdById: actor.id, createdByName: actor.name },
      });
      await this.audit(tx, actor, c, 'ACTION_ADD', diff(null, { taskTitle: input.title, assigneeId: name, dueDate: input.dueDate }));
      return serialize(await this.find(tx, actor, caseId));
    });
  }

  /** 改内容、换人或改日期。做好的要先改回没做好 */
  updateTask(actor: Actor, caseId: string, id: string, body: unknown) {
    this.any(actor, ['quality.edit', 'quality.solve']);
    const input = parse(qualityTaskSchema, body);
    return this.changeTask(actor, caseId, id, body, async (tx, c, k) => {
      if (k.status !== 'TODO') throw conflict();
      const name = input.assigneeId === k.assigneeId ? k.assignee.name : await this.checkHelper(tx, input.assigneeId);
      const changes = diff(
        { taskTitle: k.title, assigneeId: k.assignee.name, dueDate: dayOf(k.dueDate) },
        { taskTitle: input.title, assigneeId: name, dueDate: input.dueDate },
      );
      if (Object.keys(changes).length === 0) return null;
      await this.audit(tx, actor, c, 'ACTION_UPDATE', changes);
      return { ...input, dueDate: toDate(input.dueDate)! };
    });
  }

  /** 做好了、还没做好、不做了。做的人自己也能点“做好了” */
  taskStatus(actor: Actor, caseId: string, id: string, body: unknown) {
    const { action, doneDate } = parse(taskStatusInput, body);
    return this.changeTask(actor, caseId, id, body, async (tx, c, k) => {
      if (action === 'VOID' || k.assigneeId !== actor.id) this.any(actor, ['quality.edit', 'quality.solve']);
      if (k.status !== (action === 'REOPEN' ? 'DONE' : 'TODO')) throw conflict();
      await this.audit(tx, actor, c, `ACTION_${action}`, { taskTitle: [k.title, k.title] });
      if (action === 'DONE') return { status: 'DONE', doneDate: toDate(doneDate ?? today())!, doneByName: actor.name };
      if (action === 'REOPEN') return { status: 'TODO', doneDate: null, doneByName: '' };
      return { status: 'VOID' };
    });
  }

  private changeTask(
    actor: Actor,
    caseId: string,
    id: string,
    body: unknown,
    prepare: (tx: Tx, c: FullCase, k: FullCase['tasks'][number]) => Promise<Prisma.QualityTaskUncheckedUpdateInput | null>,
  ) {
    const { version } = parse(versionInput, body);
    return this.db.$transaction(async (tx) => {
      const c = await this.lock(tx, actor, caseId);
      const k = c.tasks.find((x) => x.id === id);
      if (!k) throw notFound();
      if (c.status === 'VOID') throw new AppError(422, 'qualityStatus');
      if (k.version !== version) throw conflict();
      const data = await prepare(tx, c, k);
      if (data) await tx.qualityTask.update({ where: { id }, data: { ...data, version: { increment: 1 } } });
      // 不做了以后,原来做的人可能就看不到这张反馈了
      const row = data ? await tx.qualityCase.findUniqueOrThrow({ where: { id: caseId }, include: full }) : c;
      return serialize(row);
    });
  }

  private async checkHelper(tx: Tx, id: string) {
    const user = await tx.user.findFirst({ where: { ...this.helper, id }, select: { name: true } });
    if (!user) throw fieldError('assigneeId', 'notHelper');
    return user.name;
  }

  // ───────────── 内部 ─────────────

  private any(actor: Actor, permissions: readonly Permission[]) {
    if (!permissions.some((p) => can(actor.permissions, p))) throw forbidden();
  }

  private async find(client: Db | Tx, actor: Actor, id: string): Promise<FullCase> {
    if (!idField().safeParse(id).success) throw notFound();
    const row = await client.qualityCase.findFirst({ where: { AND: [{ id }, scope(actor)] }, include: full });
    if (!row) throw notFound();
    return row;
  }

  /** 加照片和跟进不改版本号,所以先锁住这张单,避免同时被结案或超过张数 */
  private async lock(tx: Tx, actor: Actor, id: string) {
    if (!idField().safeParse(id).success) throw notFound();
    await tx.$queryRaw`SELECT id FROM "QualityCase" WHERE id = ${id}::uuid FOR UPDATE`;
    return this.find(tx, actor, id);
  }

  private async bump(tx: Tx, c: { id: string; version: number }, data: Prisma.QualityCaseUncheckedUpdateManyInput) {
    const { count } = await tx.qualityCase.updateMany({
      where: { id: c.id, version: c.version },
      data: { ...data, version: { increment: 1 } },
    });
    if (count === 0) throw conflict();
  }

  private async checkSolver(tx: Tx, id: string) {
    if (!(await tx.user.count({ where: { ...this.solver, id } }))) throw fieldError('assigneeId', 'notSolver');
  }

  private note(tx: Tx, actor: Actor, caseId: string, action: string, text: string, id: string = crypto.randomUUID()) {
    return tx.qualityNote.create({ data: { id, caseId, action, text, createdById: actor.id, createdByName: actor.name } });
  }

  private audit(tx: Tx, actor: Actor, c: { id: string; code: string; title: string }, action: string, changes: Changes) {
    return writeAudit(tx, actor, { entity: ENTITY, entityId: c.id, label: `${c.code} ${c.title}`, action, changes });
  }

  /** 检查引用的资料,并抄下当时的名称 */
  private async resolve(tx: Tx, actor: Actor, input: QualityFeedback, before: FullCase | null) {
    /** 停用的只能留着原来选的 */
    const check = <T extends { active: boolean }>(row: T | null, path: string, unchanged: boolean): T => {
      if (!row) throw fieldError(path, 'reference');
      if (!row.active && !unchanged) throw fieldError(path, 'referenceInactive');
      return row;
    };
    // 服务器用 UTC,留一天余量给东边的时区
    if (input.date > new Date(Date.now() + 86_400_000).toISOString().slice(0, 10)) throw fieldError('date', 'futureDate');

    const sameCustomer = input.customerId === before?.customerId;
    const customer = check(
      await tx.customer.findFirst({
        where: { id: input.customerId, ...(!sameCustomer && { AND: [customerScope(actor)] }) },
      }),
      'customerId',
      sameCustomer,
    );
    const order =
      input.orderId &&
      (await tx.salesDocument.findFirst({
        where: { id: input.orderId, kind: 'ORDER' },
        select: { code: true, customerId: true, status: true, lines: { select: { productId: true } } },
      }));
    if (input.orderId) {
      if (!order) throw fieldError('orderId', 'reference');
      if (order.customerId !== input.customerId) throw fieldError('orderId', 'orderOfOtherCustomer');
      if (input.orderId !== before?.orderId && !['EFFECTIVE', 'DONE'].includes(order.status)) {
        throw fieldError('orderId', 'orderNotEffective');
      }
    }
    const product = input.productId && (await tx.product.findUnique({ where: { id: input.productId } }));
    if (input.productId) {
      if (!product) throw fieldError('productId', 'reference');
      const kept = input.productId === before?.productId && input.orderId === before?.orderId;
      if (order && !kept && !order.lines.some((l) => l.productId === input.productId)) {
        throw fieldError('productId', 'productNotInOrder');
      }
      if (!order) check(product, 'productId', input.productId === before?.productId);
    }
    const defectType = check(
      await tx.defectType.findUnique({ where: { id: input.defectTypeId } }),
      'defectTypeId',
      input.defectTypeId === before?.defectTypeId,
    );
    // 没换的沿用原来抄下的名称
    const keepProduct = before && input.productId === before.productId;
    const keepType = before && input.defectTypeId === before.defectTypeId;
    return {
      ...input,
      date: toDate(input.date)!,
      quantity: input.quantity === null ? null : new Prisma.Decimal(input.quantity),
      customerCode: sameCustomer ? before!.customerCode : customer.code,
      customerName: sameCustomer ? before!.customerName : customer.name,
      customerCountry: sameCustomer ? before!.customerCountry : customer.country,
      orderCode: order ? order.code : '',
      productCode: keepProduct ? before.productCode : product ? product.code : '',
      productNameZh: keepProduct ? before.productNameZh : product ? product.nameZh : '',
      productNameEn: keepProduct ? before.productNameEn : product ? product.nameEn : '',
      productSpec: keepProduct ? before.productSpec : product ? product.spec : '',
      unitCode: keepProduct ? before.unitCode : product ? product.unitCode : '',
      defectTypeZh: keepType ? before.defectTypeZh : defectType.nameZh,
      defectTypeEn: keepType ? before.defectTypeEn : defectType.nameEn,
    };
  }

  /** 编号按收到反馈的年月分段,例:QF202612-001 */
  private async nextCode(tx: Tx, date: string) {
    const prefix = `QF${date.slice(0, 7).replace('-', '')}`;
    const [row] = await tx.$queryRaw<{ last: number }[]>`
      INSERT INTO "NumberSequence" (key, last) VALUES (${prefix}, 1)
      ON CONFLICT (key) DO UPDATE SET last = "NumberSequence".last + 1
      RETURNING last`;
    if (!row) throw new AppError(500, 'server');
    return `${prefix}-${String(row.last).padStart(3, '0')}`;
  }
}

/** 做生产和验货的人也要看以前出过的问题,不含客户。三种权限有一种就行,所以在服务里判断 */
@Controller('quality/products')
@SignedIn()
export class QualityLessonController {
  constructor(private readonly quality: QualityService) {}

  @Get(':id/lessons')
  lessons(@CurrentActor() actor: Actor, @Param('id') id: string) {
    return this.quality.lessons(actor, id);
  }
}

/** 看得到哪些由 QualityService 按范围判断;谁能做哪个操作见 shared 的 QUALITY_FLOW */
@Controller('quality')
@Need('quality.view')
export class QualityController {
  constructor(private readonly quality: QualityService) {}

  @Get('cases')
  list(@CurrentActor() actor: Actor, @Query() query: unknown) {
    return this.quality.list(actor, query);
  }

  @Get('stats')
  stats(@CurrentActor() actor: Actor, @Query() query: unknown) {
    return this.quality.stats(actor, query);
  }

  @Get('options/customers')
  customers(@CurrentActor() actor: Actor, @Query() query: unknown) {
    return this.quality.customers(actor, query);
  }

  @Get('options/orders')
  orders(@CurrentActor() actor: Actor, @Query() query: unknown) {
    return this.quality.orders(actor, query);
  }

  @Get('options/products')
  products(@CurrentActor() actor: Actor, @Query() query: unknown) {
    return this.quality.products(actor, query);
  }

  @Get('options/batches')
  batches(@CurrentActor() actor: Actor, @Query() query: unknown) {
    return this.quality.batches(actor, query);
  }

  @Get('options/solvers')
  solvers() {
    return this.quality.solvers();
  }

  @Get('options/helpers')
  helpers() {
    return this.quality.helpers();
  }

  @Get('tasks/mine')
  myTasks(@CurrentActor() actor: Actor) {
    return this.quality.myTasks(actor);
  }

  @Need('quality.edit')
  @Post('cases')
  create(@CurrentActor() actor: Actor, @Body() body: unknown) {
    return this.quality.create(actor, body);
  }

  @Get('cases/:id')
  get(@CurrentActor() actor: Actor, @Param('id') id: string) {
    return this.quality.get(actor, id);
  }

  @Get('cases/:id/history')
  history(@CurrentActor() actor: Actor, @Param('id') id: string) {
    return this.quality.history(actor, id);
  }

  @Get('cases/:id/similar')
  similar(@CurrentActor() actor: Actor, @Param('id') id: string) {
    return this.quality.similar(actor, id);
  }

  @Get('cases/:id/trace')
  trace(@CurrentActor() actor: Actor, @Param('id') id: string) {
    return this.quality.trace(actor, id);
  }

  @Get('cases/:id/report')
  report(@CurrentActor() actor: Actor, @Param('id') id: string) {
    return this.quality.report(actor, id);
  }

  @Patch('cases/:id/report')
  saveReport(@CurrentActor() actor: Actor, @Param('id') id: string, @Body() body: unknown) {
    return this.quality.saveReport(actor, id, body);
  }

  @Need('quality.edit')
  @Patch('cases/:id')
  update(@CurrentActor() actor: Actor, @Param('id') id: string, @Body() body: unknown) {
    return this.quality.update(actor, id, body);
  }

  @Need('quality.solve')
  @Patch('cases/:id/solution')
  updateSolution(@CurrentActor() actor: Actor, @Param('id') id: string, @Body() body: unknown) {
    return this.quality.updateSolution(actor, id, body);
  }

  @Patch('cases/:id/reply')
  updateReply(@CurrentActor() actor: Actor, @Param('id') id: string, @Body() body: unknown) {
    return this.quality.updateReply(actor, id, body);
  }

  @Post('cases/:id/status')
  @HttpCode(200)
  setStatus(@CurrentActor() actor: Actor, @Param('id') id: string, @Body() body: unknown) {
    return this.quality.setStatus(actor, id, body);
  }

  @Post('cases/:id/tasks')
  addTask(@CurrentActor() actor: Actor, @Param('id') id: string, @Body() body: unknown) {
    return this.quality.addTask(actor, id, body);
  }

  @Patch('cases/:id/tasks/:taskId')
  updateTask(@CurrentActor() actor: Actor, @Param('id') id: string, @Param('taskId') taskId: string, @Body() body: unknown) {
    return this.quality.updateTask(actor, id, taskId, body);
  }

  @Post('cases/:id/tasks/:taskId/status')
  @HttpCode(200)
  taskStatus(@CurrentActor() actor: Actor, @Param('id') id: string, @Param('taskId') taskId: string, @Body() body: unknown) {
    return this.quality.taskStatus(actor, id, taskId, body);
  }

  @Post('cases/:id/notes')
  addNote(@CurrentActor() actor: Actor, @Param('id') id: string, @Body() body: unknown) {
    return this.quality.addNote(actor, id, body);
  }

  /** 请求内容就是文件本身,文件名等写在网址参数里 */
  @Post('cases/:id/files')
  addFile(@CurrentActor() actor: Actor, @Param('id') id: string, @Query() query: unknown, @Req() req: Request) {
    return this.quality.addFile(actor, id, query, req.body);
  }

  @Get('cases/:id/files/:fileId')
  file(@CurrentActor() actor: Actor, @Param('id') id: string, @Param('fileId') fileId: string) {
    return this.quality.file(actor, id, fileId);
  }

  @Post('cases/:id/files/:fileId/remove')
  @HttpCode(200)
  removeFile(@CurrentActor() actor: Actor, @Param('id') id: string, @Param('fileId') fileId: string) {
    return this.quality.removeFile(actor, id, fileId);
  }
}
