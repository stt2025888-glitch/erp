import { randomUUID } from 'node:crypto';
import { beforeAll, describe, expect, it } from 'vitest';
import { lcLimits, lcOrderIssues, lcShipmentIssues, presentBy } from '@erp/shared';
import { customer, product, useApp, type Client, type Json } from './helpers.js';

const ctx = useApp();
const today = new Date().toISOString().slice(0, 10);
const day = (n: number) => new Date(Date.parse(today) + n * 86_400_000).toISOString().slice(0, 10);
let clerk: Client;
let keeper: Client;
let shelf: string;
let term: string;
let meId: string;
let item: Json;
let serial = 0;

const ok = async (sent: Promise<{ status: number; body: Json }>) => {
  const res = await sent;
  if (res.status >= 300) throw new Error(`${res.status} ${JSON.stringify(res.body)}`);
  return res.body;
};
const failed = async (sent: Promise<{ status: number; body: Json }>) => {
  const res = await sent;
  return res.body?.fields?.[0] ?? res.body?.code ?? res.status;
};
const orderOf = async (buyer: Json, quantity = '100', unitPrice = '10', extra: Json = {}) => {
  const id = randomUUID();
  await ok(ctx.boss.post('/sales/orders', { id, customerId: buyer.id, date: today, currencyCode: 'USD', tradeTerm: 'FOB', paymentTermId: term, deliveryDate: day(20), lines: [{ id: randomUUID(), productId: item.id, quantity, unitPrice }], ...extra }));
  return ok(ctx.boss.post(`/sales/orders/${id}/status`, { version: 1, action: 'SUBMIT' }));
};
const shipmentOf = async (order: Json, quantity: string, extra: Json = {}) => {
  const id = randomUUID();
  await ok(clerk.post('/shipments', { id, date: today, customerId: order.customerId, currencyCode: 'USD', tradeTerm: 'FOB', lines: [{ id: randomUUID(), salesLineId: order.lines[0].id, quantity }], ...extra }));
  return ok(clerk.post(`/shipments/${id}/status`, { version: 1, action: 'READY' }));
};
const ship = (s: Json) => ok(keeper.post(`/deliveries/${s.id}/ship`, { id: randomUUID(), date: today, lines: s.lines.map((l: Json) => ({ lineId: l.id, locationId: shelf, quantity: l.quantity })) }));
const credit = (buyer: Json, orders: Json[], extra: Json = {}): Json => ({
  id: randomUUID(), customerId: buyer.id, lcNo: `LC${Date.now()}${++serial}`, issuingBank: '示例开证行', currencyCode: 'USD', amount: '1000', latestShipment: day(25), expiresOn: day(46), tenor: 'SIGHT',
  orderIds: orders.map((o) => o.id), documents: [], ...extra,
});
const act = (c: Json, action: string, extra: Json = {}) => clerk.post(`/letters-of-credit/${c.id}/action`, { version: c.version, action, ...extra });
const codes = (list: Json[]) => list.map((i) => `${i.level}:${i.code}`);

beforeAll(async () => {
  [clerk, keeper] = [await ctx.as('SHIPPING'), await ctx.as('WAREHOUSE')];
  meId = (await ctx.boss.get('/auth/me')).body.id;
  const w = await ctx.boss.make('warehouses', { code: 'WH1', nameZh: '主仓' });
  shelf = (await ctx.boss.make('locations', { warehouseId: w.id, code: 'A-01' })).id;
  term = (await ctx.boss.make('payment-terms', { code: 'LC', nameZh: '即期信用证', nameEn: 'L/C at sight', depositPercent: '0', balanceTrigger: 'LC_SIGHT', balanceDays: 0 })).id;
  await ctx.boss.make('exchange-rates', { currencyCode: 'USD', date: today, rate: '7' });
  item = await ctx.boss.make('products', product());
  await ok(ctx.boss.post('/stock/documents', { id: randomUUID(), kind: 'IN', date: today, remark: '期初', lines: [{ productId: item.id, locationId: shelf, quantity: '10000', unitCost: '30' }] }));
});
const buyerOf = (extra: Json = {}) => ctx.boss.make('customers', customer(meId, { currencyCode: 'USD', tradeTerm: 'FOB', paymentTermId: term, ...extra }));

describe('核对规则', () => {
  const lc = { currencyCode: 'USD', amount: '1000', plusPercent: '5', minusPercent: '5', latestShipment: '2027-03-10', expiresOn: '2027-03-25', presentDays: 21, partialAllowed: false, tradeTerm: 'CIF', loadingPort: 'ANY CHINESE PORT', destinationPort: 'Hamburg, Germany' };
  const order = { code: 'SO1', currencyCode: 'USD', total: '1050', deliveryDate: '2027-03-01', tradeTerm: 'CIF', loadingPort: 'Ningbo', destinationPort: 'HAMBURG' };
  const shipment = { id: 'a', on: '2027-03-05', shipped: true, amount: '1050', currencyCode: 'USD', tradeTerm: 'CIF', loadingPort: 'Ningbo', destinationPort: 'Hamburg', presentedOn: null };

  it('金额按允许的上下浮动,交单期不超过有效期', () => {
    expect(lcLimits(lc)).toEqual({ max: '1050', min: '950' });
    expect(lcLimits({ amount: '33.33', plusPercent: '0.01', minusPercent: '0.01' })).toEqual({ max: '33.3333', min: '33.3267' });
    expect(presentBy(lc, '2027-03-01')).toBe('2027-03-22');
    expect(presentBy(lc, '2027-03-10')).toBe('2027-03-25');
  });

  it('审证:金额、币种、装期、贸易条款和港口', () => {
    expect(lcOrderIssues(lc, [order], '2027-02-01')).toEqual([]);
    expect(codes(lcOrderIssues(lc, [{ ...order, total: '1050.01', deliveryDate: '2027-03-11', tradeTerm: 'FOB', destinationPort: 'Rotterdam' }], '2027-02-01'))).toEqual(['error:amount', 'error:delivery', 'error:tradeTerm', 'warn:destinationPort']);
    expect(codes(lcOrderIssues({ ...lc, latestShipment: '2027-03-20' }, [{ ...order, currencyCode: 'EUR' }], '2027-03-26'))).toEqual(['error:expired', 'error:currency', 'warn:tight']);
    expect(codes(lcOrderIssues(lc, [], '2027-02-01'))).toEqual(['warn:noOrder']);
    // 货出完了:过了有效期、交期晚都不再提醒,金额不够还是要说
    expect(codes(lcOrderIssues(lc, [{ ...order, total: '1050.01', deliveryDate: '2027-03-11', gone: true }], '2027-04-01'))).toEqual(['error:amount']);
  });

  it('每票货:晚装、超额、不准分批、晚交单', () => {
    const check = (list: Partial<typeof shipment>[], on = '2027-03-10', terms = {}) => {
      const rows = list.map((s, i) => ({ ...shipment, id: String(i), ...s }));
      const found = lcShipmentIssues({ ...lc, ...terms }, rows as never, on);
      return rows.map((s) => codes(found[s.id]!.issues));
    };
    expect(check([{}])).toEqual([[]]);
    expect(check([{ on: '2027-03-11' }])).toEqual([['error:lateShipment']]);
    expect(check([{ amount: '1050.01' }])).toEqual([['error:overdrawn']]);
    expect(check([{ amount: '949.99' }])).toEqual([['warn:short']]);
    expect(check([{ amount: '500' }, { amount: '500', on: '2027-03-06' }])).toEqual([['error:partial'], ['error:partial']]);
    // 同一天开的两票按一次装运算,准分批的也可以分
    expect(check([{ amount: '500' }, { amount: '500' }])).toEqual([[], []]);
    expect(check([{ amount: '600' }, { amount: '600', on: '2027-03-06' }], undefined, { partialAllowed: true })).toEqual([[], ['error:overdrawn']]);
    expect(check([{}], '2027-03-20')).toEqual([['warn:presentSoon']]);
    expect(check([{}], '2027-03-26')).toEqual([['error:presentLate']]);
    expect(check([{ presentedOn: '2027-03-26' as never }], '2027-04-26')).toEqual([['error:presentedLate']]);
    expect(check([{ presentedOn: '2027-03-25' as never }], '2027-04-26')).toEqual([[]]);
    expect(check([{ shipped: false }], '2027-03-02')).toEqual([['warn:shipSoon']]);
    expect(check([{ shipped: false }], '2027-03-12')).toEqual([['error:lateShipment']]);
  });
});

describe('信用证', () => {
  it('重复提交只建立一张,号码不能重复,作废以后可以重录', async () => {
    const buyer = await buyerOf();
    const order = await orderOf(buyer);
    const input = credit(buyer, [order]);
    const sent = await Promise.all([1, 2, 3].map(() => clerk.post('/letters-of-credit', input)));
    expect(sent.map((r) => r.status)).toEqual([201, 201, 201]);
    const c = sent[0]!.body;
    expect(c).toMatchObject({ status: 'DRAFT', issues: [], presentDays: 21, orders: [{ code: order.code }] });
    expect(await failed(clerk.post('/letters-of-credit', credit(buyer, [], { lcNo: input.lcNo.toLowerCase() })))).toEqual({ path: 'lcNo', code: 'duplicate' });
    expect(await failed(act(c, 'VOID'))).toEqual({ path: 'note', code: 'required' });
    await ok(act(c, 'VOID', { note: '录错了' }));
    await ok(clerk.post('/letters-of-credit', credit(buyer, [order], { lcNo: input.lcNo })));
  });

  it('检查输入:装期不能晚于有效期,远期要填天数,订单要是这个客户的', async () => {
    const [buyer, other] = [await buyerOf(), await buyerOf()];
    const order = await orderOf(other);
    expect(await failed(clerk.post('/letters-of-credit', credit(buyer, [], { latestShipment: day(50) })))).toEqual({ path: 'latestShipment', code: 'afterExpiry' });
    expect(await failed(clerk.post('/letters-of-credit', credit(buyer, [], { tenor: 'USANCE' })))).toEqual({ path: 'usanceDays', code: 'required' });
    expect(await failed(clerk.post('/letters-of-credit', credit(buyer, [order])))).toEqual({ path: 'orderIds', code: 'reference' });
    expect(await failed(clerk.post('/letters-of-credit', credit(buyer, [], { amount: '0' })))).toEqual({ path: 'amount', code: 'positive' });
  });

  it('审证通过以后改内容就是改证;订单和备注可以直接改;同时改只有一个成功', async () => {
    const buyer = await buyerOf();
    const order = await orderOf(buyer);
    let c = await ok(clerk.post('/letters-of-credit', credit(buyer, [], { amount: '900' })));
    c = await ok(clerk.patch(`/letters-of-credit/${c.id}`, { version: c.version, orderIds: [order.id] }));
    expect(codes(c.issues)).toEqual(['error:amount']);
    c = await ok(act(c, 'ACCEPT'));
    expect(await failed(clerk.patch(`/letters-of-credit/${c.id}`, { version: c.version, amount: '1000' }))).toEqual({ path: 'amendedOn', code: 'required' });
    const both = await Promise.all(['1000', '1100'].map((amount) => clerk.patch(`/letters-of-credit/${c.id}`, { version: c.version, amount, amendedOn: today })));
    expect(both.map((r) => r.status).sort()).toEqual([200, 409]);
    c = await ok(clerk.get(`/letters-of-credit/${c.id}`));
    expect(c).toMatchObject({ amendments: 1, amendNo: '1', amendedOn: today, issues: [] });
    c = await ok(clerk.patch(`/letters-of-credit/${c.id}`, { version: c.version, remark: '正本在财务' }));
    expect(c).toMatchObject({ amendments: 1, remark: '正本在财务' });
    expect(await failed(clerk.patch(`/letters-of-credit/${c.id}`, { version: c.version, currencyCode: 'EUR', amendedOn: today }))).toEqual({ path: 'currencyCode', code: 'immutable' });
    const history = (await ok(clerk.get(`/letters-of-credit/${c.id}/history`))) as unknown as Json[];
    expect(history.map((h) => h.action)).toEqual(['UPDATE', 'AMEND', 'LC_ACTIVE', 'UPDATE', 'CREATE']);
    // 数据库也不让绕过改证去改内容
    await expect(ctx.db.letterOfCredit.update({ where: { id: c.id }, data: { amount: 5 } })).rejects.toThrow();
    await expect(ctx.db.letterOfCredit.delete({ where: { id: c.id } })).rejects.toThrow();
  });

  it('信用证要的单证带进清单;出货后交单、承兑、收汇;重复交单只算一次', async () => {
    const buyer = await buyerOf();
    const order = await orderOf(buyer);
    let c = await ok(clerk.post('/letters-of-credit', credit(buyer, [order], { tenor: 'USANCE', usanceDays: 60, documents: [{ id: randomUUID(), type: 'ORIGIN', copies: '1 正 2 副' }, { id: randomUUID(), type: 'OTHER', note: '受益人证明' }] })));
    const s = await shipmentOf(order, '100');
    const list = await ok(clerk.get(`/trade-documents/shipments/${s.id}`));
    expect(list.items.map((d: Json) => d.type)).toEqual(expect.arrayContaining(['ORIGIN', 'LC', 'OTHER']));
    expect(list.items.find((d: Json) => d.type === 'OTHER').name).toBe('受益人证明');
    const body = { id: randomUUID(), shipmentId: s.id, presentedOn: today, amount: '1000', courier: 'DHL', trackingNo: 'T1' };
    const present = (b: Json) => clerk.post(`/letters-of-credit/${c.id}/presentations`, b);
    expect(await failed(present(body))).toBe('lcNotActive');
    c = await ok(act(c, 'ACCEPT'));
    expect(await failed(present(body))).toEqual({ path: 'shipmentId', code: 'lcNotShipped' });
    await ship(s);
    const waiting = async (status: string) => (await ok(clerk.get(`/letters-of-credit?status=${status}&q=${c.lcNo}`))).total;
    expect(await waiting('PRESENT')).toBe(1);
    expect((await ok(clerk.get('/trade-documents/summary'))).lcPresent).toBeGreaterThan(0);
    const sent = await Promise.all([present(body), present(body)]);
    expect(sent.map((r) => r.status)).toEqual([200, 200]);
    expect(await failed(present({ ...body, id: randomUUID() }))).toEqual({ path: 'shipmentId', code: 'lcPresentedTwice' });
    expect(await waiting('PRESENT')).toBe(0);
    c = await ok(clerk.get(`/letters-of-credit/${c.id}`));
    expect(c.presentations).toHaveLength(1);
    expect(c).toMatchObject({ presented: '1000', shipments: [{ code: s.code, presentedOn: today, issues: [] }] });
    const doc = (await ok(clerk.get(`/trade-documents/shipments/${s.id}`))).items.find((d: Json) => d.type === 'LC');
    expect(doc).toMatchObject({ status: 'SENT', sentOn: today, trackingNo: 'T1' });
    // 交过单的信用证不能作废,金额也不能改到比已交单的少
    expect(await failed(act(c, 'VOID', { note: 'x' }))).toBe('lcPresented');
    expect(await failed(clerk.patch(`/letters-of-credit/${c.id}`, { version: c.version, amount: '999', amendedOn: today }))).toEqual({ path: 'amount', code: 'lcBelowPresented' });
    const p = c.presentations[0];
    const step = (version: number, action: string, extra: Json = {}) => clerk.post(`/letters-of-credit/${c.id}/presentations/${p.id}/action`, { version, action, ...extra });
    expect(await failed(step(1, 'ACCEPT', { on: today }))).toEqual({ path: 'dueOn', code: 'required' });
    c = await ok(step(1, 'ACCEPT', { on: today, dueOn: today }));
    expect(await waiting('PAY')).toBe(1);
    expect(await failed(step(1, 'PAY', { on: today, amount: '1000' }))).toBe('conflict');
    expect(await failed(step(2, 'PAY', { on: day(-1), amount: '1000' }))).toEqual({ path: 'on', code: 'beforePrevious' });
    expect(await failed(step(2, 'PAY', { on: today, amount: '1000.01' }))).toEqual({ path: 'amount', code: 'lcPaidTooMuch' });
    c = await ok(step(2, 'PAY', { on: today, amount: '985.5' }));
    expect(c.presentations[0]).toMatchObject({ status: 'PAID', paidAmount: '985.5' });
    expect(await waiting('PAY')).toBe(0);
    c = await ok(act(c, 'CLOSE'));
    expect(c.status).toBe('CLOSED');
  });

  it('分两批出:累计超过信用证金额会标出来,被拒付的可以重新交单', async () => {
    const buyer = await buyerOf();
    const order = await orderOf(buyer, '120');
    let c = await ok(clerk.post('/letters-of-credit', credit(buyer, [order], { amount: '1000', partialAllowed: false })));
    c = await ok(act(c, 'ACCEPT'));
    const [a, b] = [await shipmentOf(order, '70'), await shipmentOf(order, '50')];
    await ok(clerk.patch(`/shipments/${b.id}/logistics`, { version: b.version, etd: day(1) }));
    await ship(a);
    c = await ok(clerk.get(`/letters-of-credit/${c.id}`));
    expect(c.shipments.map((s: Json) => codes(s.issues))).toEqual([['error:partial'], ['error:overdrawn', 'error:partial']]);
    c = await ok(clerk.post(`/letters-of-credit/${c.id}/presentations`, { id: randomUUID(), shipmentId: a.id, presentedOn: today, amount: '700', discrepancy: '晚装' }));
    const p = c.presentations[0];
    c = await ok(clerk.post(`/letters-of-credit/${c.id}/presentations/${p.id}/action`, { version: 1, action: 'REFUSE', on: today, note: '单据不符' }));
    expect(c.presented).toBe('0');
    c = await ok(clerk.post(`/letters-of-credit/${c.id}/presentations`, { id: randomUUID(), shipmentId: a.id, presentedOn: today, amount: '700' }));
    expect(c.presentations).toHaveLength(2);
    expect((await ok(clerk.get(`/letters-of-credit/shipments/${b.id}`)) as unknown as Json[])[0]).toMatchObject({ lcNo: c.lcNo, shipment: { code: b.code } });
    expect((await ok(ctx.boss.get(`/letters-of-credit/orders/${order.id}`)) as unknown as Json[])[0]).toMatchObject({ lcNo: c.lcNo });
  });

  it('业务员只看得到自己客户的,不能改;别的岗位看不到', async () => {
    const sales = await ctx.as('SALES');
    const [mine, theirs] = [await buyerOf({ ownerId: sales.userId }), await buyerOf()];
    const a = await ok(clerk.post('/letters-of-credit', credit(mine, [])));
    const b = await ok(clerk.post('/letters-of-credit', credit(theirs, [])));
    expect((await ok(sales.get('/letters-of-credit?status=all'))).items.map((c: Json) => c.id)).toEqual([a.id]);
    expect((await sales.get(`/letters-of-credit/${b.id}`)).status).toBe(404);
    expect((await sales.get(`/letters-of-credit/${b.id}/history`)).status).toBe(404);
    expect((await sales.post(`/letters-of-credit/${a.id}/action`, { version: 1, action: 'ACCEPT' })).status).toBe(403);
    expect((await keeper.get('/letters-of-credit')).status).toBe(403);
  });
});
