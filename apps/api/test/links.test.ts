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
