import type { BatchStatus, StockKind } from '@erp/shared';
import type { Actor } from '../audit.js';
import type { Db, Tx } from '../db.js';
import { D, dayOf, money4, toDate } from '../decimal.js';
import { AppError, conflict, fieldError, isUniqueViolation, notFound } from '../errors.js';
import { Prisma } from '../generated/prisma/client.js';
import { nextCode } from '../numbering.js';
import { lockBaseCurrency } from '../system/company.js';

// 库存过账。所有让库存增减的模块都只能调用这里的 postStock 和 reverseStock,规则见 docs/stock.md

const PREFIX: Record<StockKind, string> = {
  IN: 'IN',
  OUT: 'OUT',
  TRANSFER: 'TR',
  COUNT: 'CT',
  REVALUE: 'RV',
  PURCHASE: 'GR',
  PURCHASE_RETURN: 'PR',
  ISSUE: 'MI',
  MATERIAL_RETURN: 'MR',
  SUBCONTRACT: 'SC',
  FINISH: 'FG',
  SHIPMENT: 'DN',
  CUSTOMER_RETURN: 'CR',
};
/** 待检和不合格的批次不能这样出去。退货、报废和自己仓库内移仓可以 */
const NEEDS_PASSED: StockKind[] = ['SHIPMENT', 'ISSUE', 'SUBCONTRACT'];

export interface NewStockDocument {
  id: string;
  kind: StockKind;
  date: string;
  partnerName?: string;
  sourceId?: string;
  sourceCode?: string;
  remark?: string;
  reversalOfId?: string;
}

export interface NewMove {
  /** 出错时标在表单的哪一行,例如 lines.0 */
  path: string;
  productId: string;
  /** 调整成本时为空 */
  locationId: string | null;
  batchNo?: string;
  serialNo?: string;
  /** 入库是正数,出库是负数 */
  quantity: D | string;
  /** 出库时填:货移到哪个仓位。金额不变 */
  transferTo?: string;
  /** 入库的每单位成本,本位币。不填就用现在的平均成本,再没有就用参考成本 */
  unitCost?: D | string | null;
  /** 直接指定总金额(正数),优先于 unitCost */
  amount?: D | string;
  refId?: string | null;
  remark?: string;
}

export interface PostOptions {
  /** 新批次的检验结果,默认合格 */
  batchStatus?: BatchStatus;
  /** 可以动外加工厂里的货:发料、收回、耗用和盘点 */
  outside?: boolean;
  /** 出货时用掉订单预留的数量 */
  consume?: Map<string, D>;
  /** 盘点是如实记录:预留不够也要记,没有差异也留一张单 */
  counting?: boolean;
}

/** 单据日期:不能是未来,也不能在已经锁账的月份 */
export async function checkOpenDate(tx: Tx, date: string, field = 'date') {
  // 服务器用 UTC,留一天余量给东边的时区
  if (date > new Date(Date.now() + 86_400_000).toISOString().slice(0, 10)) throw fieldError(field, 'futureDate');
  // 和锁账互斥:正在锁账时要等它完成,免得刚锁好又进来一张旧日期的单
  const [lock] = await tx.$queryRaw<{ lockedThrough: Date | null }[]>`SELECT "lockedThrough" FROM "PeriodLock" WHERE id = 1 FOR SHARE`;
  const locked = dayOf(lock?.lockedThrough ?? null);
  if (locked && date <= locked) throw fieldError(field, 'periodLocked');
}

/** 锁住产品的库存。同一产品的进出、预留都一笔一笔处理;按 id 排序,免得两张单互相等 */
export async function lockStock(tx: Tx, productIds: Iterable<string>) {
  const ids = [...new Set(productIds)].sort();
  // 先挡住改单位、改批次设置(registry.ts 用互斥的锁)
  await tx.$queryRaw`SELECT id FROM "Product" WHERE id = ANY(${ids}::uuid[]) ORDER BY id FOR SHARE`;
  await tx.$executeRaw`
    INSERT INTO "StockValue" ("productId") SELECT id FROM "Product" WHERE id = ANY(${ids}::uuid[]) ORDER BY id
    ON CONFLICT DO NOTHING`;
  await tx.$queryRaw`SELECT "productId" FROM "StockValue" WHERE "productId" = ANY(${ids}::uuid[]) ORDER BY "productId" FOR UPDATE`;
  return ids;
}

export interface StockTotals {
  productId: string;
  /** 自己仓库里、检验合格的 */
  usable: D;
  /** 自己仓库里、待检或不合格的 */
  hold: D;
  /** 在外加工厂的 */
  outside: D;
  /** 已留给订单的 */
  reserved: D;
}

/** 每个产品有多少、能用多少、留了多少。不传 ids 就查全部有库存或有预留的 */
export async function stockTotals(client: Db | Tx, ids?: string[]): Promise<Map<string, StockTotals>> {
  const only = (column: string) => (ids ? Prisma.sql`AND ${Prisma.raw(column)} = ANY(${ids}::uuid[])` : Prisma.empty);
  const rows = await client.$queryRaw<StockTotals[]>`
    SELECT COALESCE(s."productId", r."productId") AS "productId",
      COALESCE(s.usable, 0) AS usable, COALESCE(s.hold, 0) AS hold, COALESCE(s.outside, 0) AS outside,
      COALESCE(r.reserved, 0) AS reserved
    FROM (
      SELECT b."productId",
        sum(b.quantity) FILTER (WHERE w.type = 'OWN' AND COALESCE(t.status, 'PASSED') = 'PASSED') AS usable,
        sum(b.quantity) FILTER (WHERE w.type = 'OWN' AND t.status <> 'PASSED') AS hold,
        sum(b.quantity) FILTER (WHERE w.type <> 'OWN') AS outside
      FROM "StockBalance" b
      JOIN "Location" l ON l.id = b."locationId"
      JOIN "Warehouse" w ON w.id = l."warehouseId"
      LEFT JOIN "StockBatch" t ON t."productId" = b."productId" AND t."batchNo" = b."batchNo"
      WHERE b.quantity > 0 ${only('b."productId"')}
      GROUP BY 1
    ) s FULL JOIN (
      SELECT "productId", sum(quantity) AS reserved FROM "StockReservation" WHERE quantity > 0 ${only('"productId"')} GROUP BY 1
    ) r ON r."productId" = s."productId"`;
  return new Map(rows.map((r) => [r.productId, r]));
}

const zero = () => new D(0);
const shortfall = (t?: StockTotals) => (t ? D.max(new D(t.reserved).minus(t.usable), 0) : zero());

/**
 * 过账一张库存单据。检查全部通过才写入,写入后由数据库触发器更新现存量。
 * 调用前后的业务数据必须在同一个事务里。
 */
export async function postStock(
  tx: Tx,
  actor: Pick<Actor, 'id' | 'name'>,
  doc: NewStockDocument,
  moves: NewMove[],
  options: PostOptions = {},
) {
  await checkOpenDate(tx, doc.date);
  await lockBaseCurrency(tx);
  const ids = await lockStock(tx, moves.map((m) => m.productId));
  const serialNos = [...new Set(moves.map((m) => m.serialNo ?? ''))];
  const locationIds = [...new Set(moves.flatMap((m) => [m.locationId, m.transferTo]).filter((x) => x != null))];
  const products = await tx.product.findMany({
    where: { id: { in: ids } },
    include: { unit: { select: { decimals: true } }, cost: true },
  });
  const valueRows = await tx.stockValue.findMany({ where: { productId: { in: ids } } });
  const balanceRows = await tx.stockBalance.findMany({
    where: { productId: { in: ids }, quantity: { gt: 0 }, serialNo: { in: serialNos } },
  });
  const batchRows = await tx.stockBatch.findMany({ where: { productId: { in: ids } } });
  const locations = await tx.location.findMany({
    where: { id: { in: locationIds } },
    include: { warehouse: { select: { code: true, type: true } } },
  });
  const company = await tx.company.findUniqueOrThrow({ where: { id: 1 }, select: { baseCurrencyCode: true } });
  const before = await stockTotals(tx, ids);
  const product = new Map(products.map((p) => [p.id, p]));
  const value = new Map(valueRows.map((v) => [v.productId, { quantity: new D(v.quantity), amount: new D(v.amount) }]));
  const place = new Map(locations.map((l) => [l.id, l]));
  const batches = new Map(batchRows.map((b) => [`${b.productId}|${b.batchNo}`, b.status]));
  const key = (productId: string, locationId: string, batchNo: string, serialNo: string) =>
    [productId, locationId, batchNo, serialNo].join('|');
  const balance = new Map(balanceRows.map((b) => [key(b.productId, b.locationId, b.batchNo, b.serialNo), new D(b.quantity)]));
  const serialAt = new Set(balanceRows.filter((b) => b.serialNo).map((b) => `${b.productId}|${b.serialNo}`));

  const rows: Omit<Prisma.StockMoveCreateManyInput, 'documentId'>[] = [];
  const newBatches: { productId: string; batchNo: string }[] = [];
  const reduced = new Map<string, string>();
  const positions = [...new Set(moves.map((m) => m.path))];

  for (const m of moves) {
    const fail = (field: string, code: string) => fieldError(`${m.path}.${field}`, code);
    const p = product.get(m.productId);
    if (!p) throw fail('productId', 'reference');
    const v = value.get(p.id)!;
    const [batchNo, serialNo] = [m.batchNo ?? '', m.serialNo ?? ''];
    const quantity = new D(m.quantity);
    const row = (locationId: string | null, q: D, amount: D) => {
      const l = locationId ? place.get(locationId)! : null;
      rows.push({
        position: positions.indexOf(m.path) + 1,
        productId: p.id,
        productCode: p.code,
        nameZh: p.nameZh,
        nameEn: p.nameEn,
        spec: p.spec,
        unitCode: p.unitCode,
        locationId,
        warehouseCode: l?.warehouse.code ?? '',
        locationCode: l?.code ?? '',
        batchNo,
        serialNo,
        quantity: q.toFixed(),
        amount: amount.toFixed(),
        refId: m.refId ?? null,
        remark: m.remark ?? '',
      });
      v.quantity = v.quantity.plus(q);
      v.amount = v.amount.plus(amount);
    };

    if (m.locationId === null) {
      // 调整成本:只有金额
      const amount = new D(m.amount ?? 0);
      if (amount.isZero()) continue;
      if (v.quantity.isZero() || v.amount.plus(amount).isNegative()) throw fail('unitCost', 'stockChanged');
      row(null, zero(), amount);
      continue;
    }

    const checkPlace = (locationId: string, field: string, incoming: boolean) => {
      const l = place.get(locationId);
      if (!l) throw fail(field, 'reference');
      if (incoming && !l.active) throw fail(field, 'referenceInactive');
      if (l.warehouse.type !== 'OWN' && !options.outside) throw fail(field, 'locationOutside');
    };
    if (quantity.isZero()) throw fail('quantity', 'positive');
    if (quantity.decimalPlaces() > p.unit.decimals) throw fail('quantity', 'scale');
    if (p.trackBatch !== (batchNo !== '')) throw fail('batchNo', p.trackBatch ? 'batchRequired' : 'batchNotTracked');
    if (p.trackSerial !== (serialNo !== '')) throw fail('serials', p.trackSerial ? 'serialRequired' : 'serialNotTracked');
    if (serialNo && !quantity.abs().equals(1)) throw fail('serials', 'serialRequired');
    checkPlace(m.locationId, 'locationId', quantity.isPositive());

    const at = key(p.id, m.locationId, batchNo, serialNo);
    if (quantity.isNegative()) {
      const left = (balance.get(at) ?? zero()).plus(quantity);
      if (left.isNegative()) throw fail(serialNo ? 'serials' : 'quantity', serialNo ? 'serialNotHere' : 'stockShort');
      if (NEEDS_PASSED.includes(doc.kind) && !doc.reversalOfId && (batches.get(`${p.id}|${batchNo}`) ?? 'PASSED') !== 'PASSED') {
        throw fail('batchNo', 'batchOnHold');
      }
      balance.set(at, left);
      const out = quantity.abs();
      const all = out.equals(v.quantity);
      const average = all ? v.amount : money4(v.amount.times(out).div(v.quantity));
      // 冲回入库时按原来的金额扣,但不能把总金额扣成负数,也不能数量没了还留着金额
      const amount = m.amount !== undefined && !all ? D.min(new D(m.amount), v.amount) : average;
      row(m.locationId, quantity, amount.negated());
      serialAt.delete(`${p.id}|${serialNo}`);
      if (!m.transferTo) reduced.set(p.id, m.path);
      else {
        checkPlace(m.transferTo, 'toLocationId', true);
        const to = key(p.id, m.transferTo, batchNo, serialNo);
        balance.set(to, (balance.get(to) ?? zero()).plus(out));
        row(m.transferTo, out, amount);
        if (serialNo) serialAt.add(`${p.id}|${serialNo}`);
        if (place.get(m.transferTo)!.warehouse.type !== 'OWN') reduced.set(p.id, m.path);
      }
      continue;
    }

    if (serialNo) {
      if (serialAt.has(`${p.id}|${serialNo}`)) throw fail('serials', 'serialExists');
      serialAt.add(`${p.id}|${serialNo}`);
    }
    if (batchNo) {
      const status = batches.get(`${p.id}|${batchNo}`);
      const wanted = options.batchStatus ?? 'PASSED';
      if (status === undefined) {
        newBatches.push({ productId: p.id, batchNo });
        batches.set(`${p.id}|${batchNo}`, wanted);
      } else if (wanted === 'PENDING' && status !== 'PENDING') throw fail('batchNo', 'batchInspected');
    }
    balance.set(at, (balance.get(at) ?? zero()).plus(quantity));
    const reference = p.cost?.baseCurrencyCode === company.baseCurrencyCode ? p.cost.cost : null;
    const unitCost = m.unitCost ?? (v.quantity.greaterThan(0) ? v.amount.div(v.quantity) : (reference ?? 0));
    row(m.locationId, quantity, m.amount !== undefined ? new D(m.amount) : money4(new D(unitCost).times(quantity)));
  }
  if (rows.length === 0 && !options.counting) throw new AppError(422, 'stockNoChange');
  for (const [productId, v] of value) {
    if (v.amount.abs().greaterThanOrEqualTo('1e14') || v.quantity.greaterThanOrEqualTo('1e14')) {
      throw fieldError(moves.find((m) => m.productId === productId)!.path + '.quantity', 'range');
    }
  }

  for (const [salesLineId, used] of options.consume ?? []) {
    await tx.$executeRaw`
      UPDATE "StockReservation" SET quantity = GREATEST(quantity - ${used.toFixed()}::numeric, 0), "updatedAt" = now()
      WHERE "salesLineId" = ${salesLineId}::uuid`;
  }
  const code = await nextCode(tx, PREFIX[doc.kind], doc.date);
  await tx.stockDocument.create({
    data: { ...doc, date: toDate(doc.date), code, createdById: actor.id, createdByName: actor.name },
  });
  if (newBatches.length) {
    await tx.stockBatch.createMany({
      data: newBatches.map((b) => ({
        ...b,
        status: options.batchStatus ?? 'PASSED',
        date: toDate(doc.date),
        sourceCode: doc.sourceCode || code,
        partnerName: doc.partnerName ?? '',
      })),
    });
  }
  await tx.stockMove.createMany({ data: rows.map((r) => ({ ...r, documentId: doc.id })) });

  if (reduced.size && !options.counting) {
    // 已经留给别的订单的不能拿走。原来就不够的(例如盘亏之后)不能变得更不够
    const after = await stockTotals(tx, [...reduced.keys()]);
    for (const [productId, path] of reduced) {
      if (shortfall(after.get(productId)).greaterThan(shortfall(before.get(productId)))) {
        throw fieldError(`${path}.quantity`, 'stockReserved');
      }
    }
  }
  return { id: doc.id, code, moves: rows };
}

/** 执行一次过账。同一个 id 重复提交时什么都不做:已经过账的那一张就是结果 */
export async function postOnce(db: Db, actor: Pick<Actor, 'id'>, id: string, run: (tx: Tx) => Promise<void>) {
  const done = async () => {
    const row = await db.stockDocument.findUnique({ where: { id }, select: { createdById: true } });
    if (row && row.createdById !== actor.id) throw conflict();
    return row !== null;
  };
  if (await done()) return;
  try {
    await db.$transaction(run);
  } catch (e) {
    // 同时到达两次时,后到的会因为库存已变或编号重复而失败
    if (!(isUniqueViolation(e) || e instanceof AppError) || !(await done())) throw e;
  }
}

/** 移仓类单据:每一行是一出一进两笔,冲回时要成对处理 */
const isTransfer = (kind: string) => kind === 'TRANSFER' || kind === 'SUBCONTRACT';

/** 冲回:再过一张数量相反的单据。每张单据只能冲回一次 */
export async function reverseStock(
  tx: Tx,
  actor: Pick<Actor, 'id' | 'name'>,
  documentId: string,
  input: { id: string; date: string; reason: string },
) {
  const doc = await tx.stockDocument.findUnique({
    where: { id: documentId },
    include: { moves: { orderBy: { id: 'desc' } }, reversedBy: { select: { id: true } } },
  });
  if (!doc) throw notFound();
  if (doc.reversalOfId || doc.reversedBy) throw new AppError(422, 'stockReversed');
  if (input.date < dayOf(doc.date)!) throw fieldError('date', 'beforeDate');
  const base = (m: (typeof doc.moves)[number]) => ({
    path: `lines.${m.position - 1}`,
    productId: m.productId,
    batchNo: m.batchNo,
    serialNo: m.serialNo,
    refId: m.refId,
  });
  const moves: NewMove[] = isTransfer(doc.kind)
    ? doc.moves
        .filter((m) => m.quantity.isNegative())
        .map((out) => {
          const into = doc.moves.find(
            (m) =>
              m.position === out.position && m.serialNo === out.serialNo && m.batchNo === out.batchNo && m.quantity.isPositive() && m.id > out.id,
          )!;
          return { ...base(out), locationId: into.locationId, quantity: out.quantity, transferTo: out.locationId! };
        })
    : doc.moves.map((m) => ({
        ...base(m),
        locationId: m.locationId,
        quantity: m.quantity.negated(),
        amount: m.locationId === null ? m.amount.negated() : m.amount.abs(),
      }));
  return postStock(
    tx,
    actor,
    {
      id: input.id,
      kind: doc.kind as StockKind,
      date: input.date,
      partnerName: doc.partnerName,
      sourceId: doc.sourceId ?? undefined,
      sourceCode: doc.sourceCode,
      remark: input.reason,
      reversalOfId: doc.id,
    },
    moves,
    { outside: true },
  );
}

/** 每个来源明细已经收、发了多少(冲回的已经抵消) */
export async function movedByRef(client: Db | Tx, refIds: string[], kinds: StockKind[]) {
  if (refIds.length === 0) return new Map<string, { quantity: D; amount: D }>();
  const rows = await client.$queryRaw<{ refId: string; quantity: D; amount: D }[]>`
    SELECT m."refId", sum(m.quantity) AS quantity, sum(m.amount) AS amount
    FROM "StockMove" m JOIN "StockDocument" d ON d.id = m."documentId"
    WHERE m."refId" = ANY(${refIds}::uuid[]) AND d.kind = ANY(${kinds})
    GROUP BY 1`;
  return new Map(rows.map((r) => [r.refId, { quantity: new D(r.quantity), amount: new D(r.amount) }]));
}
