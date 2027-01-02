import { randomUUID } from 'node:crypto';
import { beforeAll, describe, expect, it } from 'vitest';
import { refundDeadlines, share, taxOf, withoutTax } from '@erp/shared';
import { customer, product, supplier, useApp, type Client, type Json } from './helpers.js';

const ctx = useApp();
const today = new Date().toISOString().slice(0, 10);
let clerk: Client;
let keeper: Client;
let finance: Client;
let shelf: string;
let term: string;
let meId: string;
let serial = 0;
/** 虚构的 18 位报关单号 */
const number = () => `9${String(Date.now()).padStart(14, '0')}${String(++serial).padStart(3, '0')}`;
const HS = '9617001900';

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
const goods = (extra: Json = {}) => ctx.boss.make('products', product({ hsCode: HS, qtyPerCarton: '10', cartonNetWeight: '5', cartonGrossWeight: '6', cartonVolume: '0.05', ...extra }));
/** 采购并收货,采购价含税 */
const buy = async (vendor: Json, productId: string, quantity: string, unitPrice: string, extra: Json = {}) => {
  const id = randomUUID();
  await ok(ctx.boss.post('/purchase/orders', { id, date: today, supplierId: vendor.id, currencyCode: 'CNY', paymentTermId: term, deliveryDate: today, lines: [{ id: randomUUID(), productId, quantity, unitPrice, ...extra }] }));
  const po = await ok(ctx.boss.post(`/purchase/orders/${id}/status`, { version: 1, action: 'SUBMIT' }));
  await ok(ctx.boss.post(`/purchase/receiving/${id}/receive`, { id: randomUUID(), date: today, lines: [{ lineId: po.lines[0].id, locationId: shelf, quantity }] }));
  return po;
};
/** 通知了仓库的发货单,lines 是 [产品, 数量, 单价] */
const shipmentOf = async (buyer: Json, rows: [string, string, string][], extra: Json = {}) => {
  const id = randomUUID();
  await ok(
    ctx.boss.post('/sales/orders', {
      id, customerId: buyer.id, date: today, currencyCode: 'USD', tradeTerm: 'FOB', paymentTermId: term, deliveryDate: today,
      lines: rows.map(([productId, quantity, unitPrice]) => ({ id: randomUUID(), productId, quantity, unitPrice })),
    }),
  );
  const order = await ok(ctx.boss.post(`/sales/orders/${id}/status`, { version: 1, action: 'SUBMIT' }));
  const body = { id: randomUUID(), date: today, customerId: buyer.id, currencyCode: 'USD', tradeTerm: 'FOB', lines: order.lines.map((l: Json) => ({ id: randomUUID(), salesLineId: l.id, quantity: l.quantity, cartons: Math.ceil(Number(l.quantity) / 10), netWeight: String(Number(l.quantity) / 2), grossWeight: String(Number(l.quantity) * 0.6) })), ...extra };
  await ok(clerk.post('/shipments', body));
  return ok(clerk.post(`/shipments/${body.id}/status`, { version: 1, action: 'READY' }));
};
const ship = async (s: Json) =>
  ok(keeper.post(`/deliveries/${s.id}/ship`, { id: randomUUID(), date: today, lines: s.lines.map((l: Json) => ({ lineId: l.id, locationId: shelf, quantity: l.quantity })) }));
const declare = async (s: Json, lines?: Json[], extra: Json = {}) => {
  const start = await ok(clerk.get(`/declarations/start/${s.id}`));
  return clerk.post('/declarations', {
    id: randomUUID(), shipmentId: s.id, tradeMode: start.tradeMode, tradeTerm: start.tradeTerm, exitPort: start.exitPort, freight: '', insurance: '',
    lines: lines ?? start.lines.map((l: Json) => ({ id: randomUUID(), shipmentLineId: l.shipmentLineId, hsCode: l.hsCode, nameZh: l.nameZh, elements: l.elements, quantity: l.available, quantity1: l.quantity1, unit1: l.unit1, quantity2: l.quantity2, unit2: l.unit2 })),
    ...extra,
  });
};
const act = (d: Json, action: string, extra: Json = {}) => clerk.post(`/declarations/${d.id}/action`, { version: d.version, action, ...extra });
const release = (d: Json, extra: Json = {}) => act(d, 'RELEASE', { declarationNo: number(), declaredOn: today, exportedOn: today, ...extra });
const invoice = (vendor: Json, lines: Json[], extra: Json = {}, client = finance) =>
  client.post('/tax-invoices', {
    id: randomUUID(), invoiceNo: `26${String(Date.now()).slice(-10)}${String(++serial).padStart(8, '0')}`, kind: 'SPECIAL', date: today, supplierId: vendor.id,
    lines: lines.map((l) => ({ id: randomUUID(), nameZh: '不锈钢水杯', taxRate: '13', tax: taxOf(l.amount, l.taxRate ?? '13'), ...l })), ...extra,
  });
const mark = (i: Json, usage = 'REFUND', client = finance) => client.post('/tax-invoices/usage', { items: [{ id: i.id, version: i.version }], usage, usageOn: usage === 'NONE' ? null : today });
const claim = (lines: Json[], extra: Json = {}, client = finance) => client.post('/refund-claims', { id: randomUUID(), period: today.slice(0, 7), batchNo: '1', lines, ...extra });
const claimAct = (c: Json, action: string, extra: Json = {}) => finance.post(`/refund-claims/${c.id}/action`, { version: c.version, action, ...extra });
const tracked = async (code: string) => (await ok(finance.get(`/refund-claims/tracking?status=all&q=${code}`))).items[0];

beforeAll(async () => {
  [clerk, keeper, finance] = [await ctx.as('SHIPPING'), await ctx.as('WAREHOUSE'), await ctx.as('FINANCE')];
  meId = (await ctx.boss.get('/auth/me')).body.id;
  const w = await ctx.boss.make('warehouses', { code: 'WH1', nameZh: '主仓' });
  shelf = (await ctx.boss.make('locations', { warehouseId: w.id, code: 'A-01' })).id;
  term = (await ctx.boss.make('payment-terms', { code: 'T30', nameZh: '30天', nameEn: '30 days', depositPercent: '0', balanceTrigger: 'DELIVERY', balanceDays: 30 })).id;
  await ctx.boss.make('exchange-rates', { currencyCode: 'USD', date: today, rate: '7' });
  await ctx.boss.make('refund-rates', { hsCode: '9617', nameZh: '保温容器', vatRate: '13', refundRate: '9', effectiveFrom: '2020-01-01', unit1: '个', unit2: '千克', elements: '品牌;材质' });
  await ctx.boss.make('refund-rates', { hsCode: HS, nameZh: '不锈钢保温杯', vatRate: '13', refundRate: '13', effectiveFrom: '2021-01-01', unit1: '个', unit2: '千克', elements: '品牌;材质;容量' });
});

describe('计算', () => {
  it('分摊加起来刚好等于总数,税额四舍五入,期限按出口日期', () => {
    expect(share('10', ['1', '1', '1'], 2)).toEqual(['3.33', '3.33', '3.34']);
    expect(share('0', ['0', '0'], 2)).toEqual(['0', '0']);
    expect([taxOf('100.05', '13'), withoutTax('113', '13'), withoutTax('10', '13')]).toEqual(['13.01', '100', '8.85']);
    expect(refundDeadlines('2026-05-20')).toEqual({ claimBy: '2027-04-30', limit: '2029-05-20' });
    expect(refundDeadlines('2028-02-29')).toEqual({ claimBy: '2029-04-30', limit: '2031-02-28' });
  });
});

describe('订舱和货代账单', () => {
  const booking = (s: Json, extra: Json = {}): Json => ({ id: randomUUID(), shipmentId: s.id, mode: 'FCL', containers: [{ type: '40HQ', count: 1 }], freightTerm: 'COLLECT', blType: 'TELEX', forwarder: '甲货代', ...extra });
  const quotes = (chosen = true) => [
    { id: randomUUID(), name: '甲货代', chosen, fees: [{ id: randomUUID(), type: 'FREIGHT', name: '海运费', currencyCode: 'USD', amount: '1500' }, { id: randomUUID(), type: 'CUSTOMS', name: '港杂', currencyCode: 'CNY', amount: '800' }] },
    { id: randomUUID(), name: '乙货代', fees: [] },
  ];

  it('一张发货单只有一张订舱单;船务资料写到发货单上;重复提交只建立一张', async () => {
    const s = await shipmentOf(await buyerOf(), [[(await goods()).id, '10', '10']]);
    const input = booking(s, { bookingNo: 'BK-1', vessel: 'TEST V.1', etd: '2027-02-01', eta: '2027-02-20', docCutoff: '2027-01-28 12:00', quotes: quotes() });
    const sent = await Promise.all([1, 2, 3].map(() => clerk.post('/bookings', input)));
    expect(new Set(sent.map((r) => r.body.code)).size).toBe(1);
    expect(await ok(clerk.get(`/shipments/${s.id}`))).toMatchObject({ forwarder: '甲货代', bookingNo: 'BK-1', etd: '2027-02-01' });
    expect(await failed(clerk.post('/bookings', booking(s)))).toEqual({ path: 'shipmentId', code: 'bookingExists' });
    expect(await failed(clerk.post('/bookings', booking(s, { docCutoff: '2027-02-30 12:00' })))).toEqual({ path: 'docCutoff', code: 'date' });
    const b = sent[0]!.body;
    // 两个人同时改,一个成功一个提示冲突;发货单被别人改过也算冲突
    const both = await Promise.all(['甲', '乙'].map((remark) => clerk.patch(`/bookings/${b.id}`, { version: b.version, shipmentVersion: b.shipmentVersion, remark })));
    expect(both.map((r) => r.status).sort()).toEqual([200, 409]);
    const now = await ok(clerk.get(`/bookings/${b.id}`));
    await ok(clerk.patch(`/shipments/${s.id}/logistics`, { version: now.shipmentVersion, blNo: 'BL-9' }));
    expect((await clerk.patch(`/bookings/${b.id}`, { version: now.version, shipmentVersion: now.shipmentVersion, sealNo: 'S1' })).status).toBe(409);
    // 取消以后发货单上的资料清掉,订舱单留着当时的,可以重新订
    const booked = await ok(clerk.post(`/bookings/${b.id}/action`, { version: now.version, action: 'BOOK', on: today }));
    expect(booked).toMatchObject({ status: 'BOOKED', blNo: 'BL-9' });
    const gone = await ok(clerk.post(`/bookings/${b.id}/action`, { version: booked.version, action: 'VOID', note: '客户改期' }));
    expect(gone).toMatchObject({ status: 'VOID', bookingNo: 'BK-1', vessel: 'TEST V.1' });
    expect(await ok(clerk.get(`/shipments/${s.id}`))).toMatchObject({ forwarder: '', bookingNo: '', blNo: '', etd: null });
    await ok(clerk.post('/bookings', booking(s)));
  });

  it('货代账单变成发货单的费用,和报价对比;录两遍只算一次;业务员看不到报价', async () => {
    const sales = await ctx.as('SALES');
    const buyer = await ctx.boss.make('customers', customer(sales.userId, { currencyCode: 'USD', tradeTerm: 'FOB', paymentTermId: term }));
    const s = await shipmentOf(buyer, [[(await goods()).id, '10', '10']]);
    const b = await ok(clerk.post('/bookings', booking(s, { quotes: quotes() })));
    expect(b.quotes).toHaveLength(2);
    const seen = await ok(sales.get(`/bookings/${b.id}`));
    expect(seen.quotes).toBeUndefined();
    const history = await ok(sales.get(`/bookings/${b.id}/history`));
    expect(JSON.stringify(history)).not.toContain('1500');
    const bill = {
      date: today, payeeName: '甲货代', reference: 'INV-1',
      lines: [{ id: randomUUID(), type: 'FREIGHT', name: '海运费', currencyCode: 'USD', amount: '1600', rate: '7.1' }, { id: randomUUID(), type: 'CUSTOMS', name: '港杂', currencyCode: 'CNY', amount: '800' }],
    };
    expect((await clerk.post(`/bookings/${b.id}/bill`, bill)).status).toBe((await clerk.post('/finance/expenses', {})).status);
    const two = await Promise.all([1, 2].map(() => ctx.boss.post(`/bookings/${b.id}/bill`, bill)));
    expect(two.map((r) => r.status)).toEqual([200, 200]);
    const fees = await ok(ctx.boss.get(`/bookings/${b.id}/fees`));
    expect(fees.expenses).toHaveLength(2);
    expect(fees.rows).toEqual([
      { type: 'FREIGHT', currencyCode: 'USD', quoted: '1500', actual: '1600', difference: '100' },
      { type: 'CUSTOMS', currencyCode: 'CNY', quoted: '800', actual: '800', difference: '0' },
    ]);
    // 有一行录错,整张都不进去
    const bad = { ...bill, lines: [{ id: randomUUID(), type: 'FREIGHT', name: '海运费', currencyCode: 'CNY', amount: '1' }, { id: randomUUID(), type: 'CUSTOMS', name: '港杂', currencyCode: 'EUR', amount: '1' }] };
    expect(await failed(ctx.boss.post(`/bookings/${b.id}/bill`, bad))).toEqual({ path: 'lines.1.rate', code: 'rateMissing' });
    expect((await ok(ctx.boss.get(`/bookings/${b.id}/fees`))).expenses).toHaveLength(2);
  });
});

describe('报关单', () => {
  it('分两次报,数量不能超,金额扣掉折扣后加起来刚好相等', async () => {
    const [a, b] = [await goods(), await goods({ nameZh: '保温壶' })];
    const s = await shipmentOf(await buyerOf(), [[a.id, '30', '10'], [b.id, '10', '33.33']], { discount: '10' });
    const start = await ok(clerk.get(`/declarations/start/${s.id}`));
    expect(start.lines[0]).toMatchObject({ hsCode: HS, available: '30', quantity1: '30', unit1: '个', quantity2: '15', unit2: '千克', elements: '品牌;材质;容量', refundRate: '13' });
    const line = (i: number, quantity: string): Json => ({ id: randomUUID(), shipmentLineId: start.lines[i].shipmentLineId, hsCode: HS, nameZh: '不锈钢保温杯', quantity });
    const first = await ok(declare(s, [line(0, '11'), line(1, '10')], { freight: '20.5', insurance: '1' }));
    expect(await failed(declare(s, [line(0, '20')]))).toEqual({ path: 'lines.0.quantity', code: 'overShipment' });
    const second = await ok(declare(s, [line(0, '19')]));
    const total = Number(first.total) + Number(second.total);
    expect(total.toFixed(2)).toBe('623.30');
    expect(first.fob).toBe((Number(first.total) - 21.5).toFixed(2).replace(/0$/, ''));
    expect(first.lines.reduce((n: number, l: Json) => n + Number(l.fob), 0).toFixed(2)).toBe(Number(first.fob).toFixed(2));
    expect(await failed(declare(s, [line(0, '1')], { freight: '99999' }))).toEqual({ path: 'lines.0.quantity', code: 'overShipment' });
    expect(await failed(clerk.patch(`/declarations/${first.id}`, { version: 1, freight: '99999' }))).toEqual({ path: 'freight', code: 'fobNegative' });
    // 做了报关单的发货单不能撤回
    const now = await ok(clerk.get(`/shipments/${s.id}`));
    expect(await failed(clerk.post(`/shipments/${s.id}/status`, { version: now.version, action: 'WITHDRAW', note: 'x' }))).toBe('shipmentDeclared');
  });

  it('放行时定汇率和本位币离岸价,单号写到发货单;不能重号;放行后锁住', async () => {
    const p = await goods();
    const s = await shipmentOf(await buyerOf(), [[p.id, '10', '10']]);
    const input = { id: randomUUID() };
    const sent = await Promise.all([1, 2].map(() => declare(s, [{ id: '11111111-1111-4111-8111-111111111111', shipmentLineId: s.lines[0].id, hsCode: HS, nameZh: '杯', quantity: '10' }], input)));
    expect(new Set(sent.map((r) => r.body.code)).size).toBe(1);
    const d = sent[0]!.body;
    expect(await failed(release(d, { declarationNo: '123' }))).toEqual({ path: 'declarationNo', code: 'declarationNo' });
    expect(await failed(release(d, { exportedOn: '2020-01-01', declaredOn: '2020-01-02' }))).toEqual({ path: 'exportedOn', code: 'beforeDeclared' });
    expect(await failed(release(d, { exportedOn: '2020-01-02', declaredOn: '2020-01-02' }))).toEqual({ path: 'rate', code: 'rateMissing' });
    const no = number();
    const declared = await ok(act(d, 'DECLARE', { declarationNo: no, declaredOn: today }));
    const done = await ok(release(declared, { declarationNo: no, rate: '7.123' }));
    expect(done).toMatchObject({ status: 'RELEASED', rate: '7.123', fob: '100', fobBase: '712.3' });
    expect((await ok(clerk.get(`/shipments/${s.id}`))).customsNo).toBe(no);
    const other = await ok(declare(await shipmentOf(await buyerOf(), [[p.id, '10', '10']])));
    expect(await failed(release(other, { declarationNo: no }))).toEqual({ path: 'declarationNo', code: 'duplicate' });
    expect(await failed(clerk.patch(`/declarations/${d.id}`, { version: done.version, remark: 'x' }))).toBe('salesStatus');
    await expect(ctx.db.customsDeclaration.update({ where: { id: d.id }, data: { total: 1 } })).rejects.toThrow(/locked/);
    await expect(ctx.db.declarationLine.updateMany({ where: { declarationId: d.id }, data: { fobBase: 1 } })).rejects.toThrow(/locked/);
    await expect(ctx.db.customsDeclaration.delete({ where: { id: d.id } })).rejects.toThrow();
    // 已放行的货不能冲回出库
    await ok(ctx.boss.post('/stock/documents', { id: randomUUID(), kind: 'IN', date: today, remark: '期初', lines: [{ productId: p.id, locationId: shelf, quantity: '20', unitCost: '1' }] }));
    await ship(s);
    expect(await failed(ctx.boss.post(`/deliveries/${s.id}/reverse`, { id: randomUUID(), date: today, reason: 'x' }))).toBe('shipmentReleased');
    const back = await ok(act(done, 'REOPEN', { note: '改品名' }));
    expect(back).toMatchObject({ status: 'DRAFT', fobBase: null, exportedOn: null });
    expect((await ok(clerk.get(`/shipments/${s.id}`))).customsNo).toBe('');
  });

  it('市场采购不能退税;不退税要写原因;业务员只看自己客户的,不能改', async () => {
    const s = await shipmentOf(await buyerOf(), [[(await goods()).id, '10', '10']]);
    expect(await failed(declare(s, undefined, { tradeMode: '1039' }))).toEqual({ path: 'refundable', code: 'modeNoRefund' });
    expect(await failed(declare(s, undefined, { tradeMode: '1039', refundable: false }))).toEqual({ path: 'refundNote', code: 'required' });
    const d = await ok(declare(s, undefined, { tradeMode: '1039', refundable: false, refundNote: '市场采购' }));
    const sales = await ctx.as('SALES');
    expect((await sales.get(`/declarations/${d.id}`)).status).toBe(404);
    expect((await sales.get(`/customs/shipments/${s.id}`)).status).toBe(404);
    expect((await ok(sales.get('/declarations'))).total).toBe(0);
    expect((await sales.post('/declarations', {})).status).toBe(403);
    expect((await keeper.get('/declarations')).status).toBe(403);
    expect((await clerk.get('/refund-claims')).status).toBe(403);
    expect((await sales.get('/refund-claims/tracking')).status).toBe(403);
  });
});

describe('出口汇总', () => {
  it('按出口日期和国家分;退税只有能看退税的人看到;货代按开船日期,报价只有单证和财务看得到', async () => {
    const [vendor, p] = [await ctx.boss.make('suppliers', supplier()), await goods()];
    const po = await buy(vendor, p.id, '100', '11.3');
    const buyer = await buyerOf({ country: 'DE' });
    const s = await shipmentOf(buyer, [[p.id, '100', '10']]);
    const part = (quantity: string) => [{ id: randomUUID(), shipmentLineId: s.lines[0].id, hsCode: HS, nameZh: '不锈钢保温杯', quantity }];
    const [a, b] = [await ok(declare(s, part('40'))), await ok(declare(s, part('50')))];
    const first = await ok(release(a, { declaredOn: '2024-05-09', exportedOn: '2024-05-10', rate: '7' }));
    await ok(release(b, { declaredOn: '2024-06-01', exportedOn: '2024-06-02', rate: '7.1' }));
    await ok(declare(s, part('10'))); // 没放行的不算
    const inv = await ok(invoice(vendor, [{ purchaseLineId: po.lines[0].id, productId: p.id, quantity: '100', amount: '1000' }]));
    const c = await ok(claim([{ declarationLineId: first.lines[0].id, invoiceLineId: inv.lines[0].id, quantity: '40' }]));
    const stats = (client: Client, from = '2024-01-01', to = '2024-12-31') => client.get(`/customs-stats?from=${from}&to=${to}`);
    expect(await ok(stats(finance))).toMatchObject({ claimed: '0', refunded: '0' }); // 草稿不算
    await ok(mark(inv));
    await ok(claimAct(c, 'SUBMIT', { on: today }));
    await ok(clerk.patch(`/shipments/${s.id}/logistics`, { version: (await ok(clerk.get(`/shipments/${s.id}`))).version, etd: '2024-05-11', eta: '2024-06-10' }));
    const quote = (name: string, chosen: boolean) => ({ id: randomUUID(), name, chosen, fees: [{ id: randomUUID(), type: 'FREIGHT', name: '海运费', currencyCode: 'CNY', amount: '900' }] });
    const k = await ok(clerk.post('/bookings', { id: randomUUID(), shipmentId: s.id, mode: 'FCL', containers: [{ type: '20GP', count: 1 }], freightTerm: 'COLLECT', blType: 'TELEX', forwarder: '丙货代', etd: '2024-05-11', eta: '2024-06-10', quotes: [quote('丙货代', true), quote('丁货代', false)] }));
    await ok(clerk.post(`/bookings/${k.id}/action`, { version: k.version, action: 'BOOK', on: today }));
    await ok(ctx.boss.post(`/bookings/${k.id}/bill`, { date: today, payeeName: '丙货代', lines: [{ id: randomUUID(), type: 'FREIGHT', name: '海运费', currencyCode: 'CNY', amount: '950' }] }));
    const seen = await ok(stats(finance));
    expect(seen).toMatchObject({
      count: 2, amount: '6350', claimed: '52', refunded: '0',
      months: [{ month: '2024-05', count: 1, amount: '2800', claimed: '52', refunded: '0' }, { month: '2024-06', count: 1, amount: '3550', claimed: '0' }],
      countries: [{ id: 'DE', count: 2, amount: '6350' }],
      goods: [{ id: HS, name: '不锈钢保温杯', count: 2, amount: '6350' }],
      forwarders: [{ name: '丙货代', asked: 1, won: 1, shipments: 1, days: '30', billed: '950' }, { name: '丁货代', asked: 1, won: 0, shipments: 0, days: null, billed: null }],
    });
    expect(await ok(stats(finance, '2024-06-01'))).toMatchObject({ count: 1, claimed: '0', forwarders: [] });
    const byClerk = await ok(stats(clerk));
    expect(byClerk).toMatchObject({ count: 2, forwarders: [{ name: '丙货代' }, { name: '丁货代' }] });
    expect(byClerk).not.toHaveProperty('claimed');
    expect(byClerk.months[0]).not.toHaveProperty('claimed');
    const bySales = await ok(stats(await ctx.as('SALES')));
    expect(bySales).toMatchObject({ count: 0, amount: '0', months: [], countries: [], goods: [] });
    expect(bySales).not.toHaveProperty('forwarders');
    expect((await stats(keeper)).status).toBe(403);
    expect(await failed(stats(finance, '2024-12-31', '2024-01-01'))).toEqual({ path: 'to', code: 'beforeDate' });
  });
});

describe('装柜资料和船期一览', () => {
  it('发货单的箱数、毛重以单子上的为准,外箱尺寸从产品带;体积空着时按尺寸算', async () => {
    const p = await goods({ qtyPerCarton: '10', cartonLength: '60', cartonWidth: '40', cartonHeight: '50', cartonVolume: null, cartonGrossWeight: '9', cartonNetWeight: null });
    expect(p.cartonVolume).toBe('0.12');
    expect(await failed(ctx.boss.post('/master/products', { ...p, id: randomUUID(), code: '', cartonLength: '0' }))).toEqual({ path: 'cartonLength', code: 'positive' });
    const s = await shipmentOf(await buyerOf(), [[p.id, '95', '10']]);
    expect(await ok(clerk.get(`/container-loading/shipments/${s.id}`))).toMatchObject({ code: s.code, lines: [{ productId: p.id, cartons: 10, length: '60', width: '40', height: '50', weight: '5.7', volume: '0.12' }] });
    expect(await ok(ctx.boss.get(`/container-loading/orders/${s.lines[0].orderId}`))).toMatchObject({ lines: [{ cartons: 10, weight: '9' }] });
    expect((await keeper.get(`/container-loading/orders/${s.lines[0].orderId}`)).status).toBe(403);
    expect((await ctx.boss.get(`/container-loading/boms/${s.id}`)).status).toBe(422);
    const sales = await ctx.as('SALES');
    expect((await sales.get(`/container-loading/orders/${s.lines[0].orderId}`)).status).toBe(404);
  });

  it('船期:开船、到港或整段在路上的都列出来,没有开船日期的单独数', async () => {
    const p = await goods();
    const at = (n: number) => new Date(Date.parse('2031-03-05') + n * 86_400_000).toISOString().slice(0, 10); // 星期三
    const dates: [string | null, string | null][] = [[at(0), at(20)], [at(-30), at(1)], [at(-40), at(90)], [at(-40), at(-12)], [at(60), at(80)]];
    const made: Json[] = [];
    const buyer = await buyerOf();
    for (const [etd, eta] of dates) {
      const s = await shipmentOf(buyer, [[p.id, '10', '10']]);
      made.push(await ok(clerk.patch(`/shipments/${s.id}/logistics`, { version: s.version, etd, eta })));
    }
    const none = (await ok(clerk.get('/sailings?today=2031-03-05&weeks=8'))).undated;
    await shipmentOf(buyer, [[p.id, '10', '10']]);
    const found = await ok(clerk.get('/sailings?today=2031-03-05&weeks=8'));
    expect(found).toMatchObject({ from: '2031-02-24', weeks: 8, undated: none + 1, more: false });
    expect(found.items.map((i: Json) => i.code).sort()).toEqual([made[0], made[1], made[2]].map((s) => s!.code).sort());
    const sales = await ctx.as('SALES');
    expect((await ok(sales.get('/sailings?today=2031-03-05&weeks=8'))).items).toEqual([]);
    expect((await keeper.get('/sailings')).status).toBe(403);
  });
});

describe('单证跟踪', () => {
  it('通知仓库就有清单,按开船日算期限;交齐以后发货单记交单日期', async () => {
    const buyer = await buyerOf();
    const p = await goods();
    await ok(ctx.boss.post('/stock/documents', { id: randomUUID(), kind: 'IN', date: today, remark: '期初', lines: [{ productId: p.id, locationId: shelf, quantity: '50', unitCost: '1' }] }));
    const s = await shipmentOf(buyer, [[p.id, '10', '10']]);
    let list = await ok(clerk.get(`/trade-documents/shipments/${s.id}`));
    expect(list.items.map((d: Json) => d.type).sort()).toEqual(['BL', 'CONTRACT', 'CUSTOMS', 'ENTRUSTMENT', 'FREIGHT_INVOICE', 'INVOICE', 'PACKING']);
    // 加一种,重复加不会多
    for (const _ of [1, 2]) list = await ok(clerk.post(`/trade-documents/shipments/${s.id}`, { types: ['ORIGIN'] }));
    expect(list.items).toHaveLength(8);
    expect(await failed(clerk.post(`/trade-documents/shipments/${s.id}`, { types: ['OTHER'] }))).toEqual({ path: 'name', code: 'required' });
    const now = await ok(clerk.get(`/shipments/${s.id}`));
    await ok(clerk.patch(`/shipments/${s.id}/logistics`, { version: now.version, etd: '2027-03-01' }));
    const bl = (await ok(clerk.get(`/trade-documents/shipments/${s.id}`))).items.find((d: Json) => d.type === 'BL');
    expect(bl.due).toBe('2027-03-04');
    expect((await ok(clerk.get(`/trade-documents?status=LATE&today=2027-03-05&q=${s.code}&type=BL`))).total).toBe(1);
    expect((await ok(clerk.get(`/trade-documents?status=LATE&today=2027-03-04&q=${s.code}&type=BL`))).total).toBe(0);
    const both = await Promise.all(['A', 'B'].map((docNo) => clerk.patch(`/trade-documents/${bl.id}`, { version: 1, status: 'GOT', docNo, gotOn: today })));
    expect(both.map((r) => r.status).sort()).toEqual([200, 409]);
    await ship(s);
    list = await ok(clerk.get(`/trade-documents/shipments/${s.id}`));
    const mine = list.items.filter((d: Json) => ['BL', 'INVOICE', 'PACKING', 'ORIGIN'].includes(d.type));
    const sent = await ok(clerk.post(`/trade-documents/shipments/${s.id}/send`, { items: mine.map((d: Json) => ({ id: d.id, version: d.version })), sentOn: today, courier: 'DHL', trackingNo: 'T1' }));
    expect(sent.docsReleasedOn).toBe(today);
    expect(sent.items.find((d: Json) => d.type === 'BL')).toMatchObject({ status: 'SENT', gotOn: today, trackingNo: 'T1' });
    // 同一个客户下一票,带出上次要过的单证
    const next = await shipmentOf(buyer, [[p.id, '5', '10']]);
    expect((await ok(clerk.get(`/trade-documents/shipments/${next.id}`))).items.map((d: Json) => d.type)).toContain('ORIGIN');
    await expect(ctx.db.tradeDocument.delete({ where: { id: bl.id } })).rejects.toThrow(/locked/);
  });
});

describe('进项发票', () => {
  it('收了货没开票的列出来;税额要对得上;重复的发票号不能录;作废后可以重录', async () => {
    const [vendor, p] = [await ctx.boss.make('suppliers', supplier()), await goods()];
    const po = await buy(vendor, p.id, '100', '11.3');
    const pending = async () => (await ok(finance.get(`/tax-invoices/pending?q=${po.code}`))).items[0];
    expect(await pending()).toMatchObject({ received: '1130', invoiced: '0', missing: '1130' });
    const line = { purchaseLineId: po.lines[0].id, productId: p.id, quantity: '60', amount: '600' };
    expect(await failed(invoice(vendor, [{ ...line, tax: '79.01' }]))).toEqual({ path: 'lines.0.tax', code: 'taxMismatch' });
    const rival = await ctx.boss.make('suppliers', supplier());
    expect(await failed(invoice(rival, [line]))).toEqual({ path: 'lines.0.purchaseLineId', code: 'reference' });
    const body = { id: randomUUID(), invoiceNo: '26000000000000009001' };
    const sent = await Promise.all([1, 2, 3].map(() => invoice(vendor, [{ ...line, id: '22222222-2222-4222-8222-222222222222' }], body)));
    expect(sent.map((r) => r.status)).toEqual([201, 201, 201]);
    const made = sent[0]!.body;
    expect(made).toMatchObject({ amount: '600', tax: '78', total: '678', usage: 'NONE' });
    expect(await pending()).toMatchObject({ invoiced: '678', missing: '452' });
    expect(await failed(invoice(vendor, [line], { invoiceNo: body.invoiceNo }))).toEqual({ path: 'invoiceNo', code: 'duplicate' });
    await expect(ctx.db.taxInvoice.update({ where: { id: made.id }, data: { amount: 1, total: 79 } })).rejects.toThrow(/locked/);
    const marked = await ok(mark(made));
    expect(marked.ok).toBe(true);
    expect((await mark(made)).status).toBe(409);
    const voided = await ok(finance.post(`/tax-invoices/${made.id}/void`, { version: 2, reason: '录错' }));
    expect(voided.status).toBe('VOID');
    expect(await pending()).toMatchObject({ missing: '1130' });
    // 多开的提醒,不拦
    const again = await ok(invoice(vendor, [{ ...line, quantity: '120', amount: '1200' }], { invoiceNo: body.invoiceNo }));
    expect(again.lines[0].over).toBe(true);
    const normal = await ok(invoice(vendor, [{ ...line, quantity: '1', amount: '10' }], { kind: 'NORMAL' }));
    expect(await failed(mark(normal))).toBe('normalNoRefund');
    const buyer = await ctx.as('PURCHASE');
    expect((await buyer.get(`/tax-invoices/${again.id}`)).status).toBe(200);
    expect((await invoice(vendor, [line], {}, buyer)).status).toBe(403);
  });

  it('导入前对一遍:录过没有、哪家供应商、每行是哪张采购单的货', async () => {
    const [vendor, rival, p] = [await ctx.boss.make('suppliers', { ...supplier(), taxNo: '91330000TEST88888X' }), await ctx.boss.make('suppliers', supplier()), await goods()];
    const [first, second] = [await buy(vendor, p.id, '100', '11.3'), await buy(vendor, p.id, '50', '11.3')];
    const name = first.lines[0].nameZh;
    const line = { nameZh: `*金属制品*${name}`, spec: '', quantity: '100', amount: '1000', tax: '130' };
    const entry = (invoiceNo: string, lines: Json[], extra: Json = {}) => ({ invoiceNo, kind: 'SPECIAL', date: today, sellerName: 'x', sellerTaxNo: '', lines, ...extra });
    const match = (invoices: Json[], client = finance) => client.post('/tax-invoices/match', { invoices });
    const old = await ok(invoice(rival, [{ productId: p.id, quantity: '1', amount: '10' }]));
    const found = (await ok(
      match([
        entry(old.invoiceNo, [line], { sellerName: rival.name }),
        entry('26000000000000008801', [line], { sellerTaxNo: ' 91330000test88888x ' }),
        // 第一张采购单已经配完,剩下的配第二张;超过没开票数量的不配
        entry('26000000000000008802', [{ ...line, quantity: '30', amount: '400', tax: '52' }, { ...line, quantity: '30', amount: '300', tax: '39' }], { sellerName: ` ${vendor.name} ` }),
        entry('26000000000000008803', [line], { sellerName: '没登记过的厂' }),
        entry('26000000000000008804', [{ ...line, nameZh: '运费', quantity: null }], { supplierId: vendor.id }),
      ]),
    )) as unknown as Json[];
    expect(found[0]).toMatchObject({ recordedId: old.id });
    expect(found[1]).toMatchObject({ recordedId: null, supplier: { id: vendor.id }, lines: [{ purchaseLineId: first.lines[0].id, productId: p.id, orderCode: first.code, sure: true, samePrice: true }] });
    expect(found[2]!.supplier.id).toBe(vendor.id);
    expect(found[2]!.lines[0]).toMatchObject({ purchaseLineId: second.lines[0].id, sure: false, samePrice: false });
    expect(found[2]!.lines[1]).toBeNull();
    expect(found[3]).toMatchObject({ supplier: null, lines: [null] });
    expect(found[4]).toMatchObject({ supplier: { id: vendor.id }, lines: [null] });
    expect((await match([entry('26000000000000008805', [line])], await ctx.as('PURCHASE'))).status).toBe(403);
  });
});

describe('出口退税', () => {
  it('外贸企业:发票不含税金额 × 退税率,分几次用加起来刚好;全流程到账', async () => {
    const [vendor, p] = [await ctx.boss.make('suppliers', supplier()), await goods()];
    const po = await buy(vendor, p.id, '30', '11.3');
    const s = await shipmentOf(await buyerOf(), [[p.id, '30', '10']]);
    const line = (quantity: string) => [{ id: randomUUID(), shipmentLineId: s.lines[0].id, hsCode: HS, nameZh: '不锈钢保温杯', quantity }];
    const [d1, d2] = [await ok(declare(s, line('10'))), await ok(declare(s, line('20')))];
    expect(await tracked(d1.code)).toMatchObject({ state: 'WAITING' });
    const [r1, r2] = [await ok(release(d1)), await ok(release(d2))];
    expect(await tracked(d1.code)).toMatchObject({ state: 'NO_INVOICE', claimBy: `${Number(today.slice(0, 4)) + 1}-04-30` });
    // 100 块分给 30 个,除不尽
    const inv = await ok(invoice(vendor, [{ purchaseLineId: po.lines[0].id, productId: p.id, quantity: '30', amount: '100' }]));
    expect(await tracked(d1.code)).toMatchObject({ state: 'READY', expected: '4.33' });
    const candidates = await ok(finance.get(`/refund-claims/candidates?declarationId=${d1.id}`));
    expect(candidates.lines[0].matches).toEqual([{ invoiceLineId: inv.lines[0].id, quantity: '10' }]);
    const use = (d: Json, quantity: string) => ({ declarationLineId: d.lines[0].id, invoiceLineId: inv.lines[0].id, quantity });
    expect(await failed(claim([use(r1, '11')]))).toEqual({ path: 'lines.0.quantity', code: 'overDeclared' });
    const body = { id: randomUUID() };
    const sent = await Promise.all([1, 2].map(() => claim([use(r1, '10')], body)));
    expect(new Set(sent.map((r) => r.body.code)).size).toBe(1);
    const one = sent[0]!.body;
    expect(one).toMatchObject({ base: '33.33', amount: '4.33', refund: '4.33', lost: '0', batchNo: '001' });
    // 同时把剩下的 20 个配两次,只有一次能成,拿到余数
    const both = await Promise.all([1, 2].map(() => claim([use(r2, '20')])));
    expect(both.map((r) => r.status).sort()).toEqual([201, 422]);
    const two = both.find((r) => r.status === 201)!.body;
    expect(two.base).toBe('66.67');
    // 配进申报的发票不能作废,报关单不能退回
    expect(await failed(finance.post(`/tax-invoices/${inv.id}/void`, { version: 1, reason: 'x' }))).toBe('invoiceClaimed');
    expect(await failed(act(r1, 'REOPEN', { note: 'x' }))).toBe('declarationClaimed');
    expect(await failed(claimAct(one, 'SUBMIT', { on: today }))).toBe('invoiceNotMarked');
    await ok(mark(inv));
    expect(await failed(claimAct(one, 'SUBMIT', { on: '2020-01-01' }))).toEqual({ path: 'on', code: 'beforePrevious' });
    const submitted = await ok(claimAct(one, 'SUBMIT', { on: today }));
    expect(await failed(mark({ ...inv, version: 2 }, 'NONE'))).toBe('invoiceClaimed');
    await expect(ctx.db.refundClaim.update({ where: { id: one.id }, data: { amount: 1, refund: 1 } })).rejects.toThrow(/locked/);
    expect(await failed(finance.patch(`/refund-claims/${one.id}`, { version: submitted.version, remark: 'x' }))).toBe('salesStatus');
    const filed = await ok(claimAct(submitted, 'FILE', { on: today, place: '档案柜 A3' }));
    const approved = await ok(claimAct(filed, 'APPROVE', { on: today }));
    expect(await failed(claimAct(approved, 'REFUND', { on: today, amount: '5' }))).toEqual({ path: 'amount', code: 'taxRefundTooMuch' });
    const twice = await Promise.all([1, 2].map(() => claimAct(approved, 'REFUND', { on: today, amount: '4.33' })));
    expect(twice.map((r) => r.status).sort()).toEqual([200, 409]);
    expect(await tracked(d1.code)).toMatchObject({ state: 'DONE', refunded: '4.33' });
    expect(await tracked(d2.code)).toMatchObject({ state: 'CLAIMED', claimed: '8.67' });
    // 申报明细:同一个关联号的出口和进货对应
    const lines = (client: Client) => client.post('/exports/claim-lines', { query: { claimId: one.id } });
    expect((await ok(lines(ctx.boss))).items).toMatchObject([
      { side: 'OUT', linkNo: '0001', declarationNo: r1.declarationNo, itemNo: 1, quantity: '10', currencyCode: 'USD', fob: '100', fobBase: '700', refundRate: '13' },
      { side: 'IN', linkNo: '0001', invoiceNo: inv.invoiceNo, supplierName: vendor.name, quantity: '10', base: '33.33', amount: '4.33' },
    ]);
    expect((await lines(clerk)).status).toBe(403);
    // 作废草稿以后可以重新申报
    await ok(claimAct(two, 'VOID', { note: '重做' }));
    expect(await tracked(d2.code)).toMatchObject({ state: 'READY' });
  });

  it('换汇成本:含税采购加国内费用减退税,除以离岸价;运费不算;没有看利润权限的人看不到', async () => {
    const [vendor, p] = [await ctx.boss.make('suppliers', supplier()), await goods()];
    const po = await buy(vendor, p.id, '100', '56.5');
    const s = await shipmentOf(await buyerOf(), [[p.id, '100', '10']]);
    const half = () => [{ id: randomUUID(), shipmentLineId: s.lines[0].id, hsCode: HS, nameZh: '不锈钢保温杯', quantity: '50' }];
    const [d] = [await ok(release(await ok(declare(s, half()))))];
    await ok(declare(s, half()));
    const fee = (type: string, amount: string) => ok(finance.post('/finance/expenses', { id: randomUUID(), date: today, type, payeeName: '示例货代', currencyCode: 'CNY', amount, shipmentId: s.id }));
    await fee('FREIGHT', '9999');
    await fee('CUSTOMS', '200');
    const row = async (client: Client) => (await ok(client.get(`/refund-claims/tracking?status=all&q=${d.code}`))).items[0];
    expect((await row(ctx.boss)).exchange).toBeNull(); // 发票没到
    const inv = await ok(invoice(vendor, [{ purchaseLineId: po.lines[0].id, productId: p.id, quantity: '100', amount: '5000' }]));
    // (5650 ÷ 2 + 200 ÷ 2 - 325) ÷ 500 = 5.2
    const expected = { bought: '2825', fee: '100', refund: '325', each: '5.2', rate: '7', loss: false };
    expect((await row(ctx.boss)).exchange).toEqual(expected);
    // 申报以后还是一样
    await ok(claim([{ declarationLineId: d.lines[0].id, invoiceLineId: inv.lines[0].id, quantity: '50' }]));
    expect((await row(ctx.boss)).exchange).toEqual(expected);
    await ctx.db.role.create({ data: { id: randomUUID(), code: 'REFUND_ONLY', nameZh: '只管退税', nameEn: 'Refund only', permissions: ['refund.view', 'customer.view', 'customer.viewAll'] } });
    expect(await row(await ctx.as('REFUND_ONLY'))).not.toHaveProperty('exchange');
  });

  it('退税率按出口日期和最长的编码找;低于发票税率的差额算成本;小规模发票从低', async () => {
    const hs = '9617009000';
    const [vendor, p] = [await ctx.boss.make('suppliers', supplier()), await goods({ hsCode: hs })];
    await buy(vendor, p.id, '20', '11.3');
    const d = await ok(release(await ok(declare(await shipmentOf(await buyerOf(), [[p.id, '20', '10']])))));
    expect(d.lines[0].refundRate).toBe('9');
    const [a, b] = [await ok(invoice(vendor, [{ productId: p.id, quantity: '10', amount: '1000' }])), await ok(invoice(vendor, [{ productId: p.id, quantity: '10', amount: '1000', taxRate: '1' }]))];
    const made = await ok(claim([a, b].map((i) => ({ declarationLineId: d.lines[0].id, invoiceLineId: i.lines[0].id, quantity: '10' }))));
    expect(made.lines.map((l: Json) => [l.refundRate, l.amount, l.lost])).toEqual([['9', '90', '40'], ['1', '10', '0']]);
    // 退税率改了,草稿要重新保存才能申报
    const tomorrow = new Date(Date.now() + 86_400_000).toISOString().slice(0, 10);
    for (const i of [a, b]) await ok(mark(i));
    await ctx.boss.make('refund-rates', { hsCode: hs, nameZh: '以后的', vatRate: '13', refundRate: '0', effectiveFrom: tomorrow });
    const rate = await ctx.boss.make('refund-rates', { hsCode: hs, nameZh: '今天起', vatRate: '13', refundRate: '6', effectiveFrom: today });
    expect(await failed(claimAct(made, 'SUBMIT', { on: today }))).toBe('claimStale');
    const saved = await ok(finance.patch(`/refund-claims/${made.id}`, { version: made.version }));
    expect(saved.refund).toBe('70');
    await ok(claimAct(saved, 'SUBMIT', { on: today }));
    expect(await failed(ctx.boss.post('/master/refund-rates', { id: randomUUID(), hsCode: hs, nameZh: '重复', vatRate: '13', refundRate: '6', effectiveFrom: today }))).toEqual({ path: 'effectiveFrom', code: 'duplicate' });
    expect(await failed(ctx.boss.patch(`/master/refund-rates/${rate.id}`, { version: rate.version, refundRate: '14' }))).toEqual({ path: 'refundRate', code: 'refundAboveVat' });
  });

  it('到账同时记进银行账户;登记错了撤回,银行那一笔一起作废', async () => {
    const p = await goods();
    const s = await shipmentOf(await buyerOf(), [[p.id, '10', '10']]);
    const d = await ok(release(await ok(declare(s))));
    const i = await ok(invoice(await ctx.boss.make('suppliers', supplier()), [{ productId: p.id, quantity: '10', amount: '1000' }]));
    await ok(mark(i));
    let c = await ok(claim([{ declarationLineId: d.lines[0].id, invoiceLineId: i.lines[0].id, quantity: '10' }]));
    for (const action of ['SUBMIT', 'APPROVE']) c = await ok(claimAct(c, action, { on: today }));
    const bank = (currencyCode: string) => ctx.boss.make('bank-accounts', { code: `TAX-${currencyCode}`, bankName: '示例银行', accountName: '远航', accountNo: `000${currencyCode}`, currencyCode });
    const [cny, usd] = [await bank('CNY'), await bank('USD')];
    const refund = { on: today, amount: '130' };
    expect(await failed(claimAct(c, 'REFUND', { ...refund, accountId: usd.id }))).toEqual({ path: 'accountId', code: 'bankCurrency' });
    // 同时点两次只记一笔
    const both = await Promise.all([1, 2].map(() => claimAct(c, 'REFUND', { ...refund, accountId: cny.id })));
    expect(both.map((r) => r.status).sort()).toEqual([200, 409]);
    c = both.find((r) => r.status === 200)!.body;
    const entries = () => ctx.db.bankEntry.findMany({ where: { accountId: cny.id }, orderBy: { code: 'asc' } });
    expect((await entries()).map((e) => [e.kind, e.type, e.amount.toFixed(), e.reference, e.status])).toEqual([['IN', 'TAX_REFUND', '130', c.code, 'VALID']]);
    expect(c.bankEntry).toMatchObject({ code: (await entries())[0]!.code, status: 'VALID' });
    expect(await failed(claimAct(c, 'UNREFUND'))).toEqual({ path: 'note', code: 'required' });
    c = await ok(claimAct(c, 'UNREFUND', { note: '金额登记错了' }));
    expect(c).toMatchObject({ status: 'APPROVED', refundedOn: null, refundedAmount: null, bankEntry: null });
    expect((await entries()).map((e) => e.status)).toEqual(['VOID']);
    // 不选账户就不记
    c = await ok(claimAct(c, 'REFUND', { on: today, amount: '120' }));
    expect([c.status, c.bankEntry, (await entries()).length]).toEqual(['REFUNDED', null, 1]);
  });

  it('金额小到要四舍五入时,分几次报关、分几次退税也不会超过总数', async () => {
    const p = await goods();
    const s = await shipmentOf(await buyerOf(), [[p.id, '4', '0.005']]); // 一共 0.02 美元
    const one = (l: Json) => [{ id: randomUUID(), shipmentLineId: l.id, hsCode: HS, nameZh: '不锈钢水杯', quantity: '1' }];
    const parts: Json[] = [];
    for (let i = 0; i < 4; i++) parts.push(await ok(release(await ok(declare(s, one(s.lines[0]))))));
    expect(parts.map((d) => d.total)).toEqual(['0.01', '0.01', '0', '0']);
    const i = await ok(invoice(await ctx.boss.make('suppliers', supplier()), [{ productId: p.id, quantity: '4', amount: '0.02' }]));
    const bases: string[] = [];
    for (const d of parts) bases.push((await ok(claim([{ declarationLineId: d.lines[0].id, invoiceLineId: i.lines[0].id, quantity: '1' }]))).base);
    expect(bases).toEqual(['0.01', '0.01', '0', '0']);
  });

  it('不配错产品、抵扣过的发票;没有退税率的不能申报', async () => {
    const [vendor, p, other] = [await ctx.boss.make('suppliers', supplier()), await goods(), await goods({ hsCode: '12345678' })];
    const s = await shipmentOf(await buyerOf(), [[p.id, '10', '10'], [other.id, '10', '10']]);
    const d = await ok(release(await ok(declare(s))));
    const [x, y] = [await ok(invoice(vendor, [{ productId: p.id, quantity: '10', amount: '100' }])), await ok(invoice(vendor, [{ productId: other.id, quantity: '10', amount: '100' }]))];
    const lineOf = (i: number, inv: Json) => ({ declarationLineId: d.lines[i].id, invoiceLineId: inv.lines[0].id, quantity: '10' });
    expect(await tracked(d.code)).toMatchObject({ state: 'NO_RATE' });
    expect(await failed(claim([lineOf(0, y)]))).toEqual({ path: 'lines.0.invoiceLineId', code: 'invoiceProduct' });
    expect(await failed(claim([lineOf(1, y)]))).toEqual({ path: 'lines.0.declarationLineId', code: 'refundRateMissing' });
    await ok(mark(x, 'DEDUCT'));
    expect(await failed(claim([lineOf(0, x)]))).toEqual({ path: 'lines.0.invoiceLineId', code: 'reference' });
    expect((await claim([lineOf(0, x)], {}, clerk)).status).toBe(403);
  });

  it('生产企业:离岸价 × 退税率,和留抵税额比较取小的', async () => {
    const p = await goods();
    const d = await ok(release(await ok(declare(await shipmentOf(await buyerOf(), [[p.id, '10', '10']])))));
    const setting = await ok(finance.get('/refund-claims/setting'));
    const both = await Promise.all([1, 2].map(() => finance.patch('/refund-claims/setting', { version: setting.version, method: 'MANUFACTURER' })));
    expect(both.map((r) => r.status).sort()).toEqual([200, 409]);
    const made = await ok(claim([{ declarationLineId: d.lines[0].id, quantity: '10' }], { creditBalance: '50' }));
    expect(made).toMatchObject({ method: 'MANUFACTURER', base: '700', amount: '91', refund: '50' });
    await ok(claimAct(made, 'SUBMIT', { on: today }));
    await ok(finance.patch('/refund-claims/setting', { version: setting.version + 1, method: 'TRADER' }));
  });
});
