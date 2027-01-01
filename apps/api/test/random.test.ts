import { randomUUID } from 'node:crypto';
import { expect, it } from 'vitest';
import { customer, product, supplier, useApp, type Client, type Json } from './helpers.js';

// 很多人同时乱点:收货、退货、移仓、出货、冲回、客户退货、收款、退款、付款。
// 单个操作可以因为数量不够等原因被拒绝,但不能出现系统错误,最后所有账都要对得上。
// 失败时用输出的种子重跑:SEED=数字 npx vitest run apps/api/test/random.test.ts

const ctx = useApp();
const today = new Date().toISOString().slice(0, 10);
const SEED = Number(process.env.SEED ?? 20261231);
const [WORKERS, STEPS] = [8, Number(process.env.STEPS ?? 60)];

const randomOf = (seed: number) => () => {
  seed = (seed + 0x6d2b79f5) | 0;
  let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
  t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
};

it(`随机操作以后,库存、成本、发货、收付款和利润都对得上(种子 ${SEED})`, async () => {
  const ok = async (sent: Promise<{ status: number; body: Json }>) => {
    const res = await sent;
    if (res.status >= 300) throw new Error(`${res.status} ${JSON.stringify(res.body)}`);
    return res.body;
  };
  const boss = ctx.boss;
  const meId = (await boss.get('/auth/me')).body.id;
  const term = (await boss.get('/lookups')).body.paymentTerms[0].id;
  await boss.make('exchange-rates', { currencyCode: 'USD', date: today, rate: '7.0913' });
  const own = await boss.make('warehouses', { code: 'W1', nameZh: '主仓' });
  const shelves: string[] = [];
  for (const code of ['A', 'B', 'C']) shelves.push((await boss.make('locations', { warehouseId: own.id, code })).id as string);
  const goods: Json[] = [await boss.make('products', product()), await boss.make('products', product({ trackBatch: true })), await boss.make('products', product({ unitCode: 'KG' }))];
  const vendor = await boss.make('suppliers', supplier());
  // 礼盒:每个用 2 个杯子和 0.5 公斤辅料,自己装配
  const kit = await boss.make('products', product({ nameZh: '礼盒' }));
  const bomId = randomUUID();
  await ok(
    boss.post('/boms', {
      id: bomId, productId: kit.id, outputQty: '1', operations: [{ id: randomUUID(), name: '装配', type: 'INHOUSE' }],
      lines: [{ id: randomUUID(), productId: goods[0]!.id, quantity: '2', scrapPercent: '0' }, { id: randomUUID(), productId: goods[2]!.id, quantity: '0.5', scrapPercent: '0' }],
    }),
  );
  await ok(boss.post(`/boms/${bomId}/status`, { version: (await ok(boss.get(`/boms/${bomId}`))).version, action: 'ACTIVATE' }));
  const jobs: Json[] = [];
  for (let i = 0; i < 3; i++) {
    const plan = await ok(boss.get(`/production/orders/options/plan/${kit.id}?quantity=30`));
    const id = randomUUID();
    await ok(boss.post('/production/orders', { id, date: today, dueDate: today, productId: kit.id, quantity: '30', bomId: plan.bomId, materials: plan.materials, operations: plan.operations }));
    jobs.push(await ok(boss.post(`/production/orders/${id}/status`, { version: 1, action: 'RELEASE' })));
  }
  const orders: Json[] = [];
  const purchases: Json[] = [];
  for (let i = 0; i < 4; i++) {
    // 最后两张是同一个客户的,可以一笔钱一起付
    const c = i === 3 ? { id: orders[2]!.customerId } : await boss.make('customers', customer(meId, { tradeTerm: 'FOB', paymentTermId: term }));
    const id = randomUUID();
    await ok(
      boss.post('/sales/orders', {
        id, customerId: c.id, date: today, currencyCode: 'USD', tradeTerm: 'FOB', paymentTermId: term, deliveryDate: today, charges: [{ id: randomUUID(), name: 'Mould', amount: '33.33' }],
        lines: goods.map((p, n) => ({ id: randomUUID(), productId: p.id, quantity: '90', unitPrice: ['3.17', '5.49', '1.03'][n] })),
      }),
    );
    orders.push(await ok(boss.post(`/sales/orders/${id}/status`, { version: 1, action: 'SUBMIT' })));
    const po = randomUUID();
    await ok(
      boss.post('/purchase/orders', {
        id: po, date: today, supplierId: vendor.id, currencyCode: 'CNY', paymentTermId: term, deliveryDate: today,
        lines: goods.map((p, n) => ({ id: randomUUID(), productId: p.id, quantity: '120', unitPrice: ['7.77', '13.3333', '2.01'][n] })),
      }),
    );
    purchases.push(await ok(boss.post(`/purchase/orders/${po}/status`, { version: 1, action: 'SUBMIT' })));
  }

  const sample: Json = { id: randomUUID(), date: today, customerId: orders[0]!.customerId, samplePayer: 'SELLER', freightPayer: 'SELLER' };
  sample.items = goods.map((p) => ({ id: randomUUID(), productId: p.id, name: '', quantity: '15', unitCode: p.unitCode }));
  await ok(boss.post('/samples', sample));

  const counts: Record<string, [done: number, refused: number]> = {};
  const crashes: string[] = [];
  const documents: string[] = [];
  const floor: [job: string, document: string][] = [];
  const [shipments, returns, receipts, refunds, payments]: [string[], string[], string[], string[], string[]] = [[], [], [], [], []];

  const worker = async (random: () => number, client: Client) => {
    const pick = <T>(list: readonly T[]) => list[Math.floor(random() * list.length)]!;
    const upTo = (max: number) => String(1 + Math.floor(random() * max));
    const batch = (p: Json) => (p.trackBatch ? pick(['L1', 'L2']) : '');
    const send = async (name: string, path: string, body: Json, method: 'post' | 'patch' = 'post') => {
      const res = await client[method](path, body);
      const entry = (counts[name] ??= [0, 0]);
      entry[res.status < 300 ? 0 : 1]++;
      if (res.status >= 500 || (res.status >= 300 && !res.body?.code)) crashes.push(`${name} ${res.status} ${JSON.stringify(res.body)}`);
      return res.status < 300 ? (res.body ?? {}) : null;
    };
    const manual = async (kind: string, line: Json) => {
      const made = await send(kind, '/stock/documents', { id: randomUUID(), kind, date: today, remark: '随机', lines: [line] });
      if (made) documents.push(made.id);
    };
    const place = () => {
      const p = pick(goods);
      return { productId: p.id, locationId: pick(shelves), batchNo: batch(p), quantity: upTo(25) };
    };
    const steps: Record<string, () => Promise<unknown>> = {
      in: () => manual('IN', { ...place(), unitCost: (random() * 20).toFixed(3) }),
      out: () => manual('OUT', place()),
      move: () => manual('TRANSFER', { ...place(), toLocationId: pick(shelves) }),
      revalue: () => manual('REVALUE', { productId: pick(goods).id, unitCost: (random() * 20).toFixed(3) }),
      reverse: async () => {
        if (documents.length) await send('冲回', `/stock/documents/${pick(documents)}/reverse`, { id: randomUUID(), date: today, reason: '随机' });
      },
      receive: async () => {
        const po = pick(purchases);
        const line = pick(po.lines as Json[]);
        const p = goods.find((g) => g.id === line.productId)!;
        await send('收货', `/purchase/receiving/${po.id}/receive`, { id: randomUUID(), date: today, lines: [{ lineId: line.id, locationId: pick(shelves), batchNo: batch(p), quantity: upTo(40) }] });
      },
      giveBack: async () => {
        const po = pick(purchases);
        const line = pick(po.lines as Json[]);
        const p = goods.find((g) => g.id === line.productId)!;
        await send('退供应商', `/purchase/receiving/${po.id}/return`, { id: randomUUID(), date: today, remark: '随机', lines: [{ lineId: line.id, locationId: pick(shelves), batchNo: batch(p), quantity: upTo(10) }] });
      },
      reserve: () => send('留货', '/stock/reservations', { salesLineId: pick(pick(orders).lines as Json[]).id, quantity: String(Math.floor(random() * 40)) }),
      ship: async () => {
        const order = pick(orders);
        const line = pick(order.lines as Json[]);
        const p = goods.find((g) => g.id === line.productId)!;
        const id = randomUUID();
        const s = await send('发货单', '/shipments', { id, date: today, customerId: order.customerId, currencyCode: 'USD', tradeTerm: 'FOB', lines: [{ id: randomUUID(), salesLineId: line.id, quantity: upTo(20) }] });
        if (!s || !(await send('可以出货', `/shipments/${id}/status`, { version: s.version, action: 'READY' }))) return;
        // 分两个仓位拿
        const total = Number(s.lines[0].quantity);
        const first = Math.ceil(total / 2);
        const lines = [first, total - first].filter(Boolean).map((quantity) => ({ lineId: s.lines[0].id, locationId: pick(shelves), batchNo: batch(p), quantity: String(quantity) }));
        if (await send('出货', `/deliveries/${id}/ship`, { id: randomUUID(), date: today, lines })) shipments.push(id);
      },
      unship: async () => {
        if (shipments.length) await send('冲回出货', `/deliveries/${pick(shipments)}/reverse`, { id: randomUUID(), date: today, reason: '随机' });
      },
      customerReturn: async () => {
        if (!shipments.length) return;
        const s = (await client.get(`/shipments/${pick(shipments)}`)).body;
        const id = randomUUID();
        const quantity = upTo(6);
        const r = await send('客户退货', '/customer-returns', {
          id, date: today, shipmentId: s.id, goodsBack: random() < 0.7, replace: random() < 0.3, reason: '随机',
          lines: [{ id: randomUUID(), shipmentLineId: s.lines[0].id, quantity, credit: (random() * 5).toFixed(2) }],
        });
        if (!r || !(await send('同意退货', `/customer-returns/${id}/status`, { version: r.version, action: 'APPROVE' }))) return;
        returns.push(id);
        const p = goods.find((g) => g.id === s.lines[0].productId)!;
        if (r.goodsBack && random() < 0.8) {
          await send('收退货', `/return-receiving/${id}/receive`, { id: randomUUID(), date: today, lines: [{ lineId: r.lines[0].id, locationId: pick(shelves), quantity, batchNo: p.trackBatch ? `RT-${id.slice(0, 6)}` : '' }] });
        }
      },
      unreturn: async () => {
        if (!returns.length) return;
        const id = pick(returns);
        await send('冲回收退货', `/return-receiving/${id}/reverse`, { id: randomUUID(), date: today, reason: '随机' });
        const { version } = (await client.get(`/customer-returns/${id}`)).body;
        if (random() < 0.5) await send('撤回退货', `/customer-returns/${id}/status`, { version, action: 'WITHDRAW', note: '随机' });
      },
      collect: async () => {
        const made = await send('收款', '/sales-receipts', { id: randomUUID(), documentId: pick(orders).id, date: today, amount: (random() * 200).toFixed(2), bankFee: '1.1' });
        if (made) receipts.push(made.id);
      },
      collectSplit: async () => {
        const amounts = [Number(upTo(60)), Number(upTo(60))];
        const lines = amounts.map((amount, i) => ({ id: randomUUID(), documentId: orders[2 + i]!.id, amount: String(amount) }));
        const body = { customerId: orders[2]!.customerId, date: today, amount: String(amounts[0]! + amounts[1]!), bankFee: '0.07', lines: random() < 0.5 ? lines : lines.reverse() };
        if (await send('一笔付两张', '/sales-receipts/split', body)) receipts.push(...lines.map((l) => l.id));
      },
      takeSample: async () => {
        const item = pick(sample.items as Json[]);
        const p = goods.find((g) => g.id === item.productId)!;
        const id = randomUUID();
        if (await send('领样品', `/sample-stock/${sample.id}/take`, { id, date: today, lines: [{ lineId: item.id, locationId: pick(shelves), batchNo: batch(p), quantity: upTo(8) }] })) documents.push(id);
      },
      refund: async () => {
        const made = await send('退款', '/sales-receipts/refunds', { id: randomUUID(), documentId: pick(orders).id, date: today, amount: (random() * 60).toFixed(2), reason: '随机' });
        if (made) refunds.push(made.id);
      },
      unpay: async () => {
        if (receipts.length) await send('作废收款', `/sales-receipts/${pick(receipts)}/void`, { version: 1, reason: '随机' });
        if (refunds.length) await send('作废退款', `/sales-receipts/refunds/${pick(refunds)}/void`, { version: 1, reason: '随机' });
        if (payments.length && random() < 0.4) await send('作废付款', `/finance/payments/${pick(payments)}/void`, { version: 1, reason: '随机' });
      },
      pay: async () => {
        const made = await send('付款', '/finance/payments', { id: randomUUID(), date: today, supplierId: vendor.id, currencyCode: 'CNY', lines: [{ purchaseOrderId: pick(purchases).id, amount: (random() * 900).toFixed(2) }] });
        if (made) payments.push(made.id);
      },
      issue: async () => {
        const job = pick(jobs);
        const m = pick(job.materials as Json[]);
        const id = randomUUID();
        if (await send('领料', `/production/orders/${job.id}/issue`, { id, date: today, reason: '随机', lines: [{ materialId: m.id, locationId: pick(shelves), quantity: upTo(20) }] })) floor.push([job.id, id]);
      },
      putBack: async () => {
        const job = pick(jobs);
        const m = pick(job.materials as Json[]);
        const id = randomUUID();
        if (await send('退料', `/production/orders/${job.id}/return`, { id, date: today, lines: [{ materialId: m.id, locationId: pick(shelves), quantity: upTo(5) }] })) floor.push([job.id, id]);
      },
      report: async () => {
        const job = pick(jobs);
        await send('报工', `/production/orders/${job.id}/reports`, { id: randomUUID(), operationId: job.operations[0].id, kind: 'REPORT', date: today, quantity: upTo(8), scrap: '0' });
      },
      finish: async () => {
        const job = pick(jobs);
        const id = randomUUID();
        if (await send('完工入库', `/production/orders/${job.id}/finish`, { id, date: today, lines: [{ locationId: pick(shelves), quantity: upTo(8) }] })) floor.push([job.id, id]);
      },
      undoFloor: async () => {
        if (!floor.length) return;
        const [job, document] = pick(floor);
        await send('冲回生产', `/production/orders/${job}/reverse/${document}`, { id: randomUUID(), date: today, reason: '随机' });
      },
      freight: async () => {
        const target = shipments.length && random() < 0.7 ? { shipmentId: pick(shipments) } : { orderId: pick(orders).id };
        await send('费用', '/finance/expenses', { id: randomUUID(), date: today, type: 'FREIGHT', payeeName: '货代', currencyCode: 'CNY', amount: (random() * 90).toFixed(2), ...target });
      },
    };
    const names = Object.keys(steps);
    for (let i = 0; i < STEPS; i++) await steps[random() < 0.25 ? pick(['receive', 'ship', 'in', 'issue', 'report', 'finish']) : pick(names)]!();
  };
  await Promise.all(Array.from({ length: WORKERS }, (_, n) => worker(randomOf(SEED + n * 7919), boss)));
  if (process.env.VERBOSE) console.log(counts);
  expect(crashes).toEqual([]);
  // 大部分操作都真的成功过,不然这个测试什么都没测到。先后顺序每次不同,所以不逐个要求
  expect(Object.values(counts).filter(([done]) => done > 0).length, JSON.stringify(counts)).toBeGreaterThan(18);

  const none = async (label: string, sql: string) => expect(await ctx.db.$queryRawUnsafe(sql), label).toEqual([]);
  await none(
    '每个仓位的数量等于流水加起来,而且不是负数',
    `SELECT * FROM (SELECT "productId", "locationId", "batchNo", sum(quantity) q FROM "StockBalance" GROUP BY 1, 2, 3) b
     FULL JOIN (SELECT "productId", "locationId", "batchNo", sum(quantity) q FROM "StockMove" WHERE "locationId" IS NOT NULL GROUP BY 1, 2, 3) m USING ("productId", "locationId", "batchNo")
     WHERE COALESCE(b.q, 0) <> COALESCE(m.q, 0) OR b.q < 0`,
  );
  await none(
    '总数量和总金额等于流水加起来;没有货就没有金额',
    `SELECT v.*, m.q, m.a FROM "StockValue" v LEFT JOIN (SELECT "productId", sum(quantity) q, sum(amount) a FROM "StockMove" GROUP BY 1) m USING ("productId")
     WHERE v.quantity <> COALESCE(m.q, 0) OR v.amount <> COALESCE(m.a, 0) OR v.amount < 0 OR (v.quantity = 0 AND v.amount <> 0)`,
  );
  await none(
    '移仓不改变金额',
    `SELECT d.code, sum(m.amount) FROM "StockMove" m JOIN "StockDocument" d ON d.id = m."documentId" WHERE d.kind = 'TRANSFER' GROUP BY 1 HAVING sum(m.amount) <> 0 OR sum(m.quantity) <> 0`,
  );
  await none(
    '留的货不超过订单还没出的,也不超过能用的',
    `SELECT r.* FROM "StockReservation" r JOIN "SalesLine" l ON l.id = r."salesLineId"
     LEFT JOIN (SELECT m."productId", sum(m.quantity) q FROM "StockBalance" m LEFT JOIN "StockBatch" t ON t."productId" = m."productId" AND t."batchNo" = m."batchNo" WHERE COALESCE(t.status, 'PASSED') = 'PASSED' GROUP BY 1) b ON b."productId" = r."productId"
     WHERE r.quantity < 0 OR r.quantity > l.quantity OR (SELECT sum(x.quantity) FROM "StockReservation" x WHERE x."productId" = r."productId") > COALESCE(b.q, 0)`,
  );
  await none(
    '已出货的发货单,流水数量和单上一样;冲回的加起来是 0',
    `SELECT s.code, s.status, l.quantity, COALESCE(sum(m.quantity), 0) FROM "Shipment" s JOIN "ShipmentLine" l ON l."shipmentId" = s.id
     LEFT JOIN "StockMove" m ON m."refId" = l.id AND m."documentId" IN (SELECT id FROM "StockDocument" WHERE kind = 'SHIPMENT')
     GROUP BY s.code, s.status, l.id, l.quantity HAVING COALESCE(sum(m.quantity), 0) <> CASE WHEN s.status = 'SHIPPED' THEN -l.quantity ELSE 0 END`,
  );
  await none(
    '生产单:每种料领的减退的不是负数,入库不超过做好的',
    `SELECT o.code FROM "ProductionOrder" o JOIN "ProductionMaterial" p ON p."orderId" = o.id
     WHERE COALESCE((SELECT sum(m.quantity) FROM "StockMove" m WHERE m."refId" = p.id), 0) > 0
     UNION ALL SELECT o.code FROM "ProductionOrder" o
     WHERE COALESCE((SELECT sum(m.quantity) FROM "StockMove" m JOIN "StockDocument" d ON d.id = m."documentId" WHERE d."sourceId" = o.id AND d.kind = 'FINISH'), 0)
       > COALESCE((SELECT sum(r.quantity) FROM "ProductionReport" r WHERE r."orderId" = o.id AND r."voidedAt" IS NULL), 0)`,
  );
  await none(
    '每行出的货(减去补发的)不超过订单数量',
    `SELECT l.id FROM "SalesLine" l JOIN "ShipmentLine" x ON x."salesLineId" = l.id JOIN "Shipment" s ON s.id = x."shipmentId" AND s.status = 'SHIPPED'
     GROUP BY l.id, l.quantity HAVING sum(x.quantity) > l.quantity + COALESCE((SELECT sum(r.quantity) FROM "CustomerReturnLine" r JOIN "CustomerReturn" c ON c.id = r."returnId" JOIN "ShipmentLine" y ON y.id = r."shipmentLineId" WHERE y."salesLineId" = l.id AND c.replace AND c.status IN ('APPROVED', 'DONE')), 0)`,
  );
  await none(
    '退回来的、补发的都不超过出的,扣的钱不超过货款', // 只扣钱的不算退货数量:同一批货可以先打折,后来再退
    `SELECT r."shipmentLineId" FROM "CustomerReturnLine" r JOIN "CustomerReturn" c ON c.id = r."returnId" AND c.status <> 'VOID' JOIN "ShipmentLine" l ON l.id = r."shipmentLineId" GROUP BY 1, l.quantity, l.amount
     HAVING sum(r.quantity) FILTER (WHERE c."goodsBack") > l.quantity OR sum(r.quantity) FILTER (WHERE c.replace) > l.quantity OR sum(r.credit) > l.amount`,
  );
  await none(
    '领的样品不超过样品单上的,冲回以后不是负数',
    `SELECT * FROM (SELECT (i->>'quantity')::numeric AS asked, COALESCE((SELECT -sum(m.quantity) FROM "StockMove" m WHERE m."refId" = (i->>'id')::uuid), 0) AS taken FROM "Sample" s, jsonb_array_elements(s.items) i) x WHERE taken > asked OR taken < 0`,
  );
  await none(
    '退给客户的钱不超过收到的',
    `SELECT d.code FROM "SalesDocument" d WHERE COALESCE((SELECT sum(amount) FROM "SalesRefund" r WHERE r."documentId" = d.id AND r.status = 'VALID'), 0) > COALESCE((SELECT sum(amount) FROM "SalesReceipt" r WHERE r."documentId" = d.id AND r.status = 'VALID'), 0)`,
  );

  // 三个地方各自算的利润要一样
  const overview = await ok(boss.get('/finance/overview'));
  const profit = await ok(boss.get('/finance/order-profit?pageSize=100'));
  const cents = (v: string) => Math.round(Number(v) * 100);
  const months = (field: string) => (overview.months as Json[]).reduce((s, m) => s + cents(m[field]), 0);
  if (process.env.VERBOSE) console.log(profit.totals, overview.months.at(-1));
  expect(Math.abs(months('revenue') - cents(profit.totals.revenue))).toBeLessThanOrEqual(orders.length);
  expect(Math.abs(months('cost') - cents(profit.totals.cost))).toBeLessThanOrEqual(orders.length);
  // 发货单还没出货时,它的费用先算在经营概况里,出货以后才算进订单
  const [early] = await ctx.db.$queryRaw<{ amount: string }[]>`SELECT COALESCE(sum(e."baseAmount"), 0)::text AS amount FROM "Expense" e JOIN "Shipment" s ON s.id = e."shipmentId" WHERE e.status = 'VALID' AND s.status <> 'SHIPPED'`;
  expect(Math.abs(months('profit') + cents(early!.amount) - cents(profit.totals.profit))).toBeLessThanOrEqual(orders.length * 2);
  const payables = (await ok(boss.get('/finance/payables?status=ALL&pageSize=100'))).items as Json[];
  for (const p of payables) expect(cents(p.paid), p.code).toBeLessThanOrEqual(Math.max(cents(p.total), cents(p.received)));
}, 120_000);
