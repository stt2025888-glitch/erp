import { randomUUID } from 'node:crypto';
import { beforeAll, expect, it } from 'vitest';
import { customer, product, useApp, type Client, type Json } from './helpers.js';

const ctx = useApp();
const day = (n: number) => new Date(Date.now() - n * 86_400_000).toISOString().slice(0, 10);
const today = day(0);
let finance: Client;
let shelf: string;
let term: string;
let meId: string;

const ok = async (sent: Promise<{ status: number; body: Json }>) => {
  const res = await sent;
  if (res.status >= 300) throw new Error(`${res.status} ${JSON.stringify(res.body)}`);
  return res.body;
};
/** 出一批货:单价 10 USD,汇率 7,成本 30 */
async function shipped(name: string, quantity: string, date = today) {
  const p = await ctx.boss.make('products', product());
  const c = await ctx.boss.make('customers', customer(meId, { name, currencyCode: 'USD', tradeTerm: 'FOB', paymentTermId: term }));
  await ok(ctx.boss.post('/stock/documents', { id: randomUUID(), kind: 'IN', date, remark: '期初', lines: [{ productId: p.id, locationId: shelf, quantity, unitCost: '30' }] }));
  const [orderId, lineId, id] = [randomUUID(), randomUUID(), randomUUID()];
  const terms = { customerId: c.id, currencyCode: 'USD', tradeTerm: 'FOB' };
  await ok(ctx.boss.post('/sales/orders', { id: orderId, date, ...terms, paymentTermId: term, deliveryDate: today, lines: [{ id: lineId, productId: p.id, quantity, unitPrice: '10' }] }));
  await ok(ctx.boss.post(`/sales/orders/${orderId}/status`, { version: 1, action: 'SUBMIT' }));
  const s = await ok(ctx.boss.post('/shipments', { id, date, ...terms, lines: [{ id: randomUUID(), salesLineId: lineId, quantity }] }));
  await ok(ctx.boss.post(`/shipments/${id}/status`, { version: 1, action: 'READY' }));
  await ok(ctx.boss.post(`/deliveries/${id}/ship`, { id: randomUUID(), date, lines: [{ lineId: s.lines[0].id, locationId: shelf, quantity }] }));
  return { customer: c, orderId, shipment: s };
}
const overview = async () => ok(finance.get('/finance/overview'));

beforeAll(async () => {
  finance = await ctx.as('FINANCE');
  meId = (await ctx.boss.get('/auth/me')).body.id;
  const w = await ctx.boss.make('warehouses', { code: 'WH1', nameZh: '主仓' });
  shelf = (await ctx.boss.make('locations', { warehouseId: w.id, code: 'A-01' })).id;
  term = (await ctx.boss.get('/lookups')).body.paymentTerms[0].id;
  for (const date of [today, day(400)]) await ctx.boss.make('exchange-rates', { currencyCode: 'USD', date, rate: '7' });
});

it('没有数据时也能打开;按月和按客户加总,跟订单利润一致;冲回以后还原', async () => {
  const empty = await overview();
  expect(empty.months).toHaveLength(12);
  expect(empty.months.at(-1).month).toBe(today.slice(0, 7));
  expect(empty.total).toMatchObject({ revenue: '0', profit: '0', percent: null });

  const a = await shipped('Alpha', '10');
  const b = await shipped('Beta', '4');
  await shipped('Old', '3', day(400)); // 一年以前的不算
  const spend = (extra: Json) => ok(finance.post('/finance/expenses', { id: randomUUID(), date: today, type: 'FREIGHT', payeeName: '海运公司', currencyCode: 'CNY', amount: '50', ...extra }));
  await spend({ shipmentId: a.shipment.id });
  await spend({ orderId: b.orderId, amount: '20' });
  const rent = await spend({ type: 'OTHER', amount: '100' }); // 公司费用
  const back = await ok(ctx.boss.post('/customer-returns', {
    id: randomUUID(), date: today, shipmentId: a.shipment.id, goodsBack: true, replace: false, reason: '破损',
    lines: [{ id: randomUUID(), shipmentLineId: a.shipment.lines[0].id, quantity: '2', credit: '20' }],
  }));
  await ok(finance.post(`/customer-returns/${back.id}/status`, { version: 1, action: 'APPROVE' }));
  await ok(ctx.boss.post(`/return-receiving/${back.id}/receive`, { id: randomUUID(), date: today, lines: [{ lineId: back.lines[0].id, locationId: shelf, quantity: '2' }] }));
  await ok(finance.post('/sales-receipts', { id: randomUUID(), documentId: a.orderId, date: today, amount: '30', bankFee: '0' }));
  await ok(finance.post('/finance/payments', { id: randomUUID(), date: today, payeeName: '海运公司', currencyCode: 'CNY', lines: [{ expenseId: rent.id, amount: '40' }] }));

  const seen = await overview();
  // 收入 700 + 280 - 140;成本 300 + 120 - 60;费用 50 + 20,公司费用 100
  expect(seen.months.at(-1)).toEqual({ month: today.slice(0, 7), revenue: '840', cost: '360', direct: '70', general: '100', exchange: '0', other: '0', profit: '310', percent: '36.9', received: '210', paid: '40' });
  expect(seen.total).toMatchObject({ revenue: '840', profit: '310', received: '210', paid: '40' });
  expect(seen.customers).toEqual([
    { id: a.customer.id, name: 'Alpha', revenue: '560', profit: '270', percent: '48.2' },
    { id: b.customer.id, name: 'Beta', revenue: '280', profit: '140', percent: '50' },
  ]);
  expect((await finance.get(`/finance/order-profit?from=${day(30)}`)).body.totals).toMatchObject({ revenue: '840', cost: '360', expense: '70', profit: '410' });
  expect(seen.receivables).toMatchObject([{ currencyCode: 'USD', amount: '120' }]); // 100 - 20 - 30,加 40 和旧的 30
  expect(seen.payables).toEqual([{ currencyCode: 'CNY', amount: '130', overdue: '0' }]);
  expect(seen.stock).toMatchObject({ value: '60', slowCount: 0 });

  // 利润表和经营概况从同一份明细加总
  const income = await ok(finance.get(`/finance/income?year=${today.slice(0, 4)}`));
  const month = Number(today.slice(5, 7)) - 1;
  const part = (name: string) => income.parts.find((p: Json) => p.part === name);
  expect(income.parts.map((p: Json) => [p.part, p.months[month]])).toEqual([['revenue', '840'], ['cost', '360'], ['direct', '70'], ['general', '100'], ['exchange', '0'], ['other', '0']]);
  expect([income.gross.months[month], income.profit.months[month], income.profit.percent.months[month]]).toEqual(['480', '310', '36.9']);
  expect(part('revenue').items.map((i: Json) => [i.item, i.months[month]])).toEqual([['SHIPPED', '980'], ['RETURNED', '-140']]);
  expect(part('general').items.map((i: Json) => [i.item, i.months[month]])).toEqual([['OTHER', '100']]);
  const old = await ok(finance.get(`/finance/income?year=${day(400).slice(0, 4)}`));
  expect(old.parts[0].months[Number(day(400).slice(5, 7)) - 1]).toBe('210');
  const sheet = await ok(ctx.boss.post('/exports/income-statement', { query: { year: today.slice(0, 4) } }));
  expect(sheet.items.at(-1)).toMatchObject({ part: 'profit', item: null });
  expect((await (await ctx.as('SALES')).get(`/finance/income?year=${today.slice(0, 4)}`)).status).toBe(403);

  await ok(ctx.boss.post(`/return-receiving/${back.id}/reverse`, { id: randomUUID(), date: today, reason: '收错' }));
  await ok(ctx.boss.post(`/deliveries/${b.shipment.id}/reverse`, { id: randomUUID(), date: today, reason: '没装上船' }));
  expect((await overview()).months.at(-1)).toMatchObject({ revenue: '700', cost: '300', direct: '70' });
});

it('90 天没有进出的库存列出来,移仓不算;没有权限的看不到', async () => {
  const p = await ctx.boss.make('products', product());
  await ok(ctx.boss.post('/stock/documents', { id: randomUUID(), kind: 'IN', date: day(120), remark: '旧货', lines: [{ productId: p.id, locationId: shelf, quantity: '5', unitCost: '80' }] }));
  const other = (await ctx.boss.make('locations', { warehouseId: (await ctx.boss.get('/master/warehouses')).body.items.find((w: Json) => w.code === 'WH1').id, code: 'A-02' })).id;
  await ok(ctx.boss.post('/stock/documents', { id: randomUUID(), kind: 'TRANSFER', date: today, remark: '挪位', lines: [{ productId: p.id, locationId: shelf, toLocationId: other, quantity: '5' }] }));
  expect((await overview()).stock).toMatchObject({ slowCount: 1, slowValue: '400', slow: [{ id: p.id, quantity: '5', amount: '400', last: day(120) }] });
  for (const role of ['SALES', 'PURCHASE', 'WAREHOUSE', 'PRODUCTION']) expect((await (await ctx.as(role)).get('/finance/overview')).status).toBe(403);
});
