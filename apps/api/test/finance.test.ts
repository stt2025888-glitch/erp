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

describe('收付款计划和账龄', () => {
  const plan = async (query = '', client = finance) => (await ok(client.get(`/finance/plan?pageSize=100${query}`))) as Json;

  it('定金、到期的和还没到货的分开列,加起来等于订单没付的;按今天的汇率折成本位币', async () => {
    const vendor = await ctx.boss.make('suppliers', supplier({ currencyCode: 'USD' }));
    const before = (await plan()).slots;
    const po = await bought(vendor, '100', '10', '0', { currencyCode: 'USD' });
    const rows = async () => (await plan(`&q=${po.code}`)).items.map((r: Json) => [r.side, r.kind, r.date, r.amount, r.slot]);
    expect(await rows()).toEqual([['OUT', 'DEPOSIT', today, '300', '0'], ['OUT', 'EXPECTED', '2099-01-31', '700', 'MORE']]);
    const after = (await plan()).slots;
    const change = (key: string, field: string) => Number(after.find((s: Json) => s.key === key)[field]) - Number(before.find((s: Json) => s.key === key)[field]);
    expect([change('0', 'spendBase'), change('0', 'net'), change('MORE', 'spendExpected'), change('MORE', 'running')]).toEqual([2100, -2100, 4900, -7000]);
    expect(after).toHaveLength(10);

    await ok(pay(vendor, [{ purchaseOrderId: po.id, amount: '300' }], { currencyCode: 'USD' }));
    await ok(ctx.boss.post(`/purchase/receiving/${po.id}/receive`, { id: randomUUID(), date: today, lines: [{ lineId: po.lines[0].id, locationId: shelf, quantity: '60' }] }));
    const due = new Date(Date.now() + 30 * 86_400_000).toISOString().slice(0, 10);
    expect(await rows()).toEqual([['OUT', 'DUE', due, '300', expect.stringMatching(/^[3-5]$/)], ['OUT', 'EXPECTED', '2099-01-31', '400', 'MORE']]);
    const aging = (await ok(finance.get('/finance/aging'))).items.find((r: Json) => r.partyId === vendor.id);
    expect(aging).toMatchObject({ currencyCode: 'USD', parts: ['300', '0', '0', '0', '0'], total: '300', overdue: '0' });
    // 结束采购以后,没到的货不再要付
    const now = (await ctx.boss.get(`/purchase/orders/${po.id}`)).body;
    await ok(ctx.boss.post(`/purchase/orders/${po.id}/status`, { version: now.version, action: 'COMPLETE', note: '不要了' }));
    expect(await rows()).toEqual([['OUT', 'DUE', due, '300', expect.anything()]]);
  });

  it('过期的费用按天数分段;没有权限的人看不到', async () => {
    const day = (n: number) => new Date(Date.now() - n * 86_400_000).toISOString().slice(0, 10);
    const name = `货代 ${randomUUID()}`;
    for (const [n, amount] of [[0, '1'], [1, '2'], [30, '4'], [31, '8'], [60, '16'], [61, '32'], [90, '64'], [91, '128']] as const) {
      await ok(expense({ date: day(n), payeeName: name, amount }));
    }
    const row = async (client: Client) => (await ok(client.get('/finance/aging'))).items.find((r: Json) => r.party === name);
    expect(await row(finance)).toMatchObject({ partyId: null, parts: ['1', '6', '24', '96', '128'], total: '255', overdue: '254', oldest: day(91) });
    expect(await row(await ctx.as('PURCHASE'))).toBeUndefined(); // 采购看不到费用
    for (const role of ['SALES', 'PURCHASE', 'WAREHOUSE']) expect((await (await ctx.as(role)).get('/finance/plan')).status).toBe(403);
    expect((await (await ctx.as('SALES')).get('/finance/aging')).status).toBe(403);
    // 业务员看自己客户的账龄,看不到别人的
    expect(await ok((await ctx.as('SALES')).get('/sales-receipts/aging'))).toMatchObject({ items: [] });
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
    // 合计里还有没算到订单上的付款汇兑,所以汇兑按客户比
    const { total, customers } = (await finance.get('/finance/overview')).body;
    const all = (await finance.get('/finance/order-profit')).body.totals;
    expect([total.revenue, customers.find((c: Json) => c.id === buyer.id).profit]).toEqual([all.revenue, '351']);
    await ok(finance.post(`/sales-receipts/refunds/${refund.id}/void`, { version: 1, reason: '录错' }));
    expect(await profit()).toMatchObject({ expense: '35', exchange: '22' });
  });

  it('付外币时的汇率差额:为订单买的按金额比例算给订单,其余只进经营概况;作废就没有了', async () => {
    const buyer = await ctx.boss.make('customers', customer(meId, { currencyCode: 'USD', tradeTerm: 'FOB', paymentTermId: term.id }));
    const [p, spare] = [await ctx.boss.make('products', product()), await ctx.boss.make('products', product())];
    const [orderId, lineId, poId] = [randomUUID(), randomUUID(), randomUUID()];
    await ok(ctx.boss.post('/sales/orders', { id: orderId, customerId: buyer.id, date: today, currencyCode: 'USD', tradeTerm: 'FOB', paymentTermId: term.id, deliveryDate: today, lines: [{ id: lineId, productId: p.id, quantity: '10', unitPrice: '10' }] }));
    await ok(ctx.boss.post(`/sales/orders/${orderId}/status`, { version: 1, action: 'SUBMIT' }));
    const vendor = await ctx.boss.make('suppliers', supplier({ currencyCode: 'USD' }));
    await ok(
      ctx.boss.post('/purchase/orders', {
        id: poId, date: today, supplierId: vendor.id, currencyCode: 'USD', paymentTermId: term.id, deliveryDate: '2099-01-01',
        lines: [{ id: randomUUID(), productId: p.id, quantity: '10', unitPrice: '6', salesLineId: lineId }, { id: randomUUID(), productId: spare.id, quantity: '10', unitPrice: '4' }],
      }),
    );
    await ok(ctx.boss.post(`/purchase/orders/${poId}/status`, { version: 1, action: 'SUBMIT' }));
    const fee = await ok(expense({ type: 'COMMISSION', supplierId: vendor.id, payeeName: vendor.name, currencyCode: 'USD', amount: '10', orderId }));
    const profit = async () => (await finance.get(`/finance/order-profit?customerId=${buyer.id}`)).body.items[0];
    const exchange = async () => {
      const { total, customers } = (await finance.get('/finance/overview')).body;
      return [Number(total.exchange), customers.find((c: Json) => c.id === buyer.id)?.profit];
    };
    const [before] = await exchange();
    expect(await profit()).toMatchObject({ expense: '70', exchange: '0', profit: '-70' });
    // 入账都是 7。付 50 时 7.2:50 × −0.2 = −10,六成算给订单;付 20 时 6.9:采购 +1,费用 10 × 0.1 = +1
    await ok(pay(vendor, [{ purchaseOrderId: poId, amount: '50' }], { currencyCode: 'USD', rate: '7.2' }));
    const second = await ok(pay(vendor, [{ purchaseOrderId: poId, amount: '10' }, { expenseId: fee.id, amount: '10' }], { currencyCode: 'USD', rate: '6.9' }));
    expect(await profit()).toMatchObject({ expense: '70', exchange: '-4.4', profit: '-74.4' }); // −6 + 0.6 + 1
    const [after, own] = await exchange();
    expect([(after! - before!).toFixed(2), own]).toEqual(['-8.00', '-74.4']); // 备库存那四成 −4 + 0.4 也在合计里
    await ok(finance.post(`/finance/payments/${second.id}/void`, { version: 1, reason: '录错' }));
    expect(await profit()).toMatchObject({ exchange: '-6' });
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

  it('供应商对账单:从期初接着算到期末,期末和应付对得上;同一期冲回的不列', async () => {
    const vendor = await ctx.boss.make('suppliers', supplier());
    // 每次收货都有小数,加起来不能差一分
    const po = await bought(vendor, '20', '0.333', '5', { date: ago(40) });
    const receive = (quantity: string, date: string, id = randomUUID()) =>
      ok(ctx.boss.post(`/purchase/receiving/${po.id}/receive`, { id, date, lines: [{ lineId: po.lines[0].id, locationId: shelf, quantity }] }));
    await receive('5', ago(30));
    const [wrong, undone] = [randomUUID(), randomUUID()];
    await receive('2', ago(2), wrong);
    await ok(ctx.boss.post(`/purchase/receiving/${po.id}/reverse/${wrong}`, { id: undone, date: ago(1), reason: '录错' }));
    await ok(pay(vendor, [{ purchaseOrderId: po.id, amount: '0.5' }], { date: ago(20) }));
    const cost = await ok(expense({ supplierId: vendor.id, payeeName: vendor.name, amount: '8', date: ago(3) }));
    await ok(pay(vendor, [{ purchaseOrderId: po.id, amount: '1.5' }, { expenseId: cost.id, amount: '5' }]));
    const read = async (who: Client, from: string, to: string) => ok(who.get(`/finance/statement/${vendor.id}?from=${from}&to=${to}`));

    const whole = (await read(finance, ago(10), today)).accounts[0];
    expect(whole).toMatchObject({ currencyCode: 'CNY', opening: '1.17', payable: '9.66', paid: '6.5', closing: '4.33' });
    expect(whole.rows.map((r: Json) => [r.kind, r.amount, r.balance])).toEqual([
      ['EXPENSE', '8', '9.17'],
      ['GOODS', '1.66', '10.83'],
      ['PAYMENT', '-6.5', '4.33'],
    ]);
    const open = (await ok(finance.get(`/finance/payables?status=ALL&supplierId=${vendor.id}`))).items;
    expect(open.reduce((s: number, r: Json) => s + Math.round((Number(r.received) - Number(r.paid)) * 100), 0)).toBe(433);
    // 隔了一期才冲回的列成更正
    expect((await read(finance, ago(1), ago(1))).accounts[0].rows).toMatchObject([{ kind: 'CORRECTION' }]);

    const buyer = await ctx.as('PURCHASE');
    expect(await read(buyer, ago(10), today)).toMatchObject({ withExpenses: false, accounts: [{ opening: '1.17', payable: '1.66', paid: '1.5', closing: '1.33' }] });
    expect((await (await ctx.as('SALES')).get(`/finance/statement/${vendor.id}?from=${today}&to=${today}`)).status).toBe(403);
    expect(await failed(finance.get(`/finance/statement/${vendor.id}?from=${today}&to=${ago(1)}`))).toEqual({ path: 'to', code: 'beforeDate' });
  });

  it('资金流水:收付款按账户里实际进出的钱列出来,作废的不算', async () => {
    const bank = await ctx.boss.make('bank-accounts', { code: 'CASH-1', bankName: '流水测试银行', accountName: '公司', accountNo: '1', currencyCode: 'CNY' });
    const vendor = await ctx.boss.make('suppliers', supplier());
    const po = await bought(vendor, '10', '10', '10');
    await ok(pay(vendor, [{ purchaseOrderId: po.id, amount: '60' }], { bankAccountId: bank.id, bankFee: '2.5', reference: 'CASH-OUT' }));
    const wrong = await ok(pay(vendor, [{ purchaseOrderId: po.id, amount: '1' }], { bankAccountId: bank.id }));
    await ok(finance.post(`/finance/payments/${wrong.id}/void`, { version: 1, reason: '录错' }));
    const c = await ctx.boss.make('customers', customer(meId, { currencyCode: 'CNY', contacts: [], addresses: [] }));
    const id = randomUUID();
    await ok(ctx.boss.post('/sales/orders', {
      id, customerId: c.id, date: today, currencyCode: 'CNY', tradeTerm: 'FOB', paymentTermId: term.id, deliveryDate: '2099-01-01',
      lines: [{ id: randomUUID(), productId: po.product.id, quantity: '10', unitPrice: '20' }],
    }));
    let order = await ok(ctx.boss.post(`/sales/orders/${id}/status`, { version: 1, action: 'SUBMIT' }));
    if (order.status === 'PENDING') order = await ok(ctx.boss.post(`/sales/orders/${id}/status`, { version: order.version, action: 'APPROVE' }));
    const money = (extra: Json) => ({ id: randomUUID(), documentId: id, date: today, bankAccountId: bank.id, ...extra });
    await ok(finance.post('/sales-receipts', money({ amount: '100', bankFee: '3', reference: 'CASH-IN' })));
    await ok(finance.post('/sales-receipts/refunds', money({ amount: '20', bankFee: '1', reason: '多收' })));

    const all = await ok(finance.get(`/finance/cash?accountId=${bank.id}`));
    expect(all.items.map((r: Json) => [r.kind, r.amount]).sort()).toEqual([['PAYMENT', '-62.5'], ['RECEIPT', '97'], ['REFUND', '-21']]);
    expect(all.totals).toEqual([{ currencyCode: 'CNY', income: '97', spent: '83.5', net: '13.5' }]);
    expect((await ok(finance.get(`/finance/cash?accountId=${bank.id}&status=OUT&q=cash-out`))).items).toMatchObject([{ party: vendor.name, bankFee: '2.5', bank: expect.stringContaining('CASH-1') }]);
    expect((await ok(finance.get(`/finance/cash?accountId=${bank.id}&to=${ago(1)}`))).total).toBe(0);
    expect((await ok(finance.get('/finance/cash?accountId=NONE'))).items.every((r: Json) => r.bank === '')).toBe(true);
    // 采购能看付款,但不能看客户的收款
    for (const role of ['PURCHASE', 'SALES', 'SHIPPING']) expect((await (await ctx.as(role)).get('/finance/cash')).status).toBe(403);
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

describe('附件和导出', () => {
  it('采购单、付款和费用能放附件;看得到单据才能看,作废后不能再加', async () => {
    const vendor = await ctx.boss.make('suppliers', supplier());
    const po = await bought(vendor, '10', '10', '10');
    const paid = await ok(pay(vendor, [{ purchaseOrderId: po.id, amount: '100' }]));
    const cost = await ok(expense({}));
    const [buyer, keeper, sales] = [await ctx.as('PURCHASE'), await ctx.as('WAREHOUSE'), await ctx.as('SALES')];
    const send = (who: Client, at: string, id = randomUUID()) => who.raw(`/sales-files/${at}?${new URLSearchParams({ id, name: '水单.pdf' })}`, Buffer.from('%PDF-1.4 test'));
    const [onPo, onPay, onCost] = [`purchase-orders/${po.id}`, `payments/${paid.id}`, `expenses/${cost.id}`];
    const id = randomUUID();
    // 重复提交只存一份
    expect((await Promise.all([send(finance, onPay, id), send(finance, onPay, id)])).map((r) => r.status)).toEqual([201, 201]);
    expect((await finance.get(`/sales-files/${onPay}`)).body).toMatchObject([{ id, name: '水单.pdf', mime: 'application/pdf' }]);
    expect((await finance.get(`/sales-files/${onPay}/${id}`)).status).toBe(200);
    expect([(await send(buyer, onPo)).status, (await send(finance, onCost)).status]).toEqual([201, 201]);
    // 财务只能看采购单,采购只能看付款,仓库和业务员都看不到
    expect([(await finance.get(`/sales-files/${onPo}`)).status, (await send(finance, onPo)).status]).toEqual([200, 403]);
    expect([(await buyer.get(`/sales-files/${onPay}/${id}`)).status, (await send(buyer, onPay)).status]).toEqual([200, 403]);
    for (const who of [keeper, sales]) for (const at of [onPo, onPay, onCost]) expect((await who.get(`/sales-files/${at}`)).status).toBe(403);
    // 换一种单据的网址拿不到
    expect((await finance.get(`/sales-files/expenses/${cost.id}/${id}`)).status).toBe(404);
    expect((await finance.get(`/sales-files/expenses/${paid.id}`)).status).toBe(404);
    await expect(ctx.db.operationFile.delete({ where: { id } })).rejects.toThrow(/locked/);
    await expect(ctx.db.operationFile.update({ where: { id }, data: { expenseId: cost.id } })).rejects.toThrow();
    await ok(finance.post(`/sales-files/${onPay}/${id}/remove`, {}));
    expect((await finance.get(`/sales-files/${onPay}`)).body).toEqual([]);
    expect(((await finance.get(`/finance/payments/${paid.id}/history`)).body as unknown as Json[]).map((h) => h.action)).toEqual(['FILE_REMOVE', 'FILE_ADD', 'CREATE']);
    await ok(finance.post(`/finance/payments/${paid.id}/void`, { version: paid.version, reason: '付错了' }));
    expect(await failed(send(finance, onPay))).toBe('salesStatus');
  });

  it('列表按筛选条件全部导出,不分页;要有导出权限和查看权限,没有成本权限的看不到成本', async () => {
    const vendor = await ctx.boss.make('suppliers', supplier());
    const codes = [];
    for (let i = 0; i < 3; i++) codes.push((await bought(vendor, '1', '10', '1')).code);
    const run = (who: Client, name: string, query: Json = {}) => who.post(`/exports/${name}`, { query });
    const buyer = await ctx.as('PURCHASE');
    expect((await run(buyer, 'purchase-orders')).status).toBe(403);
    const role = { id: randomUUID(), code: 'EXPORTER', nameZh: '导出', nameEn: 'Export', permissions: ['data.export'] };
    await ok(ctx.boss.post('/roles', role));
    await ctx.db.userRole.create({ data: { userId: buyer.userId, roleId: role.id } });
    const query = { supplierId: vendor.id, page: '2', pageSize: '1' };
    expect((await ok(run(buyer, 'purchase-orders', query))).items.map((p: Json) => p.code).sort()).toEqual(codes.sort());
    expect((await ok(run(buyer, 'payables', { ...query, status: 'ALL' }))).items).toHaveLength(3);
    const stock = (await ok(run(buyer, 'stock', { pageSize: '1' }))).items;
    expect(stock.length).toBeGreaterThan(2);
    expect(JSON.stringify(stock)).not.toMatch(/averageCost|"value"/);
    expect((await ok(run(ctx.boss, 'stock'))).items[0]).toHaveProperty('averageCost');
    for (const name of ['expenses', 'shipments', 'order-profit', 'cash-flow']) expect((await run(buyer, name)).status).toBe(403);
    for (const name of ['payments', 'expenses', 'shipments', 'order-profit', 'cash-flow']) expect((await run(ctx.boss, name)).status).toBe(200);
    const log = (await ctx.boss.get('/audit?entity=order-profit')).body.items[0];
    expect(log).toMatchObject({ action: 'EXPORT', entityId: 'export' });
  });
});

describe('付款申请', () => {
  const request = (client: Client, lines: [string, string][], extra: Json = {}) => client.post('/finance/requests', { id: randomUUID(), date: today, lines: lines.map(([targetId, amount]) => ({ targetId, amount })), ...extra });
  const review = (client: Client, r: Json, action: string, reason = '') => client.post(`/finance/requests/${r.id}/status`, { version: r.version, action, reason });

  it('采购申请,老板批准,财务按它付款;付款作废后申请变回等付款', async () => {
    const buyer = await ctx.as('PURCHASE');
    const vendor = await ctx.boss.make('suppliers', supplier({ bankAccounts: [{ id: randomUUID(), currencyCode: 'CNY', accountName: '某厂', accountNo: '123', bankName: '示例银行' }] }));
    const [a, b] = [await bought(vendor, '100', '10', '60'), await bought(vendor, '10', '10', '0')];
    const targets = async (q: string) => (await ok(buyer.get(`/finance/requests/targets?q=${q}`))) as Json[];
    // 收了 600 的货;另一张还没到货,先要 30% 定金
    expect((await targets(a.code))[0]).toMatchObject({ left: '1000', suggested: '600', accounts: [{ accountNo: '123' }] });
    expect((await targets(b.code))[0]).toMatchObject({ left: '100', suggested: '30' });

    const input = { id: randomUUID(), date: today, remark: '月底前付', lines: [{ targetId: a.id, amount: '600' }, { targetId: b.id, amount: '30' }] };
    const sent = await Promise.all([buyer.post('/finance/requests', input), buyer.post('/finance/requests', input)]);
    expect(new Set(sent.map((r) => r.body.code)).size).toBe(1);
    let r = sent[0]!.body;
    expect(r).toMatchObject({ status: 'PENDING', amount: '630', payeeName: vendor.name });
    expect(await failed(request(buyer, [[a.id, '400.01']]))).toEqual({ path: 'lines.0.amount', code: 'overRequested' });
    expect((await payableOf(a.code)).requests).toEqual([{ id: r.id, code: r.code, status: 'PENDING', amount: '600' }]);

    const lines = [{ purchaseOrderId: a.id, amount: '600' }, { purchaseOrderId: b.id, amount: '30' }];
    expect(await failed(pay(vendor, lines, { requestId: r.id }))).toBe('requestNotApproved');
    expect(await failed(review(buyer, r, 'APPROVE'))).toBe('forbidden');
    expect(await failed(review(finance, r, 'APPROVE'))).toBe('forbidden');
    expect(await failed(review(ctx.boss, r, 'REJECT'))).toEqual({ path: 'reason', code: 'required' });
    expect((await Promise.all([review(ctx.boss, r, 'APPROVE'), review(ctx.boss, r, 'REJECT', '不付')])).map((x) => x.status).sort()).toEqual([200, 409]);
    r = await ok(buyer.get(`/finance/requests/${r.id}`));
    if (r.status === 'REJECTED') r = await ok(review(ctx.boss, await ok(buyer.post('/finance/requests', { ...input, id: randomUUID() })), 'APPROVE'));
    // 不能多付,也不能付别的单
    expect(await failed(pay(vendor, [{ purchaseOrderId: a.id, amount: '601' }], { requestId: r.id }))).toEqual({ path: 'lines.0.amount', code: 'overRequest' });
    const paid = await ok(pay(vendor, lines, { requestId: r.id }));
    r = await ok(buyer.get(`/finance/requests/${r.id}`));
    expect(r).toMatchObject({ status: 'PAID', payment: { code: paid.code } });
    expect(await failed(pay(vendor, [{ purchaseOrderId: a.id, amount: '1' }], { requestId: r.id }))).toBe('requestNotApproved');
    await ok(finance.post(`/finance/payments/${paid.id}/void`, { version: 1, reason: '付错账户' }));
    r = await ok(buyer.get(`/finance/requests/${r.id}`));
    expect(r).toMatchObject({ status: 'APPROVED', payment: null });
    await ok(review(buyer, r, 'VOID', '供应商改了金额'));
    await expect(ctx.db.paymentRequest.update({ where: { id: r.id }, data: { status: 'PENDING' } })).rejects.toThrow('record is locked');
  });

  it('一次只能申请付给一家;两个人同时申请不会超过总额;只看得到自己的申请和有权限看的单据', async () => {
    await ok(ctx.boss.post('/roles', { id: randomUUID(), code: 'CLERK', nameZh: '跑腿', nameEn: 'Clerk', permissions: ['payment.request', 'expense.view'] }));
    const [buyer, clerk] = [await ctx.as('PURCHASE'), await ctx.as('CLERK')];
    const [one, two] = [await ctx.boss.make('suppliers', supplier()), await ctx.boss.make('suppliers', supplier())];
    const [a, b] = [await bought(one, '10', '10', '10'), await bought(two, '10', '10', '10')];
    const e = await ok(expense({ payeeName: '顺达货代', amount: '80' }));
    expect(await failed(request(buyer, [[a.id, '100'], [b.id, '100']]))).toEqual({ path: 'lines.1.targetId', code: 'paymentTarget' });
    const both = await Promise.all([request(buyer, [[a.id, '60']]), request(ctx.boss, [[a.id, '60']])]);
    expect(both.map((x) => x.status).sort()).toEqual([201, 422]);
    // 看得到费用,看不到采购单
    expect(await failed(request(clerk, [[b.id, '10']]))).toEqual({ path: 'lines.0.targetId', code: 'reference' });
    const mine = await ok(request(clerk, [[e.id, '80']]));
    expect((await ok(clerk.get('/finance/requests'))).items.map((x: Json) => x.code)).toEqual([mine.code]);
    expect((await clerk.get(`/finance/requests/${both.find((x) => x.status === 201)!.body.id}`)).status).toBe(404);
    expect((await ok(finance.get('/finance/requests'))).items.map((x: Json) => x.code)).toContain(mine.code);
    expect((await (await ctx.as('SALES')).get('/finance/requests')).status).toBe(403);
  });
});

describe('月结检查', () => {
  it('列出没做完的事,做完就不见;只有能锁账的人看得到', async () => {
    const check = async () => Object.fromEntries((await ok(finance.get(`/finance/month-check?month=${today.slice(0, 7)}`))).items.map((i: Json) => [i.key, i]));
    const before = await check();
    const vendor = await ctx.boss.make('suppliers', supplier());
    const po = await bought(vendor, '10', '10', '10', { currencyCode: 'CNY' });
    const r = await ok(ctx.boss.post('/finance/requests', { id: randomUUID(), date: today, lines: [{ targetId: po.id, amount: '100' }] }));
    await ok(ctx.boss.post(`/finance/requests/${r.id}/status`, { version: 1, action: 'APPROVE' }));
    const free = await ctx.boss.make('products', product());
    await ok(ctx.boss.post('/stock/documents', { id: randomUUID(), kind: 'IN', date: today, remark: '赠品', lines: [{ productId: free.id, locationId: shelf, quantity: '5', unitCost: '0' }] }));
    const after = await check();
    expect(after.requests.count).toBe(before.requests.count + 1);
    expect(after.costs.samples).toContainEqual({ id: free.id, code: free.code });
    expect(JSON.stringify(after)).not.toContain(vendor.name);
    await ok(pay(vendor, [{ purchaseOrderId: po.id, amount: '100' }], { requestId: r.id }));
    expect((await check()).requests.count).toBe(before.requests.count);
    expect((await (await ctx.as('PURCHASE')).get(`/finance/month-check?month=${today.slice(0, 7)}`)).status).toBe(403);
  });
});
