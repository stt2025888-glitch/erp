import { Body, Controller, Get, HttpCode, Injectable, Param, Patch, Post, Query } from '@nestjs/common';
import {
  can,
  canRefundInvoice,
  CASH_PERMISSIONS,
  CLAIM_FROM,
  CLAIM_STATUSES,
  claimActionSchema,
  claimSchema,
  day,
  fitsAmount,
  id as idField,
  month,
  REFUND_STATES,
  refundDeadlines,
  refundSettingSchema,
  type ClaimInput,
  type RefundMethod,
  type RefundState,
} from '@erp/shared';
import { z } from 'zod';
import { diff, writeAudit, type Actor, type Changes } from '../audit.js';
import { CurrentActor, Need } from '../auth/auth.guard.js';
import { Db, type Tx } from '../db.js';
import { D, dayOf, sum, toDate } from '../decimal.js';
import { AppError, conflict, fieldError, forbidden, isUniqueViolation, notFound, parse } from '../errors.js';
import { addEntry, voidEntry } from '../finance/bank-entry.js';
import { Prisma } from '../generated/prisma/client.js';
import { nextCode } from '../numbering.js';
import { receivedByOrder } from '../sales/follow.js';
import { findRates, historyOf, like, lockRefunds, pageQuery, todayOf, todayQuery, type RateFound } from './common.js';

// 出口退税:进度和申报。规则见 docs/customs.md

const newIdInput = z.object({ id: idField() });
const versionInput = z.object({ version: z.number().int().min(1) });
const listQuery = pageQuery.extend({ status: z.enum([...CLAIM_STATUSES, 'all']).optional(), period: month().optional() });
const trackQuery = pageQuery.extend({
  /** OPEN 还没申报完的 */
  status: z.enum([...REFUND_STATES, 'OPEN', 'all']).default('OPEN'),
  from: day().optional(),
  to: day().optional(),
  today: todayQuery,
});
const candidateQuery = z.object({ claimId: idField().optional(), from: day().optional(), to: day().optional(), declarationId: idField().optional() });

const full = { lines: { orderBy: { position: 'asc' } } } as const satisfies Prisma.RefundClaimInclude;
type Full = Prisma.RefundClaimGetPayload<{ include: typeof full }>;
const LIVE = { status: { not: 'VOID' } };
const cents = (v: D) => v.toDecimalPlaces(2);

interface OpenLine {
  id: string;
  declarationId: string;
  salesLineId: string;
  productId: string;
  unitCode: string;
  hsCode: string;
  exportedOn: string;
  left: D;
  quantity: D;
  fobBase: D;
}
interface Pool {
  id: string;
  productId: string;
  salesLineId: string | null;
  invoiceNo: string;
  date: Date;
  supplierName: string;
  nameZh: string;
  unitCode: string;
  usage: string;
  quantity: D;
  amount: D;
  tax: D;
  taxRate: D;
  left: D;
}

/**
 * 给报关单明细配发票:同一个产品、同一个单位,先配为同一行订单买的,再配日期早的。会从 pools 里扣掉。
 * 先按产品和订单分好组,几万行也不用每次从头找
 */
function matcher(pools: Pool[]) {
  const sorted = [...pools].sort((a, b) => a.date.getTime() - b.date.getTime() || a.invoiceNo.localeCompare(b.invoiceNo));
  const groups = (keyOf: (p: Pool) => string) => {
    const map = new Map<string, { list: Pool[]; head: number }>();
    for (const p of sorted) {
      const key = keyOf(p);
      const group = map.get(key);
      if (group) group.list.push(p);
      else map.set(key, { list: [p], head: 0 });
    }
    return map;
  };
  const goods = (p: { productId: string; unitCode: string }) => `${p.productId}|${p.unitCode}`;
  const byOrder = groups((p) => `${goods(p)}|${p.salesLineId}`);
  const byGoods = groups(goods);
  return (line: OpenLine) => {
    let need = line.left;
    const picks: { pool: Pool; quantity: D }[] = [];
    for (const group of [byOrder.get(`${goods(line)}|${line.salesLineId}`), byGoods.get(goods(line))]) {
      if (!group) continue;
      for (let i = group.head; i < group.list.length && need.gt(0); i++) {
        const pool = group.list[i]!;
        if (pool.left.gt(0)) {
          const quantity = D.min(need, pool.left);
          pool.left = pool.left.minus(quantity);
          need = need.minus(quantity);
          picks.push({ pool, quantity });
        }
        // 前面用完的下次不再看
        if (i === group.head && pool.left.lte(0)) group.head++;
      }
    }
    return { picks, missing: need };
  };
}
const refundRateOf = (rate: RateFound, taxRate: D) => D.min(rate.refundRate, taxRate);

@Injectable()
export class RefundsService {
  constructor(private readonly db: Db) {}

  // ───────────── 退税办法 ─────────────

  async setting() {
    const s = await this.db.refundSetting.findUniqueOrThrow({ where: { id: 1 } });
    return { method: s.method as RefundMethod, version: s.version, updatedByName: s.updatedByName, updatedAt: s.updatedAt };
  }
  async saveSetting(actor: Actor, body: unknown) {
    const { version, method } = parse(refundSettingSchema, body);
    await this.db.$transaction(async (tx) => {
      await lockRefunds(tx);
      const before = await tx.refundSetting.findUniqueOrThrow({ where: { id: 1 } });
      if (before.version !== version) throw conflict();
      if (before.method === method) return;
      await tx.refundSetting.update({ where: { id: 1 }, data: { method, updatedByName: actor.name, version: { increment: 1 } } });
      await writeAudit(tx, actor, { entity: 'refund-settings', entityId: '1', label: '', action: 'UPDATE', changes: { refundMethod: [before.method, method] } });
    });
    return this.setting();
  }

  // ───────────── 进度 ─────────────

  /** 每张报关单的退税走到哪一步 */
  async track(actor: Actor, query: unknown, take?: number) {
    const { page, pageSize, q, status: state, from, to, today } = parse(trackQuery, query);
    const text = `%${q.replace(/[\\%_]/g, '\\$&')}%`;
    const { method } = await this.setting();
    const rows = await this.db.$queryRaw<
      { id: string; code: string; status: string; refundable: boolean; refundNote: string; declarationNo: string; shipmentId: string; shipmentCode: string; customerName: string; currencyCode: string; baseCurrencyCode: string; exportedOn: Date | null; fob: D; fobBase: D | null; open: boolean; waiting: boolean; claimed: D; refunded: D; cost: D | null; claims: string[] | null }[]
    >`
      WITH used AS (
        SELECT x."declarationId", x."declarationLineId", x.quantity, x.amount, y.status, y.code, x.quantity * (i.amount + i.tax) / i.quantity AS cost
        FROM "RefundClaimLine" x JOIN "RefundClaim" y ON y.id = x."claimId" AND y.status <> 'VOID' LEFT JOIN "TaxInvoiceLine" i ON i.id = x."invoiceLineId"
      )
      SELECT d.id, d.code, d.status, d.refundable, d."refundNote", d."declarationNo", d."shipmentId", d."shipmentCode", d."customerName", d."currencyCode", d."baseCurrencyCode",
        d."exportedOn", d.fob, d."fobBase", COALESCE(c.claimed, 0) AS claimed, COALESCE(c.refunded, 0) AS refunded, c.cost, c.claims, COALESCE(c.waiting, false) AS waiting, o.open
      FROM "CustomsDeclaration" d
      JOIN (
        SELECT l."declarationId", bool_or(l.quantity > COALESCE(u.quantity, 0)) AS open
        FROM "DeclarationLine" l LEFT JOIN (SELECT "declarationLineId", sum(quantity) AS quantity FROM used GROUP BY 1) u ON u."declarationLineId" = l.id GROUP BY 1
      ) o ON o."declarationId" = d.id
      LEFT JOIN (
        SELECT "declarationId", sum(amount) AS claimed, CASE WHEN bool_and(cost IS NOT NULL) THEN sum(cost) END AS cost, sum(amount) FILTER (WHERE status = 'REFUNDED') AS refunded, bool_or(status <> 'REFUNDED') AS waiting, array_agg(DISTINCT code) AS claims
        FROM used GROUP BY 1
      ) c ON c."declarationId" = d.id
      WHERE d.status <> 'VOID'
        ${from ? Prisma.sql`AND d."exportedOn" >= ${from}::date` : Prisma.empty}
        ${to ? Prisma.sql`AND d."exportedOn" <= ${to}::date` : Prisma.empty}
        ${q ? Prisma.sql`AND (d.code ILIKE ${text} OR d."declarationNo" ILIKE ${text} OR d."shipmentCode" ILIKE ${text} OR d."customerName" ILIKE ${text})` : Prisma.empty}
      ORDER BY d."exportedOn" NULLS LAST, d.code`;

    // 只有还没申报完的要配发票、算预计能退多少
    const { lines, rates, pools } = await this.open(this.db, method, {});
    const match = matcher(pools);
    const estimate = new Map<string, { amount: D; cost: D; missing: boolean; noRate: boolean }>();
    lines.forEach((l, i) => {
      const sumUp = estimate.get(l.declarationId) ?? { amount: new D(0), cost: new D(0), missing: false, noRate: false };
      estimate.set(l.declarationId, sumUp);
      const rate = rates[i];
      const { picks, missing } = method === 'TRADER' ? match(l) : { picks: [], missing: new D(0) };
      if (missing.gt(0)) sumUp.missing = true;
      for (const p of picks) sumUp.cost = sumUp.cost.plus(p.pool.amount.plus(p.pool.tax).times(p.quantity).div(p.pool.quantity));
      if (!rate) {
        sumUp.noRate = true;
        return;
      }
      if (method === 'TRADER') for (const p of picks) sumUp.amount = sumUp.amount.plus(cents(p.pool.amount.times(p.quantity).div(p.pool.quantity).times(refundRateOf(rate, p.pool.taxRate)).div(100)));
      else sumUp.amount = sumUp.amount.plus(cents(l.fobBase.times(l.left).div(l.quantity).times(rate.refundRate).div(100)));
    });
    const on = todayOf(today);
    const soon = new Date(Date.parse(`${on}T00:00:00Z`) + 30 * 86_400_000).toISOString().slice(0, 10);
    const items = rows.map((r) => {
      const e = estimate.get(r.id);
      const s: RefundState = !r.refundable
        ? 'NONE'
        : r.status !== 'RELEASED'
          ? 'WAITING'
          : !r.open
            ? r.waiting
              ? 'CLAIMED'
              : 'DONE'
            : e?.noRate
              ? 'NO_RATE'
              : e?.missing
                ? 'NO_INVOICE'
                : 'READY';
      const exportedOn = dayOf(r.exportedOn);
      const deadlines = exportedOn && r.refundable ? refundDeadlines(exportedOn) : null;
      return {
        id: r.id,
        code: r.code,
        state: s,
        status: r.status,
        refundNote: r.refundNote,
        declarationNo: r.declarationNo,
        shipmentId: r.shipmentId,
        shipmentCode: r.shipmentCode,
        customerName: r.customerName,
        currencyCode: r.currencyCode,
        baseCurrencyCode: r.baseCurrencyCode,
        exportedOn,
        fob: new D(r.fob).toFixed(),
        fobBase: r.fobBase === null ? null : new D(r.fobBase).toFixed(),
        claimed: new D(r.claimed).toFixed(),
        refunded: new D(r.refunded).toFixed(),
        expected: (e?.amount ?? new D(0)).plus(r.claimed).toFixed(),
        claims: r.claims ?? [],
        claimBy: deadlines?.claimBy ?? null,
        limit: deadlines?.limit ?? null,
        /** 含税的采购成本。发票没配齐、退税率没录的先不算 */
        bought: method !== 'TRADER' || !r.refundable || r.status !== 'RELEASED' || e?.missing || e?.noRate || (new D(r.claimed).gt(0) && r.cost === null) ? null : (e?.cost ?? new D(0)).plus(r.cost ?? 0),
      };
    });
    const open = (i: (typeof items)[number]) => ['NO_RATE', 'NO_INVOICE', 'READY'].includes(i.state);
    const todo = items.filter(open);
    const shown = items.filter((i) => state === 'all' || (state === 'OPEN' ? open(i) || i.state === 'WAITING' : i.state === state));
    const pageRows = take ? shown.slice(0, take) : shown.slice((page - 1) * pageSize, page * pageSize);
    const money = await this.collected(pageRows.map((r) => r.shipmentId));
    // 换汇成本看得出利润,要有看成本和利润的权限
    const costs = can(actor.permissions, 'sales.margin') && method === 'TRADER' ? await this.exchangeCosts(pageRows) : null;
    return {
      method,
      items: pageRows.map(({ bought: _, ...r }) => ({ ...r, collected: money.get(r.shipmentId) ?? null, ...(costs && { exchange: costs.get(r.id) ?? null }) })),
      total: shown.length,
      summary: {
        todo: todo.length,
        expected: sum(todo.map((i) => new D(i.expected).minus(i.claimed))).toFixed(),
        noInvoice: todo.filter((i) => i.state === 'NO_INVOICE').length,
        noRate: todo.filter((i) => i.state === 'NO_RATE').length,
        /** 一个月内到申报期限或者已经过了 */
        urgent: todo.filter((i) => i.claimBy! <= soon).length,
      },
    };
  }

  /**
   * 出口换汇成本:换回一块外币要花多少本位币 =(含税采购成本 + 国内费用 - 退税)÷ 离岸价。比汇率低才有赚。
   * 国内费用是记在这票货上的费用,运费和保险费不算(离岸价里没有);一票货分几张报关单时按离岸价分摊
   */
  private async exchangeCosts(rows: { id: string; shipmentId: string; fob: string; fobBase: string | null; expected: string; bought: D | null }[]) {
    const ready = rows.filter((r) => r.bought && r.fobBase && new D(r.fob).gt(0));
    const shipmentIds = [...new Set(ready.map((r) => r.shipmentId))];
    const [fees, shares] = await Promise.all([
      this.db.expense.groupBy({ by: ['shipmentId'], where: { status: 'VALID', shipmentId: { in: shipmentIds }, type: { notIn: ['FREIGHT', 'INSURANCE'] } }, _sum: { baseAmount: true } }),
      this.db.customsDeclaration.groupBy({ by: ['shipmentId'], where: { status: { not: 'VOID' }, shipmentId: { in: shipmentIds } }, _sum: { fob: true } }),
    ]);
    return new Map(
      ready.map((r) => {
        const all = new D(shares.find((s) => s.shipmentId === r.shipmentId)?._sum.fob ?? r.fob);
        const fee = new D(fees.find((f) => f.shipmentId === r.shipmentId)?._sum.baseAmount ?? 0).times(r.fob).div(all);
        const cost = r.bought!.plus(fee).minus(r.expected);
        const [each, rate] = [cost.div(r.fob), new D(r.fobBase!).div(r.fob)];
        return [r.id, { bought: cents(r.bought!).toFixed(), fee: cents(fee).toFixed(), refund: r.expected, each: each.toDecimalPlaces(4).toFixed(), rate: rate.toDecimalPlaces(4).toFixed(), loss: each.gt(rate) }] as const;
      }),
    );
  }

  /** 一张申报单的明细,按出口和进货两张表排,照着在申报系统里填。同一个关联号的出口和进货是对应的 */
  async claimLines(query: unknown) {
    const { claimId } = parse(z.object({ claimId: idField() }), query);
    const r = await this.find(this.db, claimId);
    const [declared, invoices] = await Promise.all([
      this.db.declarationLine.findMany({ where: { id: { in: r.lines.map((l) => l.declarationLineId) } }, select: { id: true, position: true, quantity: true, fob: true, fobBase: true, declaration: { select: { currencyCode: true } } } }),
      this.db.taxInvoiceLine.findMany({ where: { id: { in: r.lines.flatMap((l) => l.invoiceLineId ?? []) } }, select: { id: true, nameZh: true, unitCode: true, taxRate: true, invoice: { select: { supplier: { select: { taxNo: true } } } } } }),
    ]);
    const ids = [...new Set(r.lines.map((l) => l.declarationLineId))];
    const linkOf = (id: string) => String(ids.indexOf(id) + 1).padStart(4, '0');
    const head = { period: r.period, batchNo: r.batchNo, code: r.code };
    return {
      items: [
        ...ids.map((id) => {
          const mine = r.lines.filter((l) => l.declarationLineId === id);
          const d = declared.find((x) => x.id === id)!;
          const quantity = sum(mine.map((l) => new D(l.quantity)));
          const share = (v: D | null) => (v === null ? null : new D(v).times(quantity).div(d.quantity).toDecimalPlaces(2).toFixed());
          const l = mine[0]!;
          return { ...head, side: 'OUT', linkNo: linkOf(id), declarationNo: l.declarationNo, itemNo: d.position, exportedOn: dayOf(l.exportedOn), hsCode: l.hsCode, nameZh: l.nameZh, unitCode: l.unitCode, quantity: quantity.toFixed(), currencyCode: d.declaration.currencyCode, fob: share(d.fob), fobBase: share(d.fobBase), refundRate: l.refundRate.toFixed(), shipmentCode: l.shipmentCode };
        }),
        ...r.lines.flatMap((l) => {
          const i = invoices.find((x) => x.id === l.invoiceLineId);
          if (!i) return [];
          return [{ ...head, side: 'IN', linkNo: linkOf(l.declarationLineId), invoiceNo: l.invoiceNo, invoiceDate: dayOf(l.invoiceDate), supplierName: l.supplierName, supplierTaxNo: i.invoice.supplier.taxNo, hsCode: l.hsCode, nameZh: i.nameZh, unitCode: i.unitCode, quantity: l.quantity.toFixed(), base: l.base.toFixed(), taxRate: i.taxRate.toFixed(), refundRate: l.refundRate.toFixed(), amount: l.amount.toFixed() }];
        }),
      ],
    };
  }

  /** 这票货对应的订单收了多少款(%)。没收齐的要在收汇期限前收回来 */
  private async collected(shipmentIds: string[]) {
    const lines = await this.db.shipmentLine.findMany({ where: { shipmentId: { in: shipmentIds } }, select: { shipmentId: true, orderId: true }, distinct: ['shipmentId', 'orderId'] });
    const orders = await this.db.salesDocument.findMany({ where: { id: { in: [...new Set(lines.map((l) => l.orderId))] } }, select: { id: true, total: true } });
    const received = await receivedByOrder(this.db, orders.map((o) => o.id));
    return new Map(
      shipmentIds.map((id) => {
        const mine = orders.filter((o) => lines.some((l) => l.shipmentId === id && l.orderId === o.id));
        const total = sum(mine.map((o) => new D(o.total)));
        if (total.lte(0)) return [id, null];
        // 一张订单多收的不补另一张
        const got = sum(mine.map((o) => D.max(D.min(received.get(o.id) ?? 0, o.total), 0)));
        return [id, got.div(total).times(100).toDecimalPlaces(0, D.ROUND_DOWN).toFixed()];
      }),
    );
  }

  /** 已放行、可以退税、还没配进申报的报关单明细,和还能用的发票。except 是正在修改的那张申报单 */
  private async open(client: Db | Tx, method: RefundMethod, { except, from, to, declarationId }: { except?: string; from?: string; to?: string; declarationId?: string }) {
    const live = except ? Prisma.sql`AND y.id <> ${except}::uuid` : Prisma.empty;
    const rows = await client.$queryRaw<(Omit<OpenLine, 'exportedOn'> & { exportedOn: Date })[]>`
      SELECT l.id, l."declarationId", l."salesLineId", l."productId", l."unitCode", l."hsCode", d."exportedOn", l.quantity, l."fobBase", l.quantity - COALESCE(u.quantity, 0) AS left
      FROM "DeclarationLine" l
      JOIN "CustomsDeclaration" d ON d.id = l."declarationId" AND d.status = 'RELEASED' AND d.refundable
      LEFT JOIN LATERAL (
        SELECT sum(x.quantity) AS quantity FROM "RefundClaimLine" x JOIN "RefundClaim" y ON y.id = x."claimId" AND y.status <> 'VOID' ${live} WHERE x."declarationLineId" = l.id
      ) u ON true
      WHERE l.quantity > COALESCE(u.quantity, 0)
        ${from ? Prisma.sql`AND d."exportedOn" >= ${from}::date` : Prisma.empty}
        ${to ? Prisma.sql`AND d."exportedOn" <= ${to}::date` : Prisma.empty}
        ${declarationId ? Prisma.sql`AND d.id = ${declarationId}::uuid` : Prisma.empty}
      ORDER BY d."exportedOn", d.code, l.position`;
    const lines: OpenLine[] = rows.map((r) => ({ ...r, exportedOn: dayOf(r.exportedOn)!, quantity: new D(r.quantity), fobBase: new D(r.fobBase), left: new D(r.left) }));
    const rates = await findRates(client, lines.map((l) => ({ hsCode: l.hsCode, on: l.exportedOn })));
    const productIds = [...new Set(lines.map((l) => l.productId))];
    const pools =
      method === 'TRADER' && productIds.length
        ? await client.$queryRaw<Pool[]>`
            SELECT l.id, l."productId", l."salesLineId", l."nameZh", l."unitCode", i."invoiceNo", i.date, i."supplierName", i.usage, l.quantity, l.amount, l.tax, l."taxRate", l.quantity - COALESCE(u.quantity, 0) AS left
            FROM "TaxInvoiceLine" l
            JOIN "TaxInvoice" i ON i.id = l."invoiceId" AND i.status = 'VALID' AND i.kind <> 'NORMAL' AND i.usage <> 'DEDUCT'
            LEFT JOIN LATERAL (
              SELECT sum(x.quantity) AS quantity FROM "RefundClaimLine" x JOIN "RefundClaim" y ON y.id = x."claimId" AND y.status <> 'VOID' ${live} WHERE x."invoiceLineId" = l.id
            ) u ON true
            WHERE l."productId" = ANY(${productIds}::uuid[]) AND l.quantity > COALESCE(u.quantity, 0)`
        : [];
    return { lines, rates, pools: pools.map((p) => ({ ...p, quantity: new D(p.quantity), amount: new D(p.amount), tax: new D(p.tax), taxRate: new D(p.taxRate), left: new D(p.left) })) };
  }

  /** 做申报单时能选的报关单明细,连同自动配好的发票 */
  async candidates(query: unknown) {
    const { claimId, ...filters } = parse(candidateQuery, query);
    const { method } = await this.setting();
    const { lines, rates, pools } = await this.open(this.db, method, { ...filters, except: claimId });
    const all = pools.map((p) => ({ ...p }));
    const match = matcher(pools);
    const shown = lines.slice(0, 500);
    const details = await this.db.declarationLine.findMany({
      where: { id: { in: shown.map((l) => l.id) } },
      include: { declaration: { select: { code: true, declarationNo: true, shipmentCode: true, customerName: true } } },
    });
    return {
      method,
      more: lines.length > shown.length,
      lines: shown.map((l, i) => {
        const d = details.find((x) => x.id === l.id)!;
        const { picks, missing } = match(l);
        return {
          declarationLineId: l.id,
          declarationId: l.declarationId,
          declarationCode: d.declaration.code,
          declarationNo: d.declaration.declarationNo,
          shipmentCode: d.declaration.shipmentCode,
          customerName: d.declaration.customerName,
          exportedOn: l.exportedOn,
          productId: l.productId,
          productCode: d.productCode,
          hsCode: l.hsCode,
          nameZh: d.nameZh,
          unitCode: d.unitCode,
          quantity: l.quantity.toFixed(),
          left: l.left.toFixed(),
          fobBase: l.fobBase.toFixed(),
          vatRate: rates[i]?.vatRate ?? null,
          refundRate: rates[i]?.refundRate ?? null,
          missing: method === 'TRADER' ? missing.toFixed() : '0',
          matches: picks.map((p) => ({ invoiceLineId: p.pool.id, quantity: p.quantity.toFixed() })),
        };
      }),
      /** 这些产品还能用的发票 */
      invoices: all.map((p) => ({
        invoiceLineId: p.id,
        productId: p.productId,
        invoiceNo: p.invoiceNo,
        date: dayOf(p.date)!,
        supplierName: p.supplierName,
        nameZh: p.nameZh,
        unitCode: p.unitCode,
        usage: p.usage,
        quantity: p.quantity.toFixed(),
        left: p.left.toFixed(),
        amount: p.amount.toFixed(),
        taxRate: p.taxRate.toFixed(),
      })),
    };
  }

  // ───────────── 申报单 ─────────────

  async list(query: unknown, take?: number) {
    const { page, pageSize, q, status, period } = parse(listQuery, query);
    const where: Prisma.RefundClaimWhereInput = {
      status: status === 'all' ? undefined : (status ?? { not: 'VOID' }),
      period,
      OR: q
        ? [{ code: like(q) }, { remark: like(q) }, { lines: { some: { OR: [{ declarationNo: like(q) }, { declarationCode: like(q) }, { shipmentCode: like(q) }, { invoiceNo: like(q) }, { nameZh: like(q) }] } } }]
        : undefined,
    };
    const year = new Date().getUTCFullYear();
    const [rows, total, waiting, back] = await Promise.all([
      this.db.refundClaim.findMany({ where, include: { lines: { select: { declarationId: true } } }, orderBy: [{ period: 'desc' }, { code: 'desc' }], skip: take ? 0 : (page - 1) * pageSize, take: take ?? pageSize }),
      take ? 0 : this.db.refundClaim.count({ where }),
      this.db.refundClaim.aggregate({ where: { status: { in: ['SUBMITTED', 'APPROVED'] } }, _sum: { refund: true }, _count: true }),
      this.db.refundClaim.aggregate({ where: { status: 'REFUNDED', refundedOn: { gte: toDate(`${year}-01-01`) } }, _sum: { refundedAmount: true } }),
    ]);
    return {
      items: rows.map(({ lines, ...r }) => ({ ...this.head(r), declarations: new Set(lines.map((l) => l.declarationId)).size, lineCount: lines.length })),
      total,
      summary: { waiting: new D(waiting._sum.refund ?? 0).toFixed(), waitingCount: waiting._count, year, refunded: new D(back._sum.refundedAmount ?? 0).toFixed() },
    };
  }

  async get(id: string) {
    const r = await this.find(this.db, id);
    const declarations = await this.db.customsDeclaration.findMany({
      where: { id: { in: [...new Set(r.lines.map((l) => l.declarationId))] } },
      select: { id: true, code: true, declarationNo: true, exportedOn: true, shipmentId: true, shipmentCode: true, customerName: true, broker: true, shipment: { select: { blNo: true, vessel: true, tradeDocuments: { select: { type: true, status: true, docNo: true } }, lines: { select: { orderCode: true } } } } },
      orderBy: [{ exportedOn: 'asc' }, { code: 'asc' }],
    });
    const entry = r.bankEntryId ? await this.db.bankEntry.findUnique({ where: { id: r.bankEntryId }, select: { id: true, code: true, bank: true, status: true } }) : null;
    const invoices = await this.db.taxInvoiceLine.findMany({ where: { id: { in: r.lines.flatMap((l) => l.invoiceLineId ?? []) } }, select: { id: true, purchaseOrderCode: true, productCode: true, invoice: { select: { id: true, usage: true } } } });
    return {
      ...this.head(r),
      /** 到账时记进银行账户的那一笔 */
      bankEntry: entry,
      lines: r.lines.map((l) => {
        const invoice = invoices.find((i) => i.id === l.invoiceLineId);
        return {
          declarationId: l.declarationId,
          declarationLineId: l.declarationLineId,
          declarationCode: l.declarationCode,
          declarationNo: l.declarationNo,
          exportedOn: dayOf(l.exportedOn)!,
          shipmentCode: l.shipmentCode,
          hsCode: l.hsCode,
          nameZh: l.nameZh,
          unitCode: l.unitCode,
          quantity: l.quantity.toFixed(),
          invoiceLineId: l.invoiceLineId,
          invoiceNo: l.invoiceNo,
          invoiceDate: dayOf(l.invoiceDate),
          invoiceUsage: invoice?.invoice.usage ?? null,
          invoiceId: invoice?.invoice.id ?? null,
          supplierName: l.supplierName,
          vatRate: l.vatRate.toFixed(),
          refundRate: l.refundRate.toFixed(),
          base: l.base.toFixed(),
          amount: l.amount.toFixed(),
          lost: l.lost.toFixed(),
        };
      }),
      /** 备案单证:合同、运输单据和委托报关的单据收齐没有 */
      filing: declarations.map((d) => ({
        id: d.id,
        code: d.code,
        declarationNo: d.declarationNo,
        exportedOn: dayOf(d.exportedOn),
        shipmentId: d.shipmentId,
        shipmentCode: d.shipmentCode,
        customerName: d.customerName,
        broker: d.broker,
        blNo: d.shipment.blNo,
        vessel: d.shipment.vessel,
        orders: [...new Set(d.shipment.lines.map((l) => l.orderCode))],
        purchases: [...new Set(r.lines.filter((l) => l.declarationId === d.id).flatMap((l) => invoices.find((i) => i.id === l.invoiceLineId)?.purchaseOrderCode || []))],
        documents: d.shipment.tradeDocuments,
      })),
    };
  }

  async history(id: string) {
    await this.find(this.db, id);
    return historyOf(this.db, 'refund-claims', id);
  }

  async create(actor: Actor, body: unknown) {
    const { id } = parse(newIdInput, body);
    const input = parse(claimSchema, body);
    const existing = async () => {
      const row = await this.db.refundClaim.findUnique({ where: { id } });
      if (row && row.createdById !== actor.id) throw conflict();
      return row && this.get(id);
    };
    const created = await existing();
    if (created) return created;
    try {
      await this.db.$transaction(async (tx) => {
        await lockRefunds(tx);
        const { lines, ...head } = await this.resolve(tx, id, input);
        const code = await nextCode(tx, 'TX', `${input.period}-01`);
        await tx.refundClaim.create({ data: { ...head, id, code, createdById: actor.id, createdByName: actor.name } });
        await tx.refundClaimLine.createMany({ data: lines });
        await this.audit(tx, actor, id, code, 'CREATE', diff(null, await this.describe(tx, id)));
      });
    } catch (e) {
      const row = isUniqueViolation(e) ? await existing() : null;
      if (row) return row;
      throw e;
    }
    return this.get(id);
  }

  async update(actor: Actor, id: string, body: unknown) {
    const { version } = parse(versionInput, body);
    await this.db.$transaction(async (tx) => {
      await lockRefunds(tx);
      const row = await this.find(tx, id);
      if (row.version !== version) throw conflict();
      if (row.status !== 'DRAFT') throw new AppError(422, 'salesStatus');
      const before = await this.describe(tx, id);
      const input = parse(claimSchema, { ...this.contentOf(row), ...(body as object) });
      const { lines, ...head } = await this.resolve(tx, id, input);
      await this.bump(tx, row, head);
      await tx.refundClaimLine.deleteMany({ where: { claimId: id } });
      await tx.refundClaimLine.createMany({ data: lines });
      await this.audit(tx, actor, id, row.code, 'UPDATE', diff(before, await this.describe(tx, id)));
    });
    return this.get(id);
  }

  async act(actor: Actor, id: string, body: unknown) {
    const { version, action, on, amount, accountId, place, note } = parse(claimActionSchema, body);
    await this.db.$transaction(async (tx) => {
      await lockRefunds(tx);
      const row = await this.find(tx, id);
      if (row.version !== version) throw conflict();
      if (!CLAIM_FROM[action].includes(row.status as never)) throw new AppError(422, 'salesStatus');
      const at = on ? toDate(on) : null;
      const after = (d: Date | null) => {
        if (d && at! < d) throw fieldError('on', 'beforePrevious');
      };
      if (action === 'SUBMIT') {
        // 草稿放久了,退税率、发票可能变了,重新算一遍
        const { lines, ...head } = await this.resolve(tx, id, this.contentOf(row));
        const same = lines.every((l, i) => (['base', 'amount', 'lost', 'refundRate', 'vatRate', 'quantity'] as const).every((k) => new D(l[k]).equals(row.lines[i]![k])));
        if (!same || head.method !== row.method) throw new AppError(422, 'claimStale');
        after(lines.map((l) => l.exportedOn).sort((a, b) => b.getTime() - a.getTime())[0]!);
        const unmarked = await tx.taxInvoiceLine.count({ where: { id: { in: row.lines.flatMap((l) => l.invoiceLineId ?? []) }, invoice: { usage: { not: 'REFUND' } } } });
        if (unmarked) throw new AppError(422, 'invoiceNotMarked');
        await this.bump(tx, row, { status: 'SUBMITTED', submittedOn: at, statusNote: '' });
      } else if (action === 'APPROVE') {
        after(row.submittedOn);
        await this.bump(tx, row, { status: 'APPROVED', approvedOn: at, statusNote: '' });
      } else if (action === 'REFUND') {
        after(row.approvedOn);
        if (new D(amount!).gt(row.refund)) throw fieldError('amount', 'taxRefundTooMuch');
        const entry = accountId ? await this.deposit(tx, actor, row, { accountId, date: on!, amount: amount! }) : null;
        await this.bump(tx, row, { status: 'REFUNDED', refundedOn: at, refundedAmount: amount, bankEntryId: entry?.id, statusNote: note });
      } else if (action === 'UNREFUND') {
        const entry = row.bankEntryId ? await tx.bankEntry.findUniqueOrThrow({ where: { id: row.bankEntryId } }) : null;
        // 记进银行账户的那一笔一起作废;已经在“账户余额”里作废过的不用管
        if (entry?.status === 'VALID') {
          this.checkBank(actor);
          await voidEntry(tx, actor, entry, entry.version, `${row.code} ${note}`, 'note');
        }
        await this.bump(tx, row, { status: 'APPROVED', refundedOn: null, refundedAmount: null, bankEntryId: null, statusNote: note });
      } else if (action === 'FILE') {
        after(row.submittedOn);
        await this.bump(tx, row, { filedOn: at, filedPlace: place });
      } else if (action === 'NOTE') {
        await this.bump(tx, row, { statusNote: note });
      } else if (action === 'REOPEN') {
        await this.bump(tx, row, { status: 'DRAFT', submittedOn: null, approvedOn: null, statusNote: note });
      } else await this.bump(tx, row, { status: 'VOID', statusNote: note });
      await this.audit(tx, actor, id, row.code, { SUBMIT: 'SUBMITTED', APPROVE: 'APPROVED', REFUND: 'REFUNDED', UNREFUND: 'UNREFUNDED', FILE: 'FILED', NOTE: 'UPDATE', REOPEN: 'REOPEN', VOID: 'VOID' }[action], {
        ...(on && { date: [null, on] }),
        ...(action === 'REFUND' && { amount: [null, `${amount} ${row.baseCurrencyCode}`] }),
        ...(action === 'FILE' && { filedPlace: [row.filedPlace || null, place] }),
        ...(note && { note: [null, note] }),
      });
    });
    return this.get(id);
  }

  // ───────────── 内部 ─────────────

  /** 动银行账户要有付款那边的权限 */
  private checkBank(actor: Actor) {
    if (!(['payment.edit', ...CASH_PERMISSIONS] as const).every((p) => can(actor.permissions, p))) throw forbidden();
  }

  /** 到账的钱记进银行账户,是其他收入里的出口退税 */
  private async deposit(tx: Tx, actor: Actor, row: Full, { accountId, date, amount }: { accountId: string; date: string; amount: string }) {
    this.checkBank(actor);
    const account = await tx.companyBankAccount.findUnique({ where: { id: accountId }, select: { currencyCode: true } });
    if (!account) throw fieldError('accountId', 'reference');
    if (account.currencyCode !== row.baseCurrencyCode) throw fieldError('accountId', 'bankCurrency');
    try {
      return await addEntry(tx, actor, crypto.randomUUID(), { kind: 'IN', type: 'TAX_REFUND', date, accountId, amount, reference: row.code });
    } catch (e) {
      // 锁账、日期太晚这些错标在到账日期上
      throw e instanceof AppError && e.fields?.[0]?.path === 'date' ? fieldError('on', e.fields[0].code) : e;
    }
  }

  /** 算每行的计税依据和退税额。已经拿了 lockRefunds 的锁 */
  private async resolve(tx: Tx, id: string, input: ClaimInput) {
    const { method } = await tx.refundSetting.findUniqueOrThrow({ where: { id: 1 } });
    const trader = method === 'TRADER';
    const { baseCurrencyCode } = await tx.company.findUniqueOrThrow({ where: { id: 1 } });
    const declared = await tx.declarationLine.findMany({ where: { id: { in: input.lines.map((l) => l.declarationLineId) } }, include: { declaration: true } });
    const invoices = await tx.taxInvoiceLine.findMany({ where: { id: { in: input.lines.flatMap((l) => l.invoiceLineId ?? []) } }, include: { invoice: true } });
    const others = { claim: { ...LIVE, id: { not: id } } };
    const usedLines = await tx.refundClaimLine.groupBy({ by: ['declarationLineId'], where: { declarationLineId: { in: declared.map((d) => d.id) }, ...others }, _sum: { quantity: true, base: true } });
    const usedInvoices = await tx.refundClaimLine.groupBy({ by: ['invoiceLineId'], where: { invoiceLineId: { in: invoices.map((i) => i.id) }, ...others }, _sum: { quantity: true, base: true } });
    // 一边算一边扣,同一行在这张申报单里用几次也不会超
    const pool = (rows: { quantity: D; amount: D }, used?: { quantity: D | null; base: D | null }) => ({ all: rows, quantity: new D(rows.quantity).minus(used?.quantity ?? 0), base: new D(rows.amount).minus(used?.base ?? 0) });
    const declaredLeft = new Map(declared.map((d) => [d.id, pool({ quantity: d.quantity, amount: new D(d.fobBase ?? 0) }, usedLines.find((u) => u.declarationLineId === d.id)?._sum)]));
    const invoiceLeft = new Map(invoices.map((i) => [i.id, pool(i, usedInvoices.find((u) => u.invoiceLineId === i.id)?._sum)]));
    /** 用掉一部分,最后一次拿余数,几次加起来刚好等于整行 */
    const take = (p: ReturnType<typeof pool>, quantity: string) => {
      const base = p.quantity.equals(quantity) ? p.base : D.min(cents(p.all.amount.times(quantity).div(p.all.quantity)), p.base);
      p.quantity = p.quantity.minus(quantity);
      p.base = p.base.minus(base);
      return base;
    };
    const rates = await findRates(tx, input.lines.map((l) => {
      const d = declared.find((x) => x.id === l.declarationLineId);
      return { hsCode: d?.hsCode ?? '', on: dayOf(d?.declaration.exportedOn ?? null) ?? '' };
    }));

    const lines = input.lines.map((l, i) => {
      const path = `lines.${i}`;
      const d = declared.find((x) => x.id === l.declarationLineId);
      if (!d || d.declaration.status !== 'RELEASED' || !d.declaration.refundable) throw fieldError(`${path}.declarationLineId`, 'reference');
      const left = declaredLeft.get(d.id)!;
      if (left.quantity.lt(l.quantity)) throw fieldError(`${path}.quantity`, 'overDeclared');
      const rate = rates[i];
      if (!rate) throw fieldError(`${path}.declarationLineId`, 'refundRateMissing');
      const inv = l.invoiceLineId ? invoices.find((x) => x.id === l.invoiceLineId) : undefined;
      let base = take(left, l.quantity);
      let vatRate = new D(rate.vatRate);
      let refundRate = new D(rate.refundRate);
      if (trader) {
        if (!l.invoiceLineId) throw fieldError(`${path}.invoiceLineId`, 'required');
        if (!inv || inv.invoice.status !== 'VALID' || !canRefundInvoice(inv.invoice)) throw fieldError(`${path}.invoiceLineId`, 'reference');
        if (inv.productId !== d.productId || inv.unitCode !== d.unitCode) throw fieldError(`${path}.invoiceLineId`, 'invoiceProduct');
        const rest = invoiceLeft.get(inv.id)!;
        if (rest.quantity.lt(l.quantity)) throw fieldError(`${path}.quantity`, 'overInvoice');
        base = take(rest, l.quantity);
        vatRate = new D(inv.taxRate);
        refundRate = refundRateOf(rate, vatRate);
      } else if (l.invoiceLineId) throw fieldError(`${path}.invoiceLineId`, 'reference');
      base = cents(base);
      return {
        claimId: id,
        position: i + 1,
        declarationId: d.declarationId,
        declarationLineId: d.id,
        declarationCode: d.declaration.code,
        declarationNo: d.declaration.declarationNo,
        exportedOn: d.declaration.exportedOn!,
        shipmentCode: d.declaration.shipmentCode,
        hsCode: d.hsCode,
        nameZh: d.nameZh,
        unitCode: d.unitCode,
        quantity: l.quantity,
        invoiceLineId: inv?.id ?? null,
        invoiceNo: inv?.invoice.invoiceNo ?? '',
        invoiceDate: inv?.invoice.date ?? null,
        supplierName: inv?.invoice.supplierName ?? '',
        vatRate,
        refundRate,
        base,
        amount: cents(base.times(refundRate).div(100)),
        lost: cents(base.times(vatRate.minus(refundRate)).div(100)),
      };
    });
    const total = (k: 'base' | 'amount' | 'lost') => sum(lines.map((l) => l[k]));
    const amount = total('amount');
    if (!fitsAmount(total('base').toFixed())) throw new AppError(422, 'salesTooLarge');
    return {
      period: input.period,
      batchNo: input.batchNo.padStart(3, '0'),
      remark: input.remark,
      method,
      baseCurrencyCode,
      base: total('base'),
      amount,
      lost: total('lost'),
      creditBalance: trader ? '0' : input.creditBalance,
      // 生产企业先抵内销应交的税,留抵税额不够退的部分结转下期
      refund: trader ? amount : D.min(amount, input.creditBalance),
      lines,
    };
  }

  private contentOf(r: Full): ClaimInput {
    return {
      period: r.period,
      batchNo: r.batchNo,
      creditBalance: r.creditBalance.toFixed(),
      remark: r.remark,
      lines: r.lines.map((l) => ({ declarationLineId: l.declarationLineId, invoiceLineId: l.invoiceLineId, quantity: l.quantity.toFixed() })),
    };
  }
  private async describe(tx: Tx, id: string) {
    const r = await this.find(tx, id);
    return {
      period: r.period,
      claimBatch: r.batchNo,
      refundMethod: r.method,
      base: r.base.toFixed(),
      refund: r.refund.toFixed(),
      ...(r.method === 'MANUFACTURER' && { creditBalance: r.creditBalance.toFixed() }),
      remark: r.remark,
      claimLines: r.lines.map((l) => `${l.declarationNo} ${l.nameZh} ${l.quantity.toFixed()} ${l.unitCode}${l.invoiceNo && ` / ${l.invoiceNo}`} / ${l.base.toFixed()} × ${l.refundRate.toFixed()}% = ${l.amount.toFixed()}`),
    };
  }
  private head(r: Omit<Full, 'lines'>) {
    return {
      id: r.id,
      code: r.code,
      status: r.status,
      method: r.method as RefundMethod,
      period: r.period,
      batchNo: r.batchNo,
      baseCurrencyCode: r.baseCurrencyCode,
      base: r.base.toFixed(),
      amount: r.amount.toFixed(),
      lost: r.lost.toFixed(),
      creditBalance: r.creditBalance.toFixed(),
      refund: r.refund.toFixed(),
      submittedOn: dayOf(r.submittedOn),
      approvedOn: dayOf(r.approvedOn),
      refundedOn: dayOf(r.refundedOn),
      refundedAmount: r.refundedAmount?.toFixed() ?? null,
      filedOn: dayOf(r.filedOn),
      filedPlace: r.filedPlace,
      remark: r.remark,
      statusNote: r.statusNote,
      version: r.version,
      createdByName: r.createdByName,
      createdAt: r.createdAt,
    };
  }
  private async find(client: Db | Tx, id: string): Promise<Full> {
    if (!idField().safeParse(id).success) throw notFound();
    const row = await client.refundClaim.findUnique({ where: { id }, include: full });
    if (!row) throw notFound();
    return row;
  }
  private async bump(tx: Tx, r: Full, data: Prisma.RefundClaimUncheckedUpdateManyInput) {
    const { count } = await tx.refundClaim.updateMany({ where: { id: r.id, version: r.version }, data: { ...data, version: { increment: 1 } } });
    if (count === 0) throw conflict();
  }
  private audit(tx: Tx, actor: Actor, id: string, label: string, action: string, changes: Changes) {
    return writeAudit(tx, actor, { entity: 'refund-claims', entityId: id, label, action, changes });
  }
}

@Controller('refund-claims')
export class RefundsController {
  constructor(private readonly refunds: RefundsService) {}

  @Need('refund.view')
  @Get()
  list(@Query() query: unknown) {
    return this.refunds.list(query);
  }

  @Need('refund.view')
  @Get('tracking')
  track(@CurrentActor() actor: Actor, @Query() query: unknown) {
    return this.refunds.track(actor, query);
  }

  @Need('refund.view')
  @Get('setting')
  setting() {
    return this.refunds.setting();
  }

  @Need('refund.edit')
  @Patch('setting')
  saveSetting(@CurrentActor() actor: Actor, @Body() body: unknown) {
    return this.refunds.saveSetting(actor, body);
  }

  @Need('refund.edit')
  @Get('candidates')
  candidates(@Query() query: unknown) {
    return this.refunds.candidates(query);
  }

  @Need('refund.view')
  @Get(':id')
  get(@Param('id') id: string) {
    return this.refunds.get(id);
  }

  @Need('refund.view')
  @Get(':id/history')
  history(@Param('id') id: string) {
    return this.refunds.history(id);
  }

  @Need('refund.edit')
  @Post()
  create(@CurrentActor() actor: Actor, @Body() body: unknown) {
    return this.refunds.create(actor, body);
  }

  @Need('refund.edit')
  @Patch(':id')
  update(@CurrentActor() actor: Actor, @Param('id') id: string, @Body() body: unknown) {
    return this.refunds.update(actor, id, body);
  }

  @Need('refund.edit')
  @Post(':id/action')
  @HttpCode(200)
  act(@CurrentActor() actor: Actor, @Param('id') id: string, @Body() body: unknown) {
    return this.refunds.act(actor, id, body);
  }
}
