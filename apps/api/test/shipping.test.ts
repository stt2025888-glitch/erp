import { randomUUID } from 'node:crypto';
import { beforeAll, describe, expect, it } from 'vitest';
import { customer, product, useApp, type Client, type Json } from './helpers.js';

const ctx = useApp();
const today = new Date().toISOString().slice(0, 10);
let clerk: Client;
let keeper: Client;
let shelf: string;
let term: string;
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
const buyerOf = (extra: Json = {}) => ctx.boss.make('customers', customer(meId, { currencyCode: 'USD', tradeTerm: 'FOB', paymentTermId: term, ...extra }));
const orderFor = async (customerId: string, lines: Json[], extra: Json = {}) => {
  const id = randomUUID();
  await ok(
    ctx.boss.post('/sales/orders', {
      id, customerId, date: today, currencyCode: 'USD', tradeTerm: 'FOB', paymentTermId: term, deliveryDate: today,
      lines: lines.map((l) => ({ id: randomUUID(), unitPrice: '10', ...l })), ...extra,
    }),
  );
  return ok(ctx.boss.post(`/sales/orders/${id}/status`, { version: 1, action: 'SUBMIT' }));
};
const stockIn = (productId: string, quantity: string, extra: Json = {}) =>
  ok(ctx.boss.post('/stock/documents', { id: randomUUID(), kind: 'IN', date: today, remark: '期初', lines: [{ productId, locationId: shelf, quantity, unitCost: '30', ...extra }] }));
const draft = (order: Json, lines: Json[], extra: Json = {}): Json => ({
  id: randomUUID(), date: today, customerId: order.customerId, currencyCode: 'USD', tradeTerm: 'FOB',
  lines: lines.map((l) => ({ id: randomUUID(), salesLineId: order.lines[0].id, ...l })), ...extra,
});
const step = async (id: string, action: string, note = '', client = clerk) => {
  const { version } = (await ctx.boss.get(`/shipments/${id}`)).body;
  return client.post(`/shipments/${id}/status`, { version, action, note });
};
const ready = async (order: Json, lines: Json[], extra: Json = {}) => {
  const input = draft(order, lines, extra);
  await ok(clerk.post('/shipments', input));
  return ok(step(input.id, 'READY'));
};
const ship = (s: Json, lines: Json[], extra: Json = {}) =>
  keeper.post(`/deliveries/${s.id}/ship`, { id: randomUUID(), date: today, lines: lines.map((l) => ({ lineId: s.lines[0].id, locationId: shelf, ...l })), ...extra });
const reserve = (order: Json, quantity: string) => ctx.boss.post('/stock/reservations', { salesLineId: order.lines[0].id, quantity });
const stockOf = async (id: string) => (await ctx.boss.get(`/stock/products/${id}`)).body;

beforeAll(async () => {
  [clerk, keeper] = [await ctx.as('SHIPPING'), await ctx.as('WAREHOUSE')];
  meId = (await ctx.boss.get('/auth/me')).body.id;
  const w = await ctx.boss.make('warehouses', { code: 'WH1', nameZh: '主仓' });
  shelf = (await ctx.boss.make('locations', { warehouseId: w.id, code: 'A-01' })).id;
  term = (await ctx.boss.get('/lookups')).body.paymentTerms[0].id;
  await ctx.boss.make('exchange-rates', { currencyCode: 'USD', date: today, rate: '7' });
});

describe('发货单', () => {
  it('合并两张订单,价格抄自订单,重复提交只建立一张', async () => {
    const [p, c] = [await ctx.boss.make('products', product()), await buyerOf()];
    const [a, b] = [await orderFor(c.id, [{ productId: p.id, quantity: '10' }]), await orderFor(c.id, [{ productId: p.id, quantity: '5', unitPrice: '9.5' }])];
    const input = draft(a, [{ quantity: '4' }, { quantity: '5', salesLineId: b.lines[0].id }], {
      charges: [{ id: randomUUID(), name: 'Freight', amount: '20' }], discount: '7.5',
    });
    const sent = await Promise.all([1, 2, 3].map(() => clerk.post('/shipments', input)));
    expect(new Set(sent.map((r) => r.body.code)).size).toBe(1);
    expect(sent[0]!.body).toMatchObject({ goodsAmount: '87.5', total: '100', baseTotal: '700', status: 'DRAFT' });
    expect(sent[0]!.body.lines.map((l: Json) => [l.orderCode, l.unitPrice])).toEqual([[a.code, '10'], [b.code, '9.5']]);
    // 别的客户的订单混不进来
    const other = await orderFor((await buyerOf()).id, [{ productId: p.id, quantity: '1' }]);
    expect(await failed(clerk.post('/shipments', draft(a, [{ quantity: '1', salesLineId: other.lines[0].id }])))).toEqual({ path: 'lines.0.salesLineId', code: 'reference' });
    expect(await failed(clerk.post('/shipments', draft(a, [{ quantity: '1' }, { quantity: '1' }])))).toEqual({ path: 'lines', code: 'shipmentLineTwice' });
    const both = await Promise.all(['甲', '乙'].map((remark) => clerk.patch(`/shipments/${input.id}`, { version: 1, remark })));
    expect(both.map((r) => r.status).sort()).toEqual([200, 409]);
  });

  it('不能超过订单数量加溢短装,已经通知仓库的也算', async () => {
    const [p, c] = [await ctx.boss.make('products', product()), await buyerOf()];
    const order = await orderFor(c.id, [{ productId: p.id, quantity: '100' }], { tolerancePercent: '5' });
    expect(await failed(clerk.post('/shipments', draft(order, [{ quantity: '106' }])))).toEqual({ path: 'lines.0.quantity', code: 'overShipped' });
    await ready(order, [{ quantity: '60' }]);
    const open = (await clerk.get(`/shipments/options/lines?customerId=${c.id}&currencyCode=USD`)).body;
    expect(open[0].lines[0]).toMatchObject({ left: '40', most: '45' });
    expect(await failed(clerk.post('/shipments', draft(order, [{ quantity: '46' }])))).toEqual({ path: 'lines.0.quantity', code: 'overShipped' });
    // 两张草稿同时通知仓库,只有一张能成
    const two = [draft(order, [{ quantity: '45' }]), draft(order, [{ quantity: '45' }])];
    for (const d of two) await ok(clerk.post('/shipments', d));
    const results = await Promise.all(two.map((d) => clerk.post(`/shipments/${d.id}/status`, { version: 1, action: 'READY' })));
    expect(results.map((r) => r.status).sort()).toEqual([200, 422]);
  });

  it('船务资料出货后还能补,内容不能改', async () => {
    const [p, c] = [await ctx.boss.make('products', product()), await buyerOf()];
    const order = await orderFor(c.id, [{ productId: p.id, quantity: '1' }]);
    const s = await ready(order, [{ quantity: '1' }]);
    const patch = async (body: Json) => clerk.patch(`/shipments/${s.id}/logistics`, { version: (await clerk.get(`/shipments/${s.id}`)).body.version, ...body });
    expect(await failed(patch({ docsReleasedOn: today }))).toEqual({ path: 'docsReleasedOn', code: 'notShipped' });
    expect(await failed(patch({ etd: '2027-02-02', eta: '2027-02-01' }))).toEqual({ path: 'eta', code: 'beforeEtd' });
    await stockIn(p.id, '1');
    await ok(ship(s, [{ quantity: '1' }]));
    expect(await ok(patch({ blNo: 'BL-1', docsReleasedOn: today }))).toMatchObject({ blNo: 'BL-1', docsReleasedOn: today, status: 'SHIPPED' });
    expect(await failed(clerk.patch(`/shipments/${s.id}`, { version: s.version + 2, remark: 'x' }))).toBe('salesStatus');
    await expect(ctx.db.shipment.update({ where: { id: s.id }, data: { total: 1 } })).rejects.toThrow(/locked/);
    await expect(ctx.db.shipmentLine.updateMany({ where: { shipmentId: s.id }, data: { quantity: 2 } })).rejects.toThrow(/locked/);
  });
});

describe('仓库出库', () => {
  it('出库扣库存、用掉预留;同一次出库重复提交只扣一次', async () => {
    const [p, c] = [await ctx.boss.make('products', product()), await buyerOf()];
    const order = await orderFor(c.id, [{ productId: p.id, quantity: '10' }]);
    await stockIn(p.id, '10');
    await ok(reserve(order, '10'));
    const s = await ready(order, [{ quantity: '4' }]);
    expect(await failed(ship(s, [{ quantity: '3' }]))).toEqual({ path: 'lines.0.quantity', code: 'pickMismatch' });
    const body = { id: randomUUID(), date: today, lines: [{ lineId: s.lines[0].id, locationId: shelf, quantity: '4' }] };
    const sent = await Promise.all([1, 2].map(() => keeper.post(`/deliveries/${s.id}/ship`, body)));
    expect(sent.map((r) => r.status)).toEqual([201, 201]);
    expect(await stockOf(p.id)).toMatchObject({ usable: '6', reserved: '6', value: '180.00' });
    const progress = (await ctx.boss.get(`/stock/orders/${order.id}`)).body;
    expect(progress.lines?.[0] ?? progress[0]).toMatchObject({ shipped: '4', remaining: '6', reserved: '6' });
  });

  it('留给别的订单的货不能拿;库存不够不能出', async () => {
    const [p, c] = [await ctx.boss.make('products', product()), await buyerOf()];
    const [mine, other] = [await orderFor(c.id, [{ productId: p.id, quantity: '5' }]), await orderFor(c.id, [{ productId: p.id, quantity: '5' }])];
    await stockIn(p.id, '6');
    await ok(reserve(other, '5'));
    const s = await ready(mine, [{ quantity: '5' }]);
    expect(await failed(ship(s, [{ quantity: '5' }]))).toEqual({ path: 'lines.0.quantity', code: 'stockReserved' });
    await stockIn(p.id, '4');
    await ok(ship(s, [{ quantity: '5' }]));
    expect(await stockOf(p.id)).toMatchObject({ usable: '5', reserved: '5' });
  });

  it('冲回后货回到原位并重新留给订单,可以再出', async () => {
    const [p, c] = [await ctx.boss.make('products', product()), await buyerOf()];
    const order = await orderFor(c.id, [{ productId: p.id, quantity: '3' }]);
    await stockIn(p.id, '3');
    const s = await ready(order, [{ quantity: '3' }]);
    await ok(ship(s, [{ quantity: '3' }]));
    const back = { id: randomUUID(), date: today, reason: '柜子没订到' };
    expect((await ok(keeper.post(`/deliveries/${s.id}/reverse`, back))).status).toBe('READY');
    expect(await stockOf(p.id)).toMatchObject({ usable: '3', reserved: '3', value: '90.00' });
    expect((await ok(ship(s, [{ quantity: '3' }]))).status).toBe('SHIPPED');
    expect(await stockOf(p.id)).toMatchObject({ usable: '0', value: '0.00' });
  });

  it('序列号一个一个出', async () => {
    const [p, c] = [await ctx.boss.make('products', product({ trackSerial: true })), await buyerOf()];
    const order = await orderFor(c.id, [{ productId: p.id, quantity: '2' }]);
    await stockIn(p.id, '3', { quantity: null, serials: ['S1', 'S2', 'S3'] });
    const s = await ready(order, [{ quantity: '2' }]);
    expect(await failed(ship(s, [{ serials: ['S1'] }]))).toEqual({ path: 'lines.0.serials', code: 'pickMismatch' });
    expect(await failed(ship(s, [{ serials: ['S1', 'S9'] }]))).toEqual({ path: 'lines.0.serials', code: 'serialNotHere' });
    await ok(ship(s, [{ serials: ['S1', 'S3'] }]));
  });
});

describe('订单和权限', () => {
  it('出过货的订单不能作废,出过的行不能改价格或减到以下', async () => {
    const [p, c] = [await ctx.boss.make('products', product()), await buyerOf()];
    const order = await orderFor(c.id, [{ productId: p.id, quantity: '10' }]);
    await stockIn(p.id, '10');
    const s = await ready(order, [{ quantity: '4' }]);
    const change = async (line: Json) => {
      const now = (await ctx.boss.get(`/sales/orders/${order.id}`)).body;
      return ctx.boss.post(`/sales/orders/${order.id}/change`, { id: randomUUID(), version: now.version, reason: '改', lines: [{ ...now.lines[0], ...line }] });
    };
    expect(await failed(change({ unitPrice: '11' }))).toEqual({ path: 'lines.0.unitPrice', code: 'lineShipped' });
    await ok(ship(s, [{ quantity: '4' }]));
    expect(await failed(change({ quantity: '3' }))).toEqual({ path: 'lines.0.quantity', code: 'lineShipped' });
    await ok(change({ quantity: '4' }));
    const { version } = (await ctx.boss.get(`/sales/orders/${order.id}`)).body;
    expect(await failed(ctx.boss.post(`/sales/orders/${order.id}/status`, { version, action: 'VOID', note: '不要了' }))).toBe('orderShipped');
  });

  it('货出够了就不再提醒交期,改列在“货已出完”;短装以内也算出够,冲回后又提醒', async () => {
    const [p, c] = [await ctx.boss.make('products', product()), await buyerOf()];
    const order = await orderFor(c.id, [{ productId: p.id, quantity: '100' }], { tolerancePercent: '5' });
    await stockIn(p.id, '100');
    const listed = async (status: string) =>
      (await ctx.boss.get(`/sales/orders?status=${status}&today=${today}&customerId=${c.id}`)).body.items.map((o: Json) => o.allShipped);
    const s = await ready(order, [{ quantity: '60' }]);
    await ok(ship(s, [{ quantity: '60' }]));
    expect([await listed('DUE'), await listed('SHIPPED')]).toEqual([[false], []]);
    const rest = await ready(order, [{ quantity: '35' }]);
    await ok(ship(rest, [{ quantity: '35' }]));
    expect([await listed('DUE'), await listed('SHIPPED')]).toEqual([[], [true]]);
    await ok(keeper.post(`/deliveries/${rest.id}/reverse`, { id: randomUUID(), date: today, reason: '没装上船' }));
    expect([await listed('DUE'), await listed('SHIPPED')]).toEqual([[false], []]);
  });

  it('按付款条件算到期日和过期的钱;短装出完以后按发票收钱,对账单补一行差额', async () => {
    const day = (n: number) => new Date(Date.now() + n * 86_400_000).toISOString().slice(0, 10);
    const terms = await ctx.boss.make('payment-terms', { code: 'TT30-BL30', nameZh: '30% 定金，提单日后 30 天', nameEn: '30% deposit, balance 30 days after B/L', depositPercent: '30', balanceTrigger: 'BL_DATE', balanceDays: 30 });
    await ctx.boss.make('exchange-rates', { currencyCode: 'USD', date: day(-90), rate: '7' });
    const [p, c] = [await ctx.boss.make('products', product()), await buyerOf()];
    const order = await orderFor(c.id, [{ productId: p.id, quantity: '100' }], { tolerancePercent: '5', paymentTermId: terms.id, date: day(-60) });
    await ok(ctx.boss.post('/stock/documents', { id: randomUUID(), kind: 'IN', date: day(-60), remark: '期初', lines: [{ productId: p.id, locationId: shelf, quantity: '100', unitCost: '30' }] }));
    const pay = (amount: string) => ok(ctx.boss.post('/sales-receipts', { id: randomUUID(), documentId: order.id, date: today, amount, bankFee: '0' }));
    const state = async () => (await ctx.boss.get(`/sales-receipts/order/${order.id}`)).body;
    await pay('300');
    expect(await state()).toMatchObject({ payable: '1000', outstanding: '700', dueDate: null, overdue: '0' });
    // 第一批 600:定金 300 + 余款 70% × 600 = 720,已经收了 300
    const first = await ready(order, [{ quantity: '60' }]);
    await ok(ship(first, [{ quantity: '60' }], { date: day(-40) }));
    expect(await state()).toMatchObject({ payable: '1000', outstanding: '700', dueDate: day(-10), overdue: '420' });
    const overdue = async () => (await ctx.boss.get(`/sales-receipts?status=OVERDUE&customerId=${c.id}&today=${today}`)).body;
    const planned = async () => (await ctx.boss.get(`/finance/plan?pageSize=100&q=${order.code}`)).body.items.map((r: Json) => [r.kind, r.date, r.amount, r.slot]);
    const aging = async () => (await ctx.boss.get('/sales-receipts/aging')).body.items.find((r: Json) => r.partyId === c.id);
    // 计划加起来等于未收的:过期的 420,没出货的 280 按交期加 30 天估计
    expect(await planned()).toEqual([['DUE', day(-10), '420', 'LATE'], ['EXPECTED', day(30), '280', expect.stringMatching(/^[3-5]$/)]]);
    expect(await aging()).toMatchObject({ parts: ['0', '420', '0', '0', '0'], total: '420', overdue: '420', oldest: day(-10) });
    const letter = (await ctx.boss.get(`/sales-receipts/overdue/${c.id}`)).body;
    expect(letter).toMatchObject({ customerName: c.name, items: [{ code: order.code, date: day(-10), amount: '420.00' }], totals: [{ currencyCode: 'USD', amount: '420.00' }] });
    expect(await overdue()).toMatchObject({ total: 1, totals: [{ currencyCode: 'USD', overdue: '420' }] });
    // 第二批短装 5 个:一共只该收 950
    const second = await ready(order, [{ quantity: '35' }]);
    await ok(ship(second, [{ quantity: '35' }]));
    expect(await state()).toMatchObject({ total: '1000', payable: '950', outstanding: '650', dueDate: day(-10), overdue: '420' });
    await pay('420');
    expect(await state()).toMatchObject({ outstanding: '230', dueDate: day(30), overdue: '0' });
    expect((await overdue()).total).toBe(0);
    expect(await planned()).toEqual([['DUE', day(30), '230', expect.stringMatching(/^[3-5]$/)]]);
    expect(await aging()).toMatchObject({ parts: ['230', '0', '0', '0', '0'], oldest: null });
    const { accounts } = (await ctx.boss.get(`/sales-receipts/statement/${c.id}?from=${day(-60)}&to=${today}`)).body;
    expect(accounts).toMatchObject([{ ordered: '950', received: '720', closing: '230' }]);
    expect(accounts[0].rows.find((r: Json) => r.reference.startsWith('Adjusted'))).toMatchObject({ debit: null, credit: '50' });
    await pay('230');
    expect(await state()).toMatchObject({ outstanding: '0', dueDate: null, overdue: '0' });
  });

  it('仓库看不到售价;业务员只看到自己客户的发货单;单证不能出库', async () => {
    const [p, c] = [await ctx.boss.make('products', product()), await buyerOf()];
    const order = await orderFor(c.id, [{ productId: p.id, quantity: '2' }]);
    const s = await ready(order, [{ quantity: '2' }]);
    const seen = JSON.stringify([(await keeper.get(`/deliveries/${s.id}`)).body, (await keeper.get('/deliveries')).body]);
    expect(seen).toContain(s.code);
    expect(seen).not.toMatch(/price|amount|total"?:"|currency/i);
    expect((await keeper.get(`/shipments/${s.id}`)).status).toBe(403);
    expect((await clerk.get('/deliveries')).status).toBe(403);
    const sales = await ctx.as('SALES');
    expect((await sales.get(`/shipments/${s.id}`)).status).toBe(404);
    expect((await sales.get('/shipments')).body.total).toBe(0);
    expect((await sales.post('/shipments', draft(order, [{ quantity: '1' }]))).status).toBe(403);
  });
});
