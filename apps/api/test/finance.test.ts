import { randomUUID } from 'node:crypto';
import { beforeAll, describe, expect, it } from 'vitest';
import { customer, product, supplier, useApp, type Client, type Json } from './helpers.js';

const ctx = useApp();
const today = new Date().toISOString().slice(0, 10);
const ago = (n: number) => new Date(Date.now() - n * 86_400_000).toISOString().slice(0, 10);
let finance: Client;
let shelf: string;
let term: Json;
let meId: string;

const ok = async (sent: Promise<{ status: number; body: Json }>) => {
  const res = await sent;
  if (res.status >= 300) throw new Error(`${res.status} ${JSON.stringify(res.body)}`);
  return res.body;
};
const failed = async (sent: Promise<{ status: number; body: Json }>) => {
  const res = await sent;
  return res.body?.fields?.[0] ?? res.body?.code ?? res.status;
};
/** 生效的采购单,收了 received 个 */
const bought = async (vendor: Json, quantity: string, unitPrice: string, received: string, extra: Json = {}): Promise<Json> => {
  const p = await ctx.boss.make('products', product());
  const id = randomUUID();
  await ok(
    ctx.boss.post('/purchase/orders', {
      id, date: today, supplierId: vendor.id, currencyCode: 'CNY', paymentTermId: term.id, deliveryDate: '2099-01-01',
      lines: [{ id: randomUUID(), productId: p.id, quantity, unitPrice }], ...extra,
    }),
  );
  const po = await ok(ctx.boss.post(`/purchase/orders/${id}/status`, { version: 1, action: 'SUBMIT' }));
  if (received !== '0') {
    await ok(ctx.boss.post(`/purchase/receiving/${id}/receive`, { id: randomUUID(), date: today, lines: [{ lineId: po.lines[0].id, locationId: shelf, quantity: received }] }));
  }
  return { ...po, product: p };
};
const payableOf = async (code: string) => (await ctx.boss.get(`/finance/payables?status=ALL&q=${code}`)).body.items[0];
const pay = (vendor: Json, lines: Json[], extra: Json = {}, client = finance) =>
  client.post('/finance/payments', { id: randomUUID(), date: today, supplierId: vendor.id, currencyCode: 'CNY', lines, ...extra });
const expense = (extra: Json, client = finance) =>
  client.post('/finance/expenses', { id: randomUUID(), date: today, type: 'FREIGHT', payeeName: '海运公司', currencyCode: 'CNY', amount: '100', ...extra });

beforeAll(async () => {
  finance = await ctx.as('FINANCE');
  meId = (await ctx.boss.get('/auth/me')).body.id;
  const w = await ctx.boss.make('warehouses', { code: 'WH1', nameZh: '主仓' });
  shelf = (await ctx.boss.make('locations', { warehouseId: w.id, code: 'A-01' })).id;
  term = await ctx.boss.make('payment-terms', { code: 'T30-30', nameZh: '30%定金,收货后30天', nameEn: '30% deposit, 30 days', depositPercent: '30', balanceTrigger: 'DELIVERY', balanceDays: 30 });
  await ctx.boss.make('exchange-rates', { currencyCode: 'USD', date: today, rate: '7' });
});

describe('应付和付款', () => {
  it('先要定金,收货后按收到的货算;付多少都从明细加总', async () => {
    const vendor = await ctx.boss.make('suppliers', supplier());
    const po = await bought(vendor, '100', '10', '0');
    expect(await payableOf(po.code)).toMatchObject({ total: '1000', deposit: '300', received: '0', owed: '300', dueDate: today });
    await ok(pay(vendor, [{ purchaseOrderId: po.id, amount: '300' }], { bankFee: '15' }));
    expect(await payableOf(po.code)).toMatchObject({ paid: '300', owed: '0', prepaid: '300', dueDate: null });
    await ok(ctx.boss.post(`/purchase/receiving/${po.id}/receive`, { id: randomUUID(), date: today, lines: [{ lineId: po.lines[0].id, locationId: shelf, quantity: '60' }] }));
    const due = new Date(Date.now() + 30 * 86_400_000).toISOString().slice(0, 10);
    expect(await payableOf(po.code)).toMatchObject({ received: '600', owed: '300', prepaid: '0', dueDate: due });
    expect(await failed(pay(vendor, [{ purchaseOrderId: po.id, amount: '700.01' }]))).toEqual({ path: 'lines.0.amount', code: 'overPaid' });
    // 付过款的采购单不能作废(先把货冲回也不行)
    const other = await bought(vendor, '1', '10', '0');
    await ok(pay(vendor, [{ purchaseOrderId: other.id, amount: '3' }]));
    expect(await failed(ctx.boss.post(`/purchase/orders/${other.id}/status`, { version: other.version, action: 'VOID', note: 'x' }))).toBe('purchasePaid');
  });

  it('一笔付几张单;同时付同一张不会付多;重复提交只记一次', async () => {
    const vendor = await ctx.boss.make('suppliers', supplier());
    const [a, b] = [await bought(vendor, '10', '10', '10'), await bought(vendor, '5', '10', '5')];
    const body = { id: randomUUID(), date: today, supplierId: vendor.id, currencyCode: 'CNY', lines: [{ purchaseOrderId: a.id, amount: '60' }, { purchaseOrderId: b.id, amount: '50' }] };
    const same = await Promise.all([1, 2, 3].map(() => finance.post('/finance/payments', body)));
    expect(same.map((r) => r.body.code)).toEqual(Array(3).fill(same[0]!.body.code));
    expect(same[0]!.body.amount).toBe('110');
    const both = await Promise.all([1, 2].map(() => pay(vendor, [{ purchaseOrderId: a.id, amount: '40' }])));
    expect(both.map((r) => r.status).sort()).toEqual([201, 422]);
    expect(await payableOf(a.code)).toMatchObject({ paid: '100', owed: '0' });
    const rival = await ctx.boss.make('suppliers', supplier());
    expect(await failed(pay(rival, [{ purchaseOrderId: b.id, amount: '1' }]))).toEqual({ path: 'lines.0.amount', code: 'paymentTarget' });
  });

  it('作废付款后欠款恢复;两个人同时作废只成功一次;数据库不让改', async () => {
    const vendor = await ctx.boss.make('suppliers', supplier());
    const po = await bought(vendor, '10', '10', '10');
    const paid = await ok(pay(vendor, [{ purchaseOrderId: po.id, amount: '100' }]));
    await expect(ctx.db.payment.update({ where: { id: paid.id }, data: { amount: 1 } })).rejects.toThrow(/locked/);
    await expect(ctx.db.paymentLine.deleteMany({ where: { paymentId: paid.id } })).rejects.toThrow(/locked/);
    expect(await failed(finance.post(`/finance/payments/${paid.id}/void`, { version: 1, reason: '' }))).toEqual({ path: 'reason', code: 'required' });
    const both = await Promise.all([1, 2].map(() => finance.post(`/finance/payments/${paid.id}/void`, { version: 1, reason: '付错了' })));
    expect(both.filter((r) => r.status === 200)).toHaveLength(1);
    expect(await payableOf(po.code)).toMatchObject({ paid: '0', owed: '100' });
  });

  it('外币按实际汇率折算,不填就用汇率表', async () => {
    const vendor = await ctx.boss.make('suppliers', supplier({ currencyCode: 'USD' }));
    const po = await bought(vendor, '10', '10', '10', { currencyCode: 'USD' });
    const first = await ok(pay(vendor, [{ purchaseOrderId: po.id, amount: '50' }], { currencyCode: 'USD' }));
    const second = await ok(pay(vendor, [{ purchaseOrderId: po.id, amount: '50' }], { currencyCode: 'USD', rate: '7.123' }));
    expect([first.baseAmount, second.baseAmount]).toEqual(['350', '356.15']);
  });
});

describe('费用和订单利润', () => {
  it('发货单的费用按货款分摊到各张订单,成本是出库时的库存成本', async () => {
    const buyer = await ctx.boss.make('customers', customer(meId, { currencyCode: 'USD', tradeTerm: 'FOB', paymentTermId: term.id }));
    const p = await ctx.boss.make('products', product());
    await ok(ctx.boss.post('/stock/documents', { id: randomUUID(), kind: 'IN', date: today, remark: '期初', lines: [{ productId: p.id, locationId: shelf, quantity: '100', unitCost: '30' }] }));
    const orders: Json[] = [];
    for (const unitPrice of ['10', '30']) {
      const id = randomUUID();
      await ok(ctx.boss.post('/sales/orders', { id, customerId: buyer.id, date: today, currencyCode: 'USD', tradeTerm: 'FOB', paymentTermId: term.id, deliveryDate: today, lines: [{ id: randomUUID(), productId: p.id, quantity: '10', unitPrice }] }));
      orders.push(await ok(ctx.boss.post(`/sales/orders/${id}/status`, { version: 1, action: 'SUBMIT' })));
    }
    const id = randomUUID();
    await ok(ctx.boss.post('/shipments', { id, date: today, customerId: buyer.id, currencyCode: 'USD', tradeTerm: 'FOB', lines: orders.map((o) => ({ id: randomUUID(), salesLineId: o.lines[0].id, quantity: '10' })) }));
    const s = await ok(ctx.boss.post(`/shipments/${id}/status`, { version: 1, action: 'READY' }));
    await ok(ctx.boss.post(`/deliveries/${id}/ship`, { id: randomUUID(), date: today, lines: s.lines.map((l: Json) => ({ lineId: l.id, locationId: shelf, quantity: '10' })) }));
    await ok(expense({ amount: '400', shipmentId: id }));
    await ok(expense({ type: 'COMMISSION', payeeName: '中间人', currencyCode: 'USD', amount: '10', orderId: orders[1]!.id }));
    const { body } = await finance.get(`/finance/order-profit?customerId=${buyer.id}`);
    const of = (o: Json) => body.items.find((r: Json) => r.id === o.id);
    // 100 USD × 7 = 700;成本 300;运费 400 × 1/4 = 100
    expect(of(orders[0]!)).toMatchObject({ revenue: '700', cost: '300', expense: '100', profit: '300', percent: '42.9' });
    expect(of(orders[1]!)).toMatchObject({ revenue: '2100', cost: '300', expense: '370', profit: '1430' });
    expect(body.totals).toMatchObject({ revenue: '2800', profit: '1730' });
  });

  it('收款时汇率变了算汇兑,银行手续费算费用;退款方向相反', async () => {
    const before = new Date(Date.now() - 30 * 86_400_000).toISOString().slice(0, 10);
    await ctx.boss.make('exchange-rates', { currencyCode: 'USD', date: before, rate: '6.8' });
    const buyer = await ctx.boss.make('customers', customer(meId, { currencyCode: 'USD', tradeTerm: 'FOB', paymentTermId: term.id }));
    const p = await ctx.boss.make('products', product());
    await ok(ctx.boss.post('/stock/documents', { id: randomUUID(), kind: 'IN', date: before, remark: '期初', lines: [{ productId: p.id, locationId: shelf, quantity: '10', unitCost: '30' }] }));
    const [orderId, id] = [randomUUID(), randomUUID()];
    await ok(ctx.boss.post('/sales/orders', { id: orderId, customerId: buyer.id, date: before, currencyCode: 'USD', tradeTerm: 'FOB', paymentTermId: term.id, deliveryDate: today, tolerancePercent: '10', lines: [{ id: randomUUID(), productId: p.id, quantity: '10', unitPrice: '10' }] }));
    const o = await ok(ctx.boss.post(`/sales/orders/${orderId}/status`, { version: 1, action: 'SUBMIT' }));
    await ok(ctx.boss.post('/shipments', { id, date: before, customerId: buyer.id, currencyCode: 'USD', tradeTerm: 'FOB', lines: [{ id: randomUUID(), salesLineId: o.lines[0].id, quantity: '10' }] }));
    const s = await ok(ctx.boss.post(`/shipments/${id}/status`, { version: 1, action: 'READY' }));
    await ok(ctx.boss.post(`/deliveries/${id}/ship`, { id: randomUUID(), date: before, lines: [{ lineId: s.lines[0].id, locationId: shelf, quantity: '10' }] }));
    const profit = async () => (await finance.get(`/finance/order-profit?customerId=${buyer.id}`)).body.items[0];
    // 收入 100 × 6.8,成本 300;还没收钱,没有汇兑
    expect(await profit()).toMatchObject({ revenue: '680', cost: '300', expense: '0', exchange: '0', profit: '380' });
    await ok(finance.post('/sales-receipts', { id: randomUUID(), documentId: orderId, date: today, amount: '110', bankFee: '5' }));
    // 110 × (7 − 6.8) = 22,手续费 5 × 7 = 35
    expect(await profit()).toMatchObject({ expense: '35', exchange: '22', profit: '367' });
    const refund = await ok(finance.post('/sales-receipts/refunds', { id: randomUUID(), documentId: orderId, date: today, amount: '10', bankFee: '2', reason: '多付' }));
    expect(await profit()).toMatchObject({ expense: '49', exchange: '20', profit: '351' });
    const { total } = (await finance.get('/finance/overview')).body;
    const all = (await finance.get('/finance/order-profit')).body.totals;
    expect([total.exchange, total.revenue]).toEqual([all.exchange, all.revenue]);
    await ok(finance.post(`/sales-receipts/refunds/${refund.id}/void`, { version: 1, reason: '录错' }));
    expect(await profit()).toMatchObject({ expense: '35', exchange: '22' });
  });

  it('费用付清后不能作废,要先作废付款;一笔费用只能算到一个地方', async () => {
    expect(await failed(expense({ shipmentId: randomUUID(), orderId: randomUUID() }))).toEqual({ path: 'orderId', code: 'expenseOneTarget' });
    expect(await failed(expense({ payeeName: '' }))).toEqual({ path: 'payeeName', code: 'required' });
    const e = await ok(expense({ amount: '88', payeeName: '报关行' }));
    expect(await failed(pay({ id: null }, [{ expenseId: e.id, amount: '88' }], { payeeName: '别人' }))).toEqual({ path: 'lines.0.amount', code: 'paymentTarget' });
    const p = await ok(pay({ id: null }, [{ expenseId: e.id, amount: '88' }], { payeeName: '报关行' }));
    expect(await failed(finance.post(`/finance/expenses/${e.id}/void`, { version: 1, reason: '重复' }))).toBe('expensePaid');
    await ok(finance.post(`/finance/payments/${p.id}/void`, { version: 1, reason: '重复' }));
    expect((await ok(finance.post(`/finance/expenses/${e.id}/void`, { version: 1, reason: '重复' }))).status).toBe('VOID');
  });
});

describe('锁账和权限', () => {
  it('锁账后旧日期的付款、费用和出入库都不能录;解锁要写原因', async () => {
    const { version } = (await finance.get('/finance/period')).body;
    await ok(finance.patch('/finance/period', { version, lockedThrough: ago(5) }));
    expect(await failed(finance.patch('/finance/period', { version, lockedThrough: ago(4) }))).toBe('conflict');
    expect(await failed(expense({ date: ago(5) }))).toEqual({ path: 'date', code: 'periodLocked' });
    await ok(expense({ date: ago(4) }));
    const p = await ctx.boss.make('products', product());
    expect(await failed(ctx.boss.post('/stock/documents', { id: randomUUID(), kind: 'IN', date: ago(6), remark: 'x', lines: [{ productId: p.id, locationId: shelf, quantity: '1' }] }))).toEqual({ path: 'date', code: 'periodLocked' });
    expect(await failed(finance.patch('/finance/period', { version: version + 1, lockedThrough: null }))).toEqual({ path: 'reason', code: 'required' });
    await ok(finance.patch('/finance/period', { version: version + 1, lockedThrough: null, reason: '补录' }));
  });

  it('采购看得到应付但不能付款,也看不到费用和利润;业务员都看不到', async () => {
    const [buyer, sales] = [await ctx.as('PURCHASE'), await ctx.as('SALES')];
    const seen = (await buyer.get('/finance/payables?status=ALL&pageSize=100')).body.items;
    expect(seen.length).toBeGreaterThan(0);
    expect(seen.every((r: Json) => r.kind === 'PURCHASE')).toBe(true);
    expect((await pay({ id: null }, [{ expenseId: randomUUID(), amount: '1' }], { payeeName: 'x' }, buyer)).status).toBe(403);
    for (const path of ['/finance/expenses', '/finance/order-profit', '/finance/period']) expect((await buyer.get(path)).status).toBe(403);
    for (const path of ['/finance/payables', '/finance/payments', '/finance/expenses', '/finance/order-profit']) expect((await sales.get(path)).status).toBe(403);
  });
});
