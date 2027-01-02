import { randomUUID } from 'node:crypto';
import { beforeAll, describe, expect, it } from 'vitest';
import { customer, product, supplier, useApp, type Client, type Json } from './helpers.js';

// 销售单据和采购、生产、发货、收款之间的衔接。规则见 docs/sales.md

const ctx = useApp();
const dayFrom = (n: number) => new Date(Date.now() + n * 86_400_000).toISOString().slice(0, 10);
const today = dayFrom(0);
let sales: Client & { userId: string };
let finance: Client;
let shelf: string;
let net30: string;
let vendor: Json;

const ok = async (sent: Promise<{ status: number; body: Json }>) => {
  const res = await sent;
  if (res.status >= 300) throw new Error(`${res.status} ${JSON.stringify(res.body)}`);
  return res.body;
};
const failed = async (sent: Promise<{ status: number; body: Json }>) => {
  const res = await sent;
  return res.body?.fields?.[0] ?? res.body?.code ?? res.status;
};
const buyer = (extra: Json = {}) => ctx.boss.make('customers', customer(sales.userId, { currencyCode: 'USD', tradeTerm: 'FOB', paymentTermId: net30, ...extra }));
const draft = async (customerId: string, lines: Json[], client: Client = sales) => {
  const id = randomUUID();
  return ok(client.post('/sales/orders', {
    id, customerId, date: dayFrom(-60), currencyCode: 'USD', tradeTerm: 'FOB', paymentTermId: net30, deliveryDate: today,
    lines: lines.map((l) => ({ id: randomUUID(), unitPrice: '10', ...l })),
  }));
};
const act = async (id: string, action: string, client: Client = ctx.boss, note = '') => {
  const { version } = (await ctx.boss.get(`/sales/orders/${id}`)).body;
  return client.post(`/sales/orders/${id}/status`, { version, action, note });
};
const order = async (customerId: string, lines: Json[]) => ok(act((await draft(customerId, lines)).id, 'SUBMIT'));
const change = async (o: Json, extra: Json) => {
  const { version } = (await ctx.boss.get(`/sales/orders/${o.id}`)).body;
  return ctx.boss.post(`/sales/orders/${o.id}/change`, { id: randomUUID(), version, reason: '客户要求', ...extra });
};
const stockIn = (productId: string, quantity: string, unitCost = '30') =>
  ok(ctx.boss.post('/stock/documents', { id: randomUUID(), kind: 'IN', date: dayFrom(-60), remark: '期初', lines: [{ productId, locationId: shelf, quantity, unitCost }] }));
const shipmentDraft = (o: Json, quantity: string, at = 0): Json => ({
  id: randomUUID(), date: today, customerId: o.customerId, currencyCode: 'USD', tradeTerm: 'FOB', lines: [{ id: randomUUID(), salesLineId: o.lines[at].id, quantity }],
});
const ship = async (o: Json, quantity: string, date: string) => {
  const input: Json = { ...shipmentDraft(o, quantity), date };
  const made = await ok(ctx.boss.post('/shipments', input));
  await ok(ctx.boss.post(`/shipments/${input.id}/status`, { version: made.version, action: 'READY' }));
  await ok(ctx.boss.post(`/deliveries/${input.id}/ship`, { id: randomUUID(), date, lines: [{ lineId: made.lines[0].id, locationId: shelf, quantity }] }));
};
const production = (productId: string, salesLineId: string, quantity: string) => ({
  id: randomUUID(), date: today, dueDate: dayFrom(10), productId, quantity, salesLineId, materials: [], operations: [{ id: randomUUID(), name: '组装', type: 'INHOUSE' }],
});

beforeAll(async () => {
  [sales, finance] = [await ctx.as('SALES'), await ctx.as('FINANCE')];
  const w = await ctx.boss.make('warehouses', { code: 'WH1', nameZh: '主仓' });
  shelf = (await ctx.boss.make('locations', { warehouseId: w.id, code: 'A-01' })).id;
  net30 = (await ctx.boss.make('payment-terms', { code: 'BL30X', nameZh: '出货后 30 天', nameEn: 'Net 30', depositPercent: '0', balanceTrigger: 'BL_DATE', balanceDays: 30 })).id;
  vendor = await ctx.boss.make('suppliers', supplier());
  await ctx.boss.make('exchange-rates', { currencyCode: 'USD', date: dayFrom(-90), rate: '7' });
});

describe('订单变更碰到已经开出的单据', () => {
  it('有发货草稿或生产单的行不能去掉;有没做完的单时不能换产品,作废以后可以', async () => {
    const [p, q] = [await ctx.boss.make('products', product()), await ctx.boss.make('products', product())];
    const o = await order((await buyer()).id, [{ productId: p.id, quantity: '10' }, { productId: p.id, quantity: '5' }, { productId: p.id, quantity: '1' }]);
    const s = await ok(ctx.boss.post('/shipments', shipmentDraft(o, '4', 1)));
    expect(await failed(change(o, { lines: [o.lines[0], o.lines[2]] }))).toEqual({ path: 'lines', code: 'lineInUse' });
    expect(await failed(change(o, { lines: [o.lines[0], { ...o.lines[1], productId: q.id }, o.lines[2]] }))).toEqual({ path: 'lines.1.productId', code: 'lineInUse' });
    expect((await ctx.boss.get(`/sales/orders/${o.id}`)).body.openWork).toEqual({ purchases: [], production: [], shipments: [s.code] });
    await ok(ctx.boss.post(`/shipments/${s.id}/status`, { version: s.version, action: 'VOID', note: '取消' }));
    expect(await failed(change(o, { lines: [o.lines[0], o.lines[2]] }))).toEqual({ path: 'lines', code: 'lineInUse' });
    await ok(change(o, { lines: [o.lines[0], { ...o.lines[1], productId: q.id }, o.lines[2]] }));
    // 没开过单的行可以去掉
    const next = (await ctx.boss.get(`/sales/orders/${o.id}`)).body;
    expect((await ok(change(o, { lines: next.lines.slice(0, 2) }))).lines).toHaveLength(2);
  });

  it('执行进度列出为它采购的在途和到货日期,业务员看不到供应商和价格', async () => {
    const p = await ctx.boss.make('products', product());
    const o = await order((await buyer()).id, [{ productId: p.id, quantity: '10' }]);
    const id = randomUUID();
    await ok(ctx.boss.post('/purchase/orders', {
      id, date: today, supplierId: vendor.id, currencyCode: 'CNY', paymentTermId: net30, deliveryDate: dayFrom(12),
      lines: [{ id: randomUUID(), productId: p.id, quantity: '8', unitPrice: '3.21', salesLineId: o.lines[0].id }],
    }));
    expect((await ok(sales.get(`/stock/orders/${o.id}`))).lines[0]).toMatchObject({ incoming: '0', incomingDate: null });
    const po = await ok(ctx.boss.post(`/purchase/orders/${id}/status`, { version: 1, action: 'SUBMIT' }));
    const seen = await ok(sales.get(`/stock/orders/${o.id}`));
    expect(seen.lines[0]).toMatchObject({ incoming: '8', incomingDate: dayFrom(12) });
    expect(JSON.stringify(seen)).not.toContain('3.21');
    expect(JSON.stringify(seen)).not.toContain(vendor.name);
    expect((await sales.get(`/sales/orders/${o.id}`)).body.openWork.purchases).toEqual([po.code]);
    await ok(ctx.boss.post(`/purchase/receiving/${id}/receive`, { id: randomUUID(), date: today, lines: [{ lineId: po.lines[0].id, locationId: shelf, quantity: '3' }] }));
    expect((await ok(sales.get(`/stock/orders/${o.id}`))).lines[0]).toMatchObject({ incoming: '5', reserved: '3' });
  });
});

describe('为订单开的生产单', () => {
  it('生产单也算;作废或完成订单前列得出来', async () => {
    const p = await ctx.boss.make('products', product());
    const o = await order((await buyer()).id, [{ productId: p.id, quantity: '10' }, { productId: p.id, quantity: '1' }]);
    const made = await ok(ctx.boss.post('/production/orders', production(p.id, o.lines[0].id, '10')));
    expect(await failed(change(o, { lines: [o.lines[1]] }))).toEqual({ path: 'lines', code: 'lineInUse' });
    expect((await sales.get(`/sales/orders/${o.id}`)).body.openWork.production).toEqual([made.code]);
  });
});

describe('从仓库领样品', () => {
  it('按样品单领,不能多领;同时领只成功一次;领过的不能作废,冲回以后可以', async () => {
    const [p, c, keeper] = [await ctx.boss.make('products', product()), await buyer(), await ctx.as('WAREHOUSE')];
    await stockIn(p.id, '10');
    const [item, loose] = [randomUUID(), randomUUID()];
    const id = randomUUID();
    const input = {
      id, date: today, customerId: c.id, contactName: 'Secret Person', address: 'Secret Street 1', samplePayer: 'SELLER', freightPayer: 'BUYER',
      items: [{ id: item, productId: p.id, name: '', quantity: '3', unitCode: 'PCS' }, { id: loose, productId: null, name: '新打样', quantity: '1', unitCode: 'PCS' }],
    };
    await ok(sales.post('/samples', input));
    const waiting = async () => (await ok(keeper.get('/sample-stock'))).items.find((x: Json) => x.id === id);
    expect(await waiting()).toMatchObject({ lineCount: 1, doneLines: 0 });
    const seen = await ok(keeper.get(`/sample-stock/${id}`));
    expect(seen.lines).toHaveLength(1);
    expect(JSON.stringify(seen)).not.toContain('Secret');
    expect((await sales.get('/sample-stock')).status).toBe(403);

    const take = (quantity: string, extra: Json = {}) => keeper.post(`/sample-stock/${id}/take`, { id: randomUUID(), date: today, lines: [{ lineId: item, locationId: shelf, quantity }], ...extra });
    expect(await failed(take('4'))).toEqual({ path: 'lines.0.quantity', code: 'sampleTooMany' });
    const two = await Promise.all([take('2'), take('2')]);
    expect(two.map((r) => r.status).sort()).toEqual([201, 422]);
    const same = randomUUID();
    await Promise.all([1, 2].map(() => take('1', { id: same })));
    expect((await ok(keeper.get(`/sample-stock/${id}`))).lines[0]).toMatchObject({ taken: '3', remaining: '0' });
    expect(await waiting()).toBeUndefined();
    expect((await ctx.boss.get(`/stock/products/${p.id}`)).body).toMatchObject({ usable: '7' });

    const sample = await ok(sales.get(`/samples/${id}`));
    expect(sample.taken).toEqual({ [item]: '3' });
    expect(await failed(sales.patch(`/samples/${id}`, { ...input, version: sample.version, items: [{ ...input.items[0], quantity: '2' }, input.items[1]] }))).toEqual({ path: 'items.0.quantity', code: 'sampleTaken' });
    expect(await failed(sales.patch(`/samples/${id}`, { ...input, version: sample.version, items: [input.items[1]] }))).toEqual({ path: 'items', code: 'sampleTaken' });
    expect(await failed(sales.post(`/samples/${id}/void`, { version: sample.version, reason: '不寄了' }))).toBe('sampleVoidTaken');
    const docs = (await ok(keeper.get(`/stock/documents?sourceId=${id}`))).items;
    expect(docs).toHaveLength(2);
    for (const d of docs) await ok(keeper.post(`/stock/documents/${d.id}/reverse`, { id: randomUUID(), date: today, reason: '退回' }));
    await ok(sales.post(`/samples/${id}/void`, { version: sample.version, reason: '不寄了' }));
    expect((await ctx.boss.get(`/stock/products/${p.id}`)).body).toMatchObject({ usable: '10' });
    expect((await take('1')).status).toBe(404);
  });
});

describe('跟单', () => {
  it('每行货走到哪一步、风险、定金;只列没出够的和自己的客户', async () => {
    const list = [];
    for (let i = 0; i < 5; i++) list.push(await ctx.boss.make('products', product()));
    const [done, kept, free, coming, none] = list as [Json, Json, Json, Json, Json];
    const c = await buyer();
    for (const p of [done, kept, free]) await stockIn(p.id, '10');
    const o = await order(c.id, list.map((p) => ({ productId: p.id, quantity: '10' })));
    await ok(sales.post(`/sales/orders/${o.id}/change`, { id: randomUUID(), version: o.version, reason: '改交期', deliveryDate: dayFrom(5) }));
    await ship(o, '10', today);
    await ok(sales.post('/stock/reservations', { salesLineId: o.lines[1].id, quantity: '10' }));
    const buyFor = async (productId: string, salesLineId: string, quantity: string, deliveryDate: string) => {
      const id = randomUUID();
      await ok(ctx.boss.post('/purchase/orders', { id, date: today, supplierId: vendor.id, currencyCode: 'CNY', paymentTermId: net30, deliveryDate, lines: [{ id: randomUUID(), productId, salesLineId, quantity, unitPrice: '2' }] }));
      await ok(ctx.boss.post(`/purchase/orders/${id}/status`, { version: 1, action: 'SUBMIT' }));
    };
    await buyFor(coming.id, o.lines[3].id, '10', dayFrom(9));
    await buyFor(none.id, o.lines[4].id, '9', dayFrom(1));
    const get = async (q = '', client: Client = sales) => ok(client.get(`/sales-tracking?customerId=${c.id}${q}`));
    const { items, total } = await get();
    expect(total).toBe(1);
    expect(items[0]).toMatchObject({ id: o.id, lines: 5, shipped: 1, ready: 1, free: 1, arranged: 1, none: 1, comingDate: dayFrom(9), risk: 'COMING_LATE', needsDeposit: false, overdue: false });
    expect((await get('&status=NONE')).total).toBe(1);
    expect((await get('&status=READY')).total).toBe(0);
    await buyFor(none.id, o.lines[4].id, '1', dayFrom(2));
    expect((await get('&status=NONE')).total).toBe(0);
    expect((await get(`&today=${dayFrom(6)}`)).items[0].risk).toBe('LATE');
    await ok(ctx.boss.post(`/sales/orders/${o.id}/change`, { id: randomUUID(), version: (await ctx.boss.get(`/sales/orders/${o.id}`)).body.version, reason: '改交期', deliveryDate: dayFrom(40) }));
    expect((await get()).items[0].risk).toBeNull();
    expect((await get(`&today=${dayFrom(12)}`)).items[0].risk).toBe('OVERDUE_IN');
    expect((await get('', await ctx.as('SALES'))).total).toBe(0);
    expect((await ctx.boss.get('/sales-tracking?q=%25')).body.total).toBe(0);
  });

  it('全部出够以后不再列出', async () => {
    const p = await ctx.boss.make('products', product());
    await stockIn(p.id, '10');
    const c = await buyer();
    const o = await order(c.id, [{ productId: p.id, quantity: '10' }]);
    expect((await ok(sales.get(`/sales-tracking?customerId=${c.id}&status=READY`))).total).toBe(1);
    await ship(o, '10', today);
    expect((await ok(sales.get(`/sales-tracking?customerId=${c.id}`))).total).toBe(0);
  });
});

describe('同期对比', () => {
  it('按客户和产品比较这段时间和去年同期;筛选、合计和数据范围', async () => {
    const [p, other] = [await ctx.boss.make('products', product()), await ctx.boss.make('products', product())];
    await ctx.boss.make('exchange-rates', { currencyCode: 'USD', date: '2024-01-01', rate: '5' });
    const make = async (customerId: string, date: string, productId: string, quantity: string) => {
      const id = randomUUID();
      await ok(sales.post('/sales/orders', {
        id, customerId, date, currencyCode: 'USD', tradeTerm: 'FOB', paymentTermId: net30, deliveryDate: date, lines: [{ id: randomUUID(), productId, quantity, unitPrice: '10' }],
      }));
      return ok(act(id, 'SUBMIT'));
    };
    const [up, lost, fresh] = [await buyer(), await buyer(), await buyer()];
    await make(up.id, '2024-03-01', p.id, '10');
    await make(up.id, '2025-03-01', p.id, '30');
    await make(up.id, '2025-04-01', p.id, '1'); // 不在这段时间里
    await make(lost.id, '2024-02-29', p.id, '20');
    await make(fresh.id, '2025-02-01', other.id, '5');
    const compare = async (q: string, client: Client = sales) => ok(client.get(`/sales-stats/compare?from=2025-02-01&to=2025-03-01&${q}`));
    const all = await compare('');
    expect(all).toMatchObject({ total: 3, previousFrom: '2024-02-01', previousTo: '2024-03-01', amount: '1750', previous: '1500' });
    const of = (rows: Json, id: string) => rows.items.find((r: Json) => r.id === id);
    expect(of(all, up.id)).toMatchObject({ amount: '1500', previous: '500', change: '1000', percent: '200', count: 1, previousCount: 1, last: '2025-03-01' });
    expect(all.items.at(-1).id).toBe(fresh.id);
    for (const [status, id] of [['UP', up.id], ['LOST', lost.id], ['NEW', fresh.id]] as const) expect((await compare(`status=${status}`)).items.map((r: Json) => r.id)).toEqual([id]);
    expect((await compare('status=DOWN')).total).toBe(0);
    expect(of(await compare('by=product'), p.id)).toMatchObject({ quantity: '30', previousQuantity: '30', amount: '1500', previous: '1500', change: '0' });
    expect((await compare('by=owner')).total).toBe(1);
    expect((await compare('', await ctx.as('SALES'))).total).toBe(0);
    expect((await (await ctx.as('WAREHOUSE')).get('/sales-stats/compare?from=2025-01-01&to=2025-02-01')).status).toBe(403);
    expect((await ctx.boss.post('/exports/sales-compare', { query: { from: '2025-02-01', to: '2025-03-01', by: 'product' } })).body.items.length).toBeGreaterThan(1);
  });
});

describe('物料清单对照库存', () => {
  it('合计里有还能用的、在途和还差多少,没有库存权限的人看不到', async () => {
    const [cup, part] = [await ctx.boss.make('products', product({ type: 'FINISHED' })), await ctx.boss.make('products', product({ type: 'MATERIAL' }))];
    await stockIn(part.id, '30');
    const po = randomUUID();
    await ok(ctx.boss.post('/purchase/orders', { id: po, date: today, supplierId: vendor.id, currencyCode: 'CNY', paymentTermId: net30, deliveryDate: today, lines: [{ id: randomUUID(), productId: part.id, quantity: '40', unitPrice: '2' }] }));
    await ok(ctx.boss.post(`/purchase/orders/${po}/status`, { version: 1, action: 'SUBMIT' }));
    const bom = await ok(ctx.boss.post('/boms', { id: randomUUID(), productId: cup.id, outputQty: '1', remark: '', lines: [{ id: randomUUID(), productId: part.id, quantity: '2', scrapPercent: '0', operationId: null, remark: '' }], operations: [] }));
    const totals = async (client: Client, n: string) => (await ok(client.get(`/boms/${bom.id}/explosion?quantity=${n}`))).totals[0];
    expect(await totals(ctx.boss, '20')).toMatchObject({ required: '40', available: '30', incoming: '40', short: '10' });
    expect(await totals(ctx.boss, '15')).toMatchObject({ required: '30', short: '0' });
    const role = { code: 'BOMONLY' };
    await ok(ctx.boss.post('/roles', { id: randomUUID(), ...role, nameZh: '只看 BOM', nameEn: 'BOM only', permissions: ['bom.view', 'product.view'] }));
    expect(await totals(await ctx.as(role.code), '20')).not.toHaveProperty('available');
  });
});

describe('销售汇总里的出货', () => {
  it('按时出货率和已出货金额', async () => {
    const p = await ctx.boss.make('products', product());
    await stockIn(p.id, '100');
    const c = await buyer();
    const made = async () => order(c.id, [{ productId: p.id, quantity: '10' }]); // 交期是今天
    await ship(await made(), '10', dayFrom(-1));
    await ship(await made(), '4', today); // 只出了一部分,今天到期,还不算晚
    const stats = async (today: string) => ok(sales.get(`/sales-stats?customerId=${c.id}&from=${dayFrom(-90)}&to=${dayFrom(0)}&today=${today}`));
    expect(await stats(today)).toMatchObject({ delivery: { onTime: 1, late: 0 }, shipped: { count: 2, amount: '980' } });
    expect((await stats(dayFrom(1))).delivery).toEqual({ onTime: 1, late: 1 });
  });
});

describe('供应商和产品资料里的采购情况', () => {
  it('每家最近的价格、买过几次;准时率看最后一次收货', async () => {
    const [p, cheap] = [await ctx.boss.make('products', product()), await ctx.boss.make('suppliers', supplier())];
    const buy = async (supplierId: string, unitPrice: string, date: string, deliveryDate: string) => {
      const id = randomUUID();
      await ok(ctx.boss.post('/purchase/orders', { id, date, supplierId, currencyCode: 'CNY', paymentTermId: net30, deliveryDate, lines: [{ id: randomUUID(), productId: p.id, quantity: '5', unitPrice }] }));
      return ok(ctx.boss.post(`/purchase/orders/${id}/status`, { version: 1, action: 'SUBMIT' }));
    };
    const receive = (po: Json, date: string) => ok(ctx.boss.post(`/purchase/receiving/${po.id}/receive`, { id: randomUUID(), date, lines: [{ lineId: po.lines[0].id, locationId: shelf, quantity: '5' }] }));
    await receive(await buy(cheap.id, '9', dayFrom(-30), dayFrom(-20)), dayFrom(-20)); // 刚好准时
    await receive(await buy(cheap.id, '8', dayFrom(-15), dayFrom(-10)), dayFrom(-5)); // 晚了
    await buy(cheap.id, '8.5', dayFrom(-9), dayFrom(-1)); // 过了日期还没到
    await buy(cheap.id, '8.8', dayFrom(-8), dayFrom(5)); // 还没到日期,不算
    await buy(vendor.id, '12', dayFrom(-3), dayFrom(3));
    const buyerRole = await ctx.as('PURCHASE');
    const { items, total } = await ok(buyerRole.get(`/purchase/prices?productId=${p.id}`));
    expect(total).toBe(2);
    expect(items.map((x: Json) => [x.supplierName, x.unitPrice, x.count])).toEqual([[cheap.name, '8.8', 4], [vendor.name, '12', 1]]);
    expect(await ok(buyerRole.get(`/purchase/suppliers/${cheap.id}/summary`))).toMatchObject({ orders: 4, onTime: 1, late: 2, returns: 0, amount: '172' });
    expect((await ok(buyerRole.get(`/purchase/orders?productId=${p.id}`))).total).toBe(5);
    expect((await sales.get(`/purchase/prices?productId=${p.id}`)).status).toBe(403);
    expect((await sales.get(`/purchase/suppliers/${cheap.id}/summary`)).status).toBe(403);
  });
});

describe('参考成本和实际成本', () => {
  it('列出和库存平均成本、最近采购价不一样的产品,一次更新;别人改过就都不写', async () => {
    const [a, b, c] = [await ctx.boss.make('products', product()), await ctx.boss.make('products', product()), await ctx.boss.make('products', product())];
    await stockIn(a.id, '10', '30');
    await stockIn(a.id, '30', '40'); // 平均 37.5
    await stockIn(c.id, '1', '12');
    await ok(finance.patch(`/sales-costs/${c.id}`, { version: 0, cost: '12' }));
    const id = randomUUID();
    await ok(ctx.boss.post('/purchase/orders', { id, date: today, supplierId: vendor.id, currencyCode: 'USD', paymentTermId: net30, deliveryDate: today, lines: [{ id: randomUUID(), productId: b.id, quantity: '8', unitPrice: '1.5' }] }));
    await ok(ctx.boss.post(`/purchase/orders/${id}/status`, { version: 1, action: 'SUBMIT' }));
    const list = (await ok(finance.get('/sales-costs/actual'))) as unknown as Json[];
    const of = (p: Json) => list.find((x) => x.productId === p.id);
    expect(of(a)).toMatchObject({ cost: null, actual: '37.5', source: 'STOCK', version: 0 });
    expect(of(b)).toMatchObject({ actual: '10.5', source: 'PURCHASE' });
    expect(of(c)).toBeUndefined();
    expect((await sales.get('/sales-costs/actual')).status).toBe(403);
    expect((await sales.post('/sales-costs/batch', { items: [] })).status).toBe(403);

    const items = [a, b].map((p) => ({ productId: p.id, version: 0, cost: of(p)!.actual }));
    expect(await failed(finance.post('/sales-costs/batch', { items: [...items, { productId: c.id, version: 9, cost: '1' }] }))).toBe('conflict');
    expect((await ctx.db.productCost.count({ where: { productId: { in: [a.id, b.id] } } }))).toBe(0);
    const sent = await Promise.all([1, 2].map(() => finance.post('/sales-costs/batch', { items })));
    expect(sent.map((r) => r.status).sort()).toEqual([200, 409]);
    expect((await ctx.db.productCost.findUniqueOrThrow({ where: { productId: a.id } })).cost!.toFixed()).toBe('37.5');
  });
});

describe('额度和欠款', () => {
  it('出了货、没收齐就标为完成的订单,欠的钱还占着额度;收齐以后才放开', async () => {
    const p = await ctx.boss.make('products', product());
    await stockIn(p.id, '100');
    const c = await buyer({ creditLimit: '150' });
    const o = await order(c.id, [{ productId: p.id, quantity: '10' }]);
    await ship(o, '10', today);
    await ok(act(o.id, 'COMPLETE', finance));
    const next = await draft(c.id, [{ productId: p.id, quantity: '6' }]);
    const waiting = await ok(act(next.id, 'SUBMIT', sales));
    expect(waiting).toMatchObject({ status: 'PENDING', approvalReasons: ['CREDIT'] });
    expect((await ctx.boss.get(`/sales/orders/${next.id}`)).body.credit).toMatchObject({ used: '160', over: true });
    await ok(finance.post('/sales-receipts', { id: randomUUID(), documentId: o.id, date: today, amount: '100' }));
    await ok(act(next.id, 'WITHDRAW', sales));
    expect((await ok(act(next.id, 'SUBMIT', sales))).status).toBe('EFFECTIVE');
  });

  it('设了天数以后,有过期欠款的客户下新订单要审批;只改交期不用', async () => {
    const p = await ctx.boss.make('products', product());
    await stockIn(p.id, '100');
    const c = await buyer();
    const o = await order(c.id, [{ productId: p.id, quantity: '10' }]);
    await ship(o, '10', dayFrom(-40)); // 30 天账期,过期 10 天
    const submit = async () => (await ok(act((await draft(c.id, [{ productId: p.id, quantity: '1' }])).id, 'SUBMIT', sales)));
    const limit = async (overdueDays: unknown) => {
      const { version, minMarginPercent } = (await finance.get('/sales-costs/setting')).body;
      return finance.patch('/sales-costs/setting', { version, minMarginPercent, overdueDays });
    };
    expect((await submit()).status).toBe('EFFECTIVE');
    expect((await limit('abc')).status).toBe(422);
    expect((await limit(-1)).status).toBe(422);
    await ok(limit(15));
    expect((await submit()).status).toBe('EFFECTIVE');
    await ok(limit(5));
    const waiting = await submit();
    expect(waiting).toMatchObject({ status: 'PENDING', approvalReasons: ['OVERDUE'] });
    expect((await sales.get(`/sales/orders/${waiting.id}`)).body.overdue).toEqual([{ currencyCode: 'USD', amount: '100' }]);
    await ok(act(waiting.id, 'APPROVE'));
    const { version, lines } = (await sales.get(`/sales/orders/${waiting.id}`)).body;
    const later = await ok(sales.post(`/sales/orders/${waiting.id}/change`, { id: randomUUID(), version, reason: '改交期', deliveryDate: dayFrom(50), lines }));
    expect(later.revision).toBe(2);
    // 别的客户不受影响
    expect((await order((await buyer()).id, [{ productId: p.id, quantity: '1' }])).approvalReasons).toEqual([]);
    await ok(limit(''));
    expect((await submit()).status).toBe('EFFECTIVE');
  });

  it('填明细时看得到能用的库存,没有库存权限的人看不到', async () => {
    const p = await ctx.boss.make('products', product());
    await stockIn(p.id, '20');
    const c = await buyer();
    const o = await order(c.id, [{ productId: p.id, quantity: '15' }]);
    await ok(ctx.boss.post('/stock/reservations', { salesLineId: o.lines[0].id, quantity: '15' }));
    const ask = { customerId: c.id, currencyCode: 'USD', productIds: [p.id] };
    expect((await ok(sales.post('/sales/orders/options/prices', ask))).stock).toEqual([{ productId: p.id, available: '5' }]);
  });
});

describe('跟单事项', () => {
  it('记下、改、做好、重新打开;到日期提醒;重复提交和同时改;范围和权限', async () => {
    const p = await ctx.boss.make('products', product());
    const c = await buyer();
    const o = await order(c.id, [{ productId: p.id, quantity: '10' }]);
    const clerk = await ctx.as('SHIPPING');
    const id = randomUUID();
    const input = { id, documentId: o.id, title: '验货', dueDate: dayFrom(2), note: '' };
    await Promise.all([1, 2].map(() => ok(sales.post('/order-tasks', input))));
    await ok(clerk.post('/order-tasks', { ...input, id: randomUUID(), title: '订舱', dueDate: dayFrom(5) }));
    const list = async () => (await ok(sales.get(`/order-tasks/order/${o.id}`))) as unknown as Json[];
    expect((await list()).map((x) => x.title)).toEqual(['验货', '订舱']);
    const due = async (client: Client = sales) => (await ok(client.get(`/order-tasks/due?pageSize=100&today=${today}`))).items.filter((x: Json) => x.documentId === o.id);
    expect(await due()).toMatchObject([{ title: '验货', code: o.code, customerName: c.name }]);
    expect((await ok(sales.get(`/sales-tracking?customerId=${c.id}`))).items[0]).toMatchObject({ taskTitle: '验货', taskDue: dayFrom(2) });
    const stranger = await ctx.as('SALES');
    expect(await due(stranger)).toEqual([]);
    expect((await stranger.get(`/order-tasks/order/${o.id}`)).status).toBe(404);
    expect((await stranger.patch(`/order-tasks/${id}`, { ...input, version: 1 })).status).toBe(404);
    expect((await finance.post('/order-tasks', { ...input, id: randomUUID() })).status).toBe(403);
    expect(await failed(sales.patch(`/order-tasks/${id}`, { version: 1, title: '', dueDate: today }))).toMatchObject({ path: 'title' });
    const both = await Promise.all(['甲', '乙'].map((note) => sales.patch(`/order-tasks/${id}`, { version: 1, title: '验货', dueDate: dayFrom(1), note })));
    expect(both.map((r) => r.status).sort()).toEqual([200, 409]);
    await ok(clerk.post(`/order-tasks/${id}/status`, { version: 2, action: 'DONE', doneDate: today }));
    expect(await due()).toEqual([]);
    expect((await sales.post(`/order-tasks/${id}/status`, { version: 3, action: 'VOID' })).status).toBe(409);
    await ok(sales.post(`/order-tasks/${id}/status`, { version: 3, action: 'REOPEN' }));
    await ok(sales.post(`/order-tasks/${id}/status`, { version: 4, action: 'VOID' }));
    expect((await list()).map((x) => x.title)).toEqual(['订舱']);
    const log = (await ok(sales.get(`/sales/orders/${o.id}/history`))) as unknown as Json[];
    expect(log.slice(0, 5).map((e) => e.action)).toEqual(['TASK_VOID', 'TASK_REOPEN', 'TASK_DONE', 'TASK_UPDATE', 'TASK_ADD']);
    await ok(act(o.id, 'VOID', ctx.boss, '取消'));
    expect(await failed(sales.post('/order-tasks', { ...input, id: randomUUID() }))).toBe('salesStatus');
  });
});

describe('证书和合同', () => {
  it('登记、到期提醒、换新、移除;范围、权限、重复提交;不能改也不能删', async () => {
    const c = await buyer();
    const pdf = Buffer.from('%PDF-1.4 test');
    const send = (who: Client, at: string, title: string, expiresOn?: string, id = randomUUID(), content = pdf) =>
      who.raw(`/certificates/${at}?${new URLSearchParams({ id, title, name: '证书.pdf', ...(expiresOn && { expiresOn }) })}`, content);
    const due = async (who: Client) => (await ok(who.get(`/certificates/due?pageSize=100&today=${today}`))).items as Json[];
    const [stranger, buying] = [await ctx.as('SALES'), await ctx.as('PURCHASE')];
    const at = `customers/${c.id}`;
    const id = randomUUID();
    expect((await Promise.all([1, 2].map(() => send(sales, at, '框架合同', dayFrom(60), id)))).map((r) => r.status)).toEqual([201, 201]);
    expect((await sales.get(`/certificates/${at}`)).body).toMatchObject([{ id, title: '框架合同', expiresOn: dayFrom(60), mime: 'application/pdf' }]);
    expect((await sales.get(`/certificates/${at}/${id}`)).status).toBe(200);
    expect((await due(sales)).filter((x) => x.ownerId === c.id)).toMatchObject([{ id, kind: 'customers', ownerName: c.name }]);
    expect((await due(stranger)).filter((x) => x.ownerId === c.id)).toEqual([]);
    for (const res of [await stranger.get(`/certificates/${at}`), await stranger.get(`/certificates/${at}/${id}`), await send(stranger, at, '合同')]) expect(res.status).toBe(404);
    expect((await stranger.post(`/certificates/${at}/${id}/remove`, {})).status).toBe(404);
    expect((await finance.get(`/certificates/users/${c.id}`)).status).toBe(404);
    // 供应商的:采购能加,业务员没有权限;61 天后才到期的不提醒
    const onVendor = `suppliers/${vendor.id}`;
    expect((await send(buying, onVendor, '营业执照', dayFrom(61))).status).toBe(201);
    expect((await send(buying, onVendor, 'BSCI 报告', dayFrom(-3))).status).toBe(201);
    expect((await send(sales, onVendor, '合同')).status).toBe(403);
    expect((await due(buying)).filter((x) => x.ownerId === vendor.id).map((x) => x.title)).toEqual(['BSCI 报告']);
    expect((await due(sales)).filter((x) => x.ownerId === vendor.id)).toEqual([]);
    // 同名的新证书代替旧的
    expect((await send(sales, at, '框架合同', dayFrom(400))).status).toBe(201);
    expect((await due(sales)).filter((x) => x.ownerId === c.id)).toEqual([]);
    expect(await failed(send(sales, at, '合同', undefined, randomUUID(), Buffer.from('MZ')))).toBe('salesFileType');
    expect(await failed(send(sales, at, '', undefined))).toMatchObject({ path: 'title' });
    await expect(ctx.db.certificate.update({ where: { id }, data: { title: '改' } })).rejects.toThrow(/locked/);
    await expect(ctx.db.certificate.delete({ where: { id } })).rejects.toThrow(/locked/);
    await ok(sales.post(`/certificates/${at}/${id}/remove`, {}));
    expect(((await sales.get(`/certificates/${at}`)).body as unknown as Json[]).length).toBe(1);
    const log = (await ok(sales.get(`/master/customers/${c.id}/history`))) as unknown as Json[];
    expect(log.slice(0, 2).map((e) => e.action)).toEqual(['CERT_REMOVE', 'CERT_ADD']);
  });
});

it('填单时给出起订量和每箱数量;没填的产品不给;起订量可以清空', async () => {
  const p = await ctx.boss.make('products', product({ minOrder: '500', qtyPerCarton: '24' }));
  const bare = await ctx.boss.make('products', product({ qtyPerCarton: null }));
  const c = await buyer();
  const ask = async () => (await ok(sales.post('/sales/orders/options/prices', { customerId: c.id, currencyCode: 'USD', productIds: [p.id, bare.id] }))).packing;
  expect(await ask()).toEqual([{ productId: p.id, minOrder: '500', qtyPerCarton: '24' }]);
  await ok(ctx.boss.patch(`/master/products/${p.id}`, { version: p.version, minOrder: null }));
  expect(await ask()).toEqual([{ productId: p.id, minOrder: null, qtyPerCarton: '24' }]);
});

it('填单价时的成本只给能看利润的人', async () => {
  const p = await ctx.boss.make('products', product());
  await ok(ctx.boss.patch(`/sales-costs/${p.id}`, { version: 0, cost: '12.345678' }));
  const c = await buyer();
  const ask = (who: Client) => ok(who.post('/sales/quotations/options/prices', { customerId: c.id, currencyCode: 'USD', productIds: [p.id] }));
  expect((await ask(ctx.boss)).costs.products).toEqual([{ productId: p.id, cost: '12.345678' }]);
  expect(await ask(sales)).not.toHaveProperty('costs');
});

it('产品分类:筛选、目录、汇总和对比;没分类的归到一组;停用的不能新选', async () => {
  const kind = await ctx.boss.make('product-categories', { nameZh: '水杯', nameEn: 'Cups' });
  const [a, b] = [await ctx.boss.make('products', product({ categoryId: kind.id })), await ctx.boss.make('products', product())];
  const c = await buyer();
  await order(c.id, [{ productId: a.id, quantity: '10' }, { productId: b.id, quantity: '5' }]);
  expect((await ok(sales.get(`/master/products?categoryId=${kind.id}`))).items.map((x: Json) => x.id)).toEqual([a.id]);
  expect((await ok(sales.get(`/product-prices/catalog?categoryId=${kind.id}`))).items.map((x: Json) => x.id)).toEqual([a.id]);
  const stats = await ok(ctx.boss.get(`/sales-stats?customerId=${c.id}&today=${today}`));
  expect(stats.categories).toMatchObject([{ id: kind.id, nameZh: '水杯', nameEn: 'Cups', count: 1 }, { id: '', nameZh: '', count: 1 }]);
  expect(Number(stats.categories[0].amount)).toBe(Number(stats.categories[1].amount) * 2);
  const compared = await ok(ctx.boss.get(`/sales-stats/compare?by=category&from=${dayFrom(-90)}&to=${today}&q=${kind.code}`));
  expect(compared.items).toMatchObject([{ id: kind.id, nameZh: '水杯', count: 1, previousCount: 0, quantity: null }]);
  await ok(ctx.boss.post(`/master/product-categories/${kind.id}/active`, { version: kind.version, active: false }));
  expect((await ctx.boss.patch(`/master/products/${a.id}`, { version: a.version, nameEn: 'Cup' })).status).toBe(200);
  expect(await failed(ctx.boss.patch(`/master/products/${b.id}`, { version: b.version, categoryId: kind.id }))).toMatchObject({ path: 'categoryId' });
});

it('粘贴明细:先找编号,再找这个客户用过的货号和条码;别的客户的货号、停用的和重复的条码不算', async () => {
  const [, b, d, off] = [
    await ctx.boss.make('products', product({ code: 'PASTE-A', barcode: '690111' })),
    await ctx.boss.make('products', product({ code: 'PASTE-B', barcode: '690222' })),
    await ctx.boss.make('products', product({ code: 'PASTE-D', barcode: '690222' })),
    await ctx.boss.make('products', product({ code: 'PASTE-OFF' })),
  ];
  await ok(ctx.boss.post(`/master/products/${off.id}/active`, { version: 1, active: false }));
  const [c, other] = [await buyer(), await buyer()];
  await draft(c.id, [{ productId: b.id, quantity: '1', customerItemNo: 'Their-1' }, { productId: d.id, quantity: '1', customerItemNo: 'paste-a' }]);
  const ask = async (customerId: string, keys: string[], who: Client = sales) =>
    ((await ok(who.post('/sales/quotations/options/match', { customerId, keys }))) as unknown as Json[]).map((r) => r.product?.code ?? null);
  expect(await ask(c.id, ['paste-a', 'THEIR-1', '690111', '690222', 'PASTE-OFF', 'nothing'])).toEqual(['PASTE-A', 'PASTE-B', 'PASTE-A', null, null, null]);
  expect(await ask(other.id, ['their-1'])).toEqual([null]);
  expect(await ask(c.id, ['their-1'], await ctx.as('SALES'))).toEqual([null]);
});

describe('客户协议价', () => {
  it('按单据日期和数量给出;开始晚的优先;停用后不再给;不能改也不能删;重复提交只有一份', async () => {
    const [p, q] = [await ctx.boss.make('products', product()), await ctx.boss.make('products', product())];
    const c = await buyer();
    const add = (extra: Json = {}, who: Client = ctx.boss) =>
      who.post(`/customer-prices/${c.id}`, { currencyCode: 'USD', validFrom: dayFrom(-30), validTo: dayFrom(30), items: [{ id: randomUUID(), productId: p.id, tiers: [{ minQuantity: '1000', unitPrice: '2.85' }, { minQuantity: '1', unitPrice: '3' }] }], ...extra });
    const ask = async (date = today, currencyCode = 'USD', who: Client = sales) =>
      (await ok(who.post('/sales/quotations/options/prices', { customerId: c.id, currencyCode, date, productIds: [p.id, q.id] }))).agreed;
    expect((await add({}, sales)).status).toBe(403); // 只有能设售价的人
    const first = { items: [{ id: randomUUID(), productId: p.id, tiers: [{ minQuantity: '1000', unitPrice: '2.85' }, { minQuantity: '1', unitPrice: '3' }] }] };
    expect((await Promise.all([add(first), add(first)])).map((r) => r.status)).toEqual([201, 201]);
    expect(await ctx.db.customerPrice.count({ where: { customerId: c.id } })).toBe(1);
    const tiers = [{ minQuantity: '1', unitPrice: '3' }, { minQuantity: '1000', unitPrice: '2.85' }];
    expect(await ask()).toEqual([{ productId: p.id, tiers, validTo: dayFrom(30) }]);
    expect(await ask(dayFrom(30))).toHaveLength(1);
    expect(await ask(dayFrom(31))).toEqual([]);
    expect(await ask(dayFrom(-31))).toEqual([]);
    expect(await ask(today, 'EUR')).toEqual([]);
    // 新谈的从今天开始,今天起用新的,以前的日期仍用旧的
    const later = randomUUID();
    await ok(add({ validFrom: today, validTo: null, note: '涨价', items: [{ id: later, productId: p.id, tiers: [{ minQuantity: '1', unitPrice: '3.2' }] }] }));
    expect((await ask())[0].tiers[0].unitPrice).toBe('3.2');
    expect((await ask(dayFrom(-1)))[0].tiers[0].unitPrice).toBe('3');
    await ok(ctx.boss.post(`/customer-prices/${c.id}/${later}/stop`));
    expect((await ctx.boss.post(`/customer-prices/${c.id}/${later}/stop`)).status).toBe(409);
    expect((await ask())[0].tiers[0].unitPrice).toBe('3');
    await expect(ctx.db.customerPrice.update({ where: { id: later }, data: { note: '改' } })).rejects.toThrow(/locked/);
    await expect(ctx.db.customerPrice.delete({ where: { id: later } })).rejects.toThrow(/locked/);
    expect((await ok(sales.get(`/customer-prices/${c.id}`))) as unknown as Json[]).toHaveLength(2);
  });

  it('别的业务员看不到;填错时指出是哪一个;一个产品不对就都不登记', async () => {
    const p = await ctx.boss.make('products', product());
    const c = await buyer();
    const stranger = await ctx.as('SALES');
    const item = (extra: Json = {}) => ({ id: randomUUID(), productId: p.id, tiers: [{ minQuantity: '1', unitPrice: '3' }], ...extra });
    const send = (extra: Json) => ctx.boss.post(`/customer-prices/${c.id}`, { currencyCode: 'USD', validFrom: today, items: [item()], ...extra });
    expect(await failed(send({ validTo: dayFrom(-1) }))).toEqual({ path: 'validTo', code: 'validToEarly' });
    expect(await failed(send({ items: [item(), item()] }))).toEqual({ path: 'items', code: 'duplicate' });
    expect(await failed(send({ items: [item({ tiers: [] })] }))).toEqual({ path: 'items.0.tiers', code: 'required' });
    expect(await failed(send({ items: [item({ tiers: [{ minQuantity: '1', unitPrice: '0' }] })] }))).toMatchObject({ code: 'positive' });
    expect(await failed(send({ items: [item(), item({ productId: randomUUID() })] }))).toEqual({ path: 'items.1.productId', code: 'reference' });
    expect(await ctx.db.customerPrice.count({ where: { customerId: c.id } })).toBe(0);
    await ok(send({}));
    expect((await stranger.get(`/customer-prices/${c.id}`)).status).toBe(404);
    expect((await ok(stranger.post('/sales/quotations/options/prices', { customerId: c.id, currencyCode: 'USD', productIds: [p.id] }))).agreed).toEqual([]);
  });
});

it('该问结果的报价:发出 5 天、没下单、没联系过;写了跟进或约了以后就不再提醒', async () => {
  const p = await ctx.boss.make('products', product());
  const quote = async (customerId: string, date: string, validUntil = dayFrom(20)) => {
    const id = randomUUID();
    const made = await ok(sales.post('/sales/quotations', { id, customerId, date, validUntil, currencyCode: 'USD', tradeTerm: 'FOB', paymentTermId: net30, lines: [{ id: randomUUID(), productId: p.id, quantity: '10', unitPrice: '10' }] }));
    return ok(ctx.boss.post(`/sales/quotations/${id}/status`, { version: made.version, action: 'SUBMIT' }));
  };
  const chase = async (who: Client = sales) => (await ok(who.get(`/sales/quotations?status=CHASE&today=${today}&pageSize=100`))).items.map((r: Json) => r.customerId);
  const [a, b, c, d] = [await buyer(), await buyer(), await buyer(), await buyer()];
  await quote(a.id, dayFrom(-5));
  await quote(b.id, dayFrom(-4)); // 还不到 5 天
  await quote(c.id, dayFrom(-20), dayFrom(-1)); // 过期了
  const sold = await quote(d.id, dayFrom(-10));
  await ok(sales.post(`/sales/quotations/${sold.id}/order`, { id: randomUUID(), date: today }));
  const mine = async () => (await chase()).filter((id: string) => [a.id, b.id, c.id, d.id].includes(id));
  expect(await mine()).toEqual([a.id]);
  expect(await chase(await ctx.as('SALES'))).toEqual([]);
  const follow = (extra: Json) => ok(sales.post('/follow-ups', { id: randomUUID(), customerId: a.id, date: today, kind: 'EMAIL', content: '问了报价', ...extra }));
  await follow({ date: dayFrom(-6) }); // 报价以前的联系不算
  expect(await mine()).toEqual([a.id]);
  await follow({});
  expect(await mine()).toEqual([]);
});

it('付款习惯:按每次出货的到期日看钱哪天收够;没付的算晚到今天;还没到期的不算', async () => {
  const p = await ctx.boss.make('products', product());
  await stockIn(p.id, '100');
  const c = await buyer();
  const habit = async () => (await ok(sales.get(`/sales-receipts/balance/${c.id}`))).habit;
  expect(await habit()).toEqual({ times: 0, late: 0, average: null, longest: null });
  const pay = (o: Json, amount: string, date: string) => ok(finance.post('/sales-receipts', { id: randomUUID(), documentId: o.id, date, amount }));
  // 出货后 30 天到期
  const a = await order(c.id, [{ productId: p.id, quantity: '10' }]);
  await ship(a, '4', dayFrom(-50)); // 第 -20 天到期 40 元
  await ship(a, '6', dayFrom(-40)); // 第 -10 天到期 60 元
  await pay(a, '40', dayFrom(-20)); // 准时
  await pay(a, '59', dayFrom(-9)); // 还差 1 元
  await pay(a, '1', dayFrom(-4)); // 晚 6 天
  expect(await habit()).toEqual({ times: 2, late: 1, average: 6, longest: 6 });
  const b = await order(c.id, [{ productId: p.id, quantity: '10' }]);
  await ship(b, '10', dayFrom(-46)); // 第 -16 天到期,一直没付
  const open = await order(c.id, [{ productId: p.id, quantity: '10' }]);
  await ship(open, '10', dayFrom(-5));
  expect(await habit()).toEqual({ times: 3, late: 2, average: 11, longest: 16 });
});

it('分批交货:按还没出够的那一行的交期提醒、跟单和算缺料;只改交期不用审批;报价单没有', async () => {
  const p = await ctx.boss.make('products', product());
  await stockIn(p.id, '4');
  const c = await buyer();
  const made = await draft(c.id, [{ productId: p.id, quantity: '4', deliveryDate: dayFrom(2) }, { productId: p.id, quantity: '6', deliveryDate: dayFrom(40) }, { productId: p.id, quantity: '1' }]);
  const o = await ok(act(made.id, 'SUBMIT'));
  expect(o.lines.map((l: Json) => l.deliveryDate)).toEqual([dayFrom(2), dayFrom(40), null]);
  const inList = async (status: string) => (await ok(sales.get(`/sales/orders?status=${status}&today=${today}&pageSize=100`))).items.find((x: Json) => x.id === o.id);
  const tracked = async () => (await ok(ctx.boss.get(`/sales-tracking?customerId=${c.id}&today=${today}`))).items[0];
  // 整单的交期改到 60 天后,这时最早的是第一批
  await ok(change(o, { lines: o.lines, deliveryDate: dayFrom(60) }));
  expect((await inList('DUE')).nextDelivery).toBe(dayFrom(2));
  expect(await tracked()).toMatchObject({ deliveryDate: dayFrom(2), risk: null });
  const needed = async () => (await ok(ctx.boss.get(`/purchase/options/demands/${p.id}`)) as unknown as Json[]).map((d) => [d.deliveryDate, d.remaining]);
  expect(await needed()).toEqual([[dayFrom(2), '4'], [dayFrom(40), '6'], [dayFrom(60), '1']]);
  await ship(o, '4', today);
  expect(await inList('DUE')).toBeUndefined();
  expect(await tracked()).toMatchObject({ deliveryDate: dayFrom(40), risk: null });
  // 第二批提前到 5 天后,又没安排,要提醒
  const changed = await ok(change(o, { deliveryDate: dayFrom(60), lines: o.lines.map((l: Json, i: number) => (i === 1 ? { ...l, deliveryDate: dayFrom(5) } : l)) }));
  expect(changed.status).toBe('EFFECTIVE');
  expect(await tracked()).toMatchObject({ deliveryDate: dayFrom(5), risk: 'NOT_ARRANGED' });
  // 日期早于单据日期不能提交;报价单不存
  const early = await draft(c.id, [{ productId: p.id, quantity: '1', deliveryDate: dayFrom(-61) }]);
  expect(await failed(act(early.id, 'SUBMIT'))).toEqual({ path: 'lines.0.deliveryDate', code: 'beforeDate' });
  const q = await ok(sales.post('/sales/quotations', { id: randomUUID(), customerId: c.id, date: today, currencyCode: 'USD', lines: [{ id: randomUUID(), productId: p.id, quantity: '1', unitPrice: '1', deliveryDate: today }] }));
  expect(q.lines[0].deliveryDate).toBeNull();
});

it('买过的产品和哪些客户买过:按产品合计,近一年和再前一年分开,带最近一次的价格;看不到别人的客户', async () => {
  const [p, other] = [await ctx.boss.make('products', product()), await ctx.boss.make('products', product())];
  const c = await buyer();
  const order = async (date: string, lines: Json[], unitPrice = '1') => {
    const o = await ok(sales.post('/sales/orders', { id: randomUUID(), customerId: c.id, date, deliveryDate: date, currencyCode: 'USD', rate: '7', tradeTerm: 'FOB', paymentTermId: net30, lines: lines.map((l) => ({ id: randomUUID(), unitPrice, ...l })) }));
    return ok(act(o.id, 'SUBMIT'));
  };
  await ctx.boss.make('exchange-rates', { currencyCode: 'USD', date: dayFrom(-500), rate: '7' });
  await order(dayFrom(-400), [{ productId: p.id, quantity: '5' }]);
  await order(dayFrom(-20), [{ productId: p.id, quantity: '2' }, { productId: p.id, quantity: '1' }, { productId: other.id, quantity: '9' }]);
  const last = await order(dayFrom(-3), [{ productId: p.id, quantity: '1.0000' }], '3.5');
  await draft(c.id, [{ productId: p.id, quantity: '100' }]);
  const get = async (q: string, client: Client = sales) => (await ok(client.get(`/sales-stats/bought?${q}&today=${today}`))) as unknown as Json[];
  const mine = await get(`customerId=${c.id}`);
  expect(mine).toHaveLength(2);
  expect(mine[0]).toMatchObject({ times: 3, quantity: '9', year: '4', before: '5', unitPrice: '3.5', code: last.code, product: { id: p.id } });
  expect(await get(`productId=${p.id}`)).toMatchObject([{ quantity: '9', customer: { id: c.id } }]);
  const stranger = await ctx.as('SALES');
  expect(await get(`customerId=${c.id}`, stranger)).toEqual([]);
  expect(await get(`productId=${p.id}`, stranger)).toEqual([]);
  expect((await sales.get('/sales-stats/bought')).status).toBe(422);
});

it('每周小结:只算这一周和上一周的,按业务员分开,看不到别人客户的', async () => {
  const who = await ctx.as('SALES');
  const c = await ctx.boss.make('customers', customer(who.userId, { currencyCode: 'USD', tradeTerm: 'FOB', paymentTermId: net30 }));
  const p = await ctx.boss.make('products', product());
  const order = async (date: string, quantity: string) => {
    const o = await ok(who.post('/sales/orders', { id: randomUUID(), customerId: c.id, date, deliveryDate: dayFrom(1), currencyCode: 'USD', tradeTerm: 'FOB', paymentTermId: net30, lines: [{ id: randomUUID(), productId: p.id, quantity, unitPrice: '10' }] }));
    return ok(act(o.id, 'SUBMIT'));
  };
  const from = dayFrom(-20);
  const mine = await order(dayFrom(-20), '2'); // 这一周第一天
  await order(dayFrom(-14), '3'); // 这一周最后一天
  await order(dayFrom(-21), '5'); // 上一周
  await order(dayFrom(-13), '7'); // 下一周,不算
  await ok(ctx.boss.post('/sales-receipts', { id: randomUUID(), documentId: mine.id, date: from, amount: '4' }));
  const get = async (client: Client) => ok(client.get(`/sales-stats/week?from=${from}&today=${today}`));
  const w = await get(who);
  const total = (kind: string) => w.totals.find((x: Json) => x.kind === kind);
  expect(total('order')).toEqual({ kind: 'order', count: 2, amount: '350', beforeCount: 1, beforeAmount: '350' });
  expect(total('receipt')).toMatchObject({ count: 1, amount: '28' });
  expect(w.owners).toMatchObject([{ id: who.userId, order: { count: 2, amount: '350' } }]);
  expect(w.orders.map((o: Json) => o.total)).toEqual(['30', '20']);
  expect(w.due.total).toBe(4);
  const other = await get(await ctx.as('SALES'));
  expect([other.owners, other.orders, other.due.total]).toEqual([[], [], 0]);
  const all = await get(ctx.boss);
  expect(all.owners.length).toBeGreaterThanOrEqual(1);
});

it('暂停接单的客户:新订单要审批,报价不用;只有能设额度的人能改', async () => {
  const p = await ctx.boss.make('products', product());
  const c = await buyer({ holdReason: '货款有争议' });
  const o = await draft(c.id, [{ productId: p.id, quantity: '1' }]);
  const waiting = await ok(act(o.id, 'SUBMIT', sales));
  expect(waiting).toMatchObject({ status: 'PENDING', approvalReasons: ['HOLD'] });
  expect((await ok(sales.get(`/sales-receipts/balance/${c.id}`))).hold).toBe('货款有争议');
  const seen = await ok(sales.get(`/master/customers/${c.id}`));
  expect(await failed(sales.patch(`/master/customers/${c.id}`, { ...seen, holdReason: '' }))).toEqual({ path: 'holdReason', code: 'creditPermission' });
  const cleared = await ok(ctx.boss.patch(`/master/customers/${c.id}`, { ...seen, holdReason: '' }));
  expect(cleared.holdReason).toBe('');
  const next = await draft(c.id, [{ productId: p.id, quantity: '1' }]);
  expect((await ok(act(next.id, 'SUBMIT', sales))).status).toBe('EFFECTIVE');
});

it('资料检查:列出没填的项目,用过的排前面;看不到成本的人不列成本,看不到别人的客户', async () => {
  const mark = randomUUID().slice(0, 8);
  const full = await ctx.boss.make('products', product({ nameZh: `齐 ${mark}`, nameEn: 'Full', hsCode: '96170019', qtyPerCarton: '10', cartonGrossWeight: '5', cartonNetWeight: '4', cartonVolume: '0.05' }));
  const poor = await ctx.boss.make('products', product({ nameZh: `缺 ${mark}`, nameEn: '', hsCode: '' }));
  const get = async (path: string, client: Client = ctx.boss) => ok(client.get(`/master-gaps/${path}`));
  const all = await get(`products?q=${mark}`);
  expect(all.items.map((x: Json) => x.id)).toEqual([poor.id, full.id]);
  expect(all.items[0].missing).toEqual(['nameEn', 'hsCode', 'packing', 'image', 'price', 'cost']);
  expect(all.items[1].missing).toEqual(['image', 'price', 'cost']);
  expect(all.counts.find((x: Json) => x.name === 'nameEn').count).toBe(1);
  expect((await get(`products?q=${mark}&missing=hsCode`)).total).toBe(1);
  expect((await get(`products?q=${mark}`, sales)).items[0].missing).not.toContain('cost');
  const c = await buyer({ name: `Gap ${mark}`, tradeTerm: null });
  await draft(c.id, [{ productId: poor.id, quantity: '1' }]);
  expect((await get(`customers?q=${mark}`, sales)).items).toMatchObject([{ id: c.id, used: false }]);
  expect((await get(`customers?q=${mark}`, sales)).items[0].missing).toContain('tradeTerm');
  expect((await get(`customers?q=${mark}`, await ctx.as('SALES'))).total).toBe(0);
  expect((await sales.get('/master-gaps/users')).status).toBe(404);
  await get('suppliers');
});

it('汇率变差的报价:低 2% 以上、还有效、没下单的才提醒', async () => {
  await ctx.boss.make('exchange-rates', { currencyCode: 'GBP', date: dayFrom(-30), rate: '10' });
  const c = await buyer();
  const p = await ctx.boss.make('products', product());
  const quote = async (validUntil: string) => {
    const q = await ok(sales.post('/sales/quotations', { id: randomUUID(), customerId: c.id, date: dayFrom(-10), validUntil, currencyCode: 'GBP', tradeTerm: 'FOB', paymentTermId: net30, lines: [{ id: randomUUID(), productId: p.id, quantity: '10', unitPrice: '100' }] }));
    return ok(ctx.boss.post(`/sales/quotations/${q.id}/status`, { version: q.version, action: 'SUBMIT' }));
  };
  const q = await quote(dayFrom(20));
  await quote(dayFrom(-1));
  const list = async () => (await ok(sales.get(`/sales/quotations?status=RATE&today=${today}&customerId=${c.id}`))).items.map((x: Json) => x.id);
  expect(await list()).toEqual([]);
  await ctx.boss.make('exchange-rates', { currencyCode: 'GBP', date: dayFrom(-5), rate: '9.9' });
  expect(await list()).toEqual([]);
  await ctx.boss.make('exchange-rates', { currencyCode: 'GBP', date: dayFrom(-2), rate: '9.7' });
  expect(await list()).toEqual([q.id]);
  expect((await ok(sales.get(`/sales/quotations/${q.id}`))).rateDrop).toEqual({ id: q.id, rate: '9.7', date: dayFrom(-2), percent: '3.0', less: '300' });
});

it('给客户的价目表:有协议价的印协议价,没有的印标准价;看不到别人的客户', async () => {
  const mark = randomUUID().slice(0, 8);
  const [a, b] = [await ctx.boss.make('products', product({ type: 'FINISHED', nameZh: `甲 ${mark}` })), await ctx.boss.make('products', product({ type: 'FINISHED', nameZh: `乙 ${mark}` }))];
  for (const p of [a, b]) await ok(ctx.boss.patch(`/product-prices/${p.id}`, { currencyCode: 'USD', version: 0, tiers: [{ minQuantity: '1', unitPrice: '9' }] }));
  const c = await buyer();
  await ok(ctx.boss.post(`/customer-prices/${c.id}`, { currencyCode: 'USD', validFrom: today, validTo: dayFrom(30), items: [{ id: randomUUID(), productId: a.id, tiers: [{ minQuantity: '1', unitPrice: '7' }] }] }));
  const get = (extra = '', client: Client = sales) => client.get(`/product-prices/catalog?q=${mark}&currencyCode=USD&customerId=${c.id}&today=${today}${extra}`);
  const all = await ok(get());
  expect(all.customer).toBe(c.name);
  expect(all.items.map((x: Json) => [x.tiers[0].unitPrice, x.agreed, x.validTo])).toEqual([['7', true, dayFrom(30)], ['9', false, null]]);
  expect((await ok(get('&only=agreed'))).items.map((x: Json) => x.id)).toEqual([a.id]);
  expect((await get('', await ctx.as('SALES'))).status).toBe(404);
  expect((await ok(sales.get(`/product-prices/catalog?q=${mark}&currencyCode=USD`))).items.map((x: Json) => x.tiers[0].unitPrice)).toEqual(['9', '9']);
});

it('客户的时间线:跟进和单据按日期排在一起,草稿不列,没权限的不列', async () => {
  const c = await buyer();
  const p = await ctx.boss.make('products', product());
  await ok(sales.post('/follow-ups', { id: randomUUID(), customerId: c.id, date: dayFrom(-70), kind: 'CALL', content: '第一次打电话' }));
  const o = await draft(c.id, [{ productId: p.id, quantity: '2' }]);
  const line = async (client: Client = sales) => (await ok(client.get(`/follow-ups/timeline/${c.id}`))) as unknown as Json[];
  expect((await line()).map((x) => x.kind)).toEqual(['followUp']);
  await ok(act(o.id, 'SUBMIT'));
  await ok(ctx.boss.post('/sales-receipts', { id: randomUUID(), documentId: o.id, date: dayFrom(-50), amount: '5' }));
  expect(await line(ctx.boss)).toMatchObject([{ kind: 'receipt', amount: '5', id: o.id }, { kind: 'order', amount: '20', currency: 'USD', code: o.code }, { kind: 'followUp', text: '第一次打电话' }]);
  expect((await (await ctx.as('SALES')).get(`/follow-ups/timeline/${c.id}`)).status).toBe(404);
});

it('材料涨价:按最近一张订单的单价看利润率怎么变,同一种料用在两层要加起来', async () => {
  const [cup, lid, steel] = [await ctx.boss.make('products', product({ type: 'FINISHED' })), await ctx.boss.make('products', product({ type: 'SEMI' })), await ctx.boss.make('products', product({ type: 'MATERIAL' }))];
  const bom = async (productId: string, lines: [string, string][]) => {
    const b = await ok(ctx.boss.post('/boms', { id: randomUUID(), productId, outputQty: '1', remark: '', operations: [], lines: lines.map(([id, quantity]) => ({ id: randomUUID(), productId: id, quantity, scrapPercent: '0', operationId: null, remark: '' })) }));
    await ok(ctx.boss.post(`/boms/${b.id}/status`, { version: b.version, action: 'ACTIVATE' }));
  };
  await bom(lid.id, [[steel.id, '0.5']]);
  await bom(cup.id, [[steel.id, '1'], [lid.id, '2']]);
  for (const [p, cost] of [[steel, '10'], [cup, '40']] as const) await ok(ctx.boss.patch(`/sales-costs/${p.id}`, { version: 0, cost }));
  const o = await draft((await buyer()).id, [{ productId: cup.id, quantity: '1' }]);
  await ok(act(o.id, 'SUBMIT'));
  const [row] = (await ok(ctx.boss.get(`/sales-costs/${steel.id}/impact?percent=20`))).items;
  const price = Number(row.price);
  expect(row).toMatchObject({ id: cup.id, used: '2', extra: '4', cost: '40', after: '44', orderCode: o.code });
  expect([row.margin, row.marginAfter]).toEqual([((1 - 40 / price) * 100).toFixed(1), ((1 - 44 / price) * 100).toFixed(1)]);
});
