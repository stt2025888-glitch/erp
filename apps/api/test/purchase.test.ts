import { randomUUID } from 'node:crypto';
import { beforeAll, describe, expect, it } from 'vitest';
import { customer, product, supplier, useApp, type Client, type Json } from './helpers.js';

const ctx = useApp();
const today = new Date().toISOString().slice(0, 10);
let buyer: Client;
let keeper: Client;
let shelf: string;
let term: string;
let vendor: Json;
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
const order = (lines: Json[], extra: Json = {}): Json => ({
  id: randomUUID(), date: today, supplierId: vendor.id, currencyCode: 'CNY', paymentTermId: term, deliveryDate: today, lines: lines.map((l) => ({ id: randomUUID(), ...l })), ...extra,
});
const step = async (id: string, action: string, client = ctx.boss, note = '') => {
  const { version } = (await ctx.boss.get(`/purchase/orders/${id}`)).body;
  return client.post(`/purchase/orders/${id}/status`, { version, action, note });
};
/** 新建并生效一张采购单 */
const placed = async (lines: Json[], extra: Json = {}) => {
  const input = order(lines, extra);
  await ok(buyer.post('/purchase/orders', input));
  return ok(step(input.id, 'SUBMIT', buyer));
};
const receive = (po: Json, lines: Json[], extra: Json = {}, client = keeper) =>
  client.post(`/purchase/receiving/${po.id}/receive`, { id: randomUUID(), date: today, lines: lines.map((l) => ({ locationId: shelf, ...l })), ...extra });
const stockOf = async (id: string) => (await ctx.boss.get(`/stock/products/${id}`)).body;
const salesOrder = async (lines: Json[]) => {
  const c = await ctx.boss.make('customers', customer(meId, { currencyCode: 'CNY', tradeTerm: 'FOB', paymentTermId: term }));
  const id = randomUUID();
  await ok(ctx.boss.post('/sales/orders', { id, customerId: c.id, date: today, currencyCode: 'CNY', tradeTerm: 'FOB', paymentTermId: term, deliveryDate: today, lines: lines.map((l) => ({ id: randomUUID(), unitPrice: '100', ...l })) }));
  return ok(ctx.boss.post(`/sales/orders/${id}/status`, { version: 1, action: 'SUBMIT' }));
};

beforeAll(async () => {
  [buyer, keeper] = [await ctx.as('PURCHASE'), await ctx.as('WAREHOUSE')];
  meId = (await ctx.boss.get('/auth/me')).body.id;
  const w = await ctx.boss.make('warehouses', { code: 'WH1', nameZh: '主仓' });
  shelf = (await ctx.boss.make('locations', { warehouseId: w.id, code: 'A-01' })).id;
  term = (await ctx.boss.get('/lookups')).body.paymentTerms[0].id;
  vendor = await ctx.boss.make('suppliers', supplier());
});

describe('采购单', () => {
  it('金额由后端算,重复提交只建立一张', async () => {
    const p = await ctx.boss.make('products', product());
    const input = order([{ productId: p.id, quantity: '3', unitPrice: '0.335' }]);
    const results = await Promise.all([1, 2, 3].map(() => buyer.post('/purchase/orders', input)));
    expect(new Set(results.map((r) => r.body.code)).size).toBe(1);
    expect(results[0]!.body).toMatchObject({ total: '1.01', status: 'DRAFT', baseTotal: '1.01' }); // 1.005 四舍五入
  });

  it('缺内容不能提交;两个人同时改,后一个要重新载入', async () => {
    const p = await ctx.boss.make('products', product());
    const input = order([{ productId: p.id, quantity: '3', unitPrice: '1' }], { deliveryDate: null });
    await ok(buyer.post('/purchase/orders', input));
    expect(await failed(step(input.id, 'SUBMIT', buyer))).toEqual({ path: 'deliveryDate', code: 'required' });
    const results = await Promise.all(['甲', '乙'].map((remark) => buyer.patch(`/purchase/orders/${input.id}`, { version: 1, remark })));
    expect(results.map((r) => r.status).sort()).toEqual([200, 409]);
  });

  it('超过额度或单价为 0 要审批;采购员不能自己通过', async () => {
    const p = await ctx.boss.make('products', product());
    const { version } = (await ctx.boss.get('/purchase/settings')).body;
    expect((await buyer.patch('/purchase/settings', { version, approvalLimit: '1' })).status).toBe(403);
    await ok(ctx.boss.patch('/purchase/settings', { version, approvalLimit: '1000' }));
    const big = await placed([{ productId: p.id, quantity: '1001', unitPrice: '1' }]);
    expect([big.status, big.approvalReasons]).toEqual(['PENDING', ['LIMIT']]);
    expect((await step(big.id, 'APPROVE', buyer)).status).toBe(403);
    expect(await failed(receive(big, [{ lineId: big.lines[0].id, quantity: '1' }]))).toBe('purchaseNotOpen');
    expect((await ok(step(big.id, 'APPROVE'))).status).toBe('EFFECTIVE');
    expect((await placed([{ productId: p.id, quantity: '1', unitPrice: '0' }])).approvalReasons).toEqual(['ZERO_PRICE']);
    expect((await placed([{ productId: p.id, quantity: '1000', unitPrice: '1' }])).status).toBe('EFFECTIVE');
    await ok(ctx.boss.patch('/purchase/settings', { version: version + 1, approvalLimit: null }));
  });

  it('变更:收过货的行不能减到已收以下,也不能改价格', async () => {
    const p = await ctx.boss.make('products', product());
    const po = await placed([{ productId: p.id, quantity: '10', unitPrice: '5' }]);
    await ok(receive(po, [{ lineId: po.lines[0].id, quantity: '4' }]));
    const change = async (line: Json) => {
      const now = (await buyer.get(`/purchase/orders/${po.id}`)).body;
      return buyer.post(`/purchase/orders/${po.id}/change`, { id: randomUUID(), version: now.version, reason: '改数量', lines: [{ ...now.lines[0], ...line }] });
    };
    expect(await failed(change({ quantity: '3' }))).toEqual({ path: 'lines.0.quantity', code: 'lineReceived' });
    expect(await failed(change({ unitPrice: '6' }))).toEqual({ path: 'lines.0.unitPrice', code: 'lineReceived' });
    const after = await ok(change({ quantity: '8' }));
    expect([after.revision, after.total, after.changes[0].before.total]).toEqual([2, '40', '50']);
    expect(await failed(step(po.id, 'VOID', buyer, '不要了'))).toBe('purchaseReceived');
    // 数据库也不让直接改
    await expect(ctx.db.purchaseLine.updateMany({ where: { orderId: po.id }, data: { quantity: 1 } })).rejects.toThrow(/locked/);
  });
});

describe('收货', () => {
  it('分批收货,成本按当天汇率入库,收齐自动完成;超过溢短装不行', async () => {
    await ctx.boss.make('exchange-rates', { currencyCode: 'USD', date: today, rate: '7.1' });
    const p = await ctx.boss.make('products', product());
    const po = await placed([{ productId: p.id, quantity: '100', unitPrice: '2' }], { currencyCode: 'USD', tolerancePercent: '5' });
    const line = { lineId: po.lines[0].id };
    expect((await stockOf(p.id)).incoming).toBe('100');
    await ok(receive(po, [{ ...line, quantity: '40' }]));
    expect(await stockOf(p.id)).toMatchObject({ usable: '40', incoming: '60', value: '568.00', averageCost: '14.2000' });
    expect(await failed(receive(po, [{ ...line, quantity: '60' }, { ...line, quantity: '6' }]))).toEqual({ path: 'lines.1.quantity', code: 'overReceived' });
    const done = await ok(receive(po, [{ ...line, quantity: '65' }]));
    expect([done.status, done.lines[0].received]).toEqual(['DONE', '105']);
    expect((await stockOf(p.id)).incoming).toBe('0');
  });

  it('同一次收货重复提交只入库一次;两个人同时收,合计不会超过', async () => {
    const p = await ctx.boss.make('products', product());
    const po = await placed([{ productId: p.id, quantity: '10', unitPrice: '1' }]);
    const input = { id: randomUUID(), date: today, lines: [{ lineId: po.lines[0].id, locationId: shelf, quantity: '4' }] };
    await Promise.all([1, 2, 3].map(() => keeper.post(`/purchase/receiving/${po.id}/receive`, input)));
    expect((await stockOf(p.id)).usable).toBe('4');
    const results = await Promise.all([1, 2].map(() => receive(po, [{ lineId: po.lines[0].id, quantity: '4' }])));
    expect(results.map((r) => r.status).sort()).toEqual([201, 422]);
    expect((await stockOf(p.id)).usable).toBe('8');
  });

  it('仓库看不到采购价,采购员不能收货', async () => {
    const p = await ctx.boss.make('products', product());
    const po = await placed([{ productId: p.id, quantity: '10', unitPrice: '3.21' }]);
    for (const path of [`/purchase/receiving/${po.id}`, '/purchase/receiving', '/purchase/receiving?status=all']) {
      expect(JSON.stringify((await keeper.get(path)).body)).not.toMatch(/3\.21|unitPrice|total"?:"|currency/);
    }
    expect((await keeper.get(`/purchase/orders/${po.id}`)).status).toBe(403);
    expect((await keeper.get('/purchase/needs')).status).toBe(403);
    expect((await receive(po, [{ lineId: po.lines[0].id, quantity: '1' }], {}, buyer)).status).toBe(403);
    const res = await ok(receive(po, [{ lineId: po.lines[0].id, quantity: '1' }]));
    expect(JSON.stringify(res)).not.toMatch(/3\.21/);
    const [doc] = (await keeper.get(`/stock/documents?sourceId=${po.id}`)).body.items;
    expect(doc).toMatchObject({ kind: 'PURCHASE', sourceCode: po.code, partnerName: vendor.name });
    expect(JSON.stringify((await keeper.get(`/stock/documents/${doc.id}/history`)).body)).not.toMatch(/3\.21/);
  });

  it('要检验的批次先不能用,合格后才能用', async () => {
    const p = await ctx.boss.make('products', product({ trackBatch: true, type: 'MATERIAL' }));
    const po = await placed([{ productId: p.id, quantity: '10', unitPrice: '1' }]);
    await ok(receive(po, [{ lineId: po.lines[0].id, quantity: '10', batchNo: 'B1' }], { inspect: true }));
    expect(await stockOf(p.id)).toMatchObject({ usable: '0', hold: '10' });
    await ok(buyer.post('/stock/batches/inspect', { productId: p.id, batchNo: 'B1', version: 1, status: 'PASSED' }));
    expect(await stockOf(p.id)).toMatchObject({ usable: '10', hold: '0' });
  });

  it('退货按采购价扣库存;要补货的采购单重新打开;冲回后数量还原', async () => {
    const p = await ctx.boss.make('products', product());
    const po = await placed([{ productId: p.id, quantity: '10', unitPrice: '3' }]);
    const line = { lineId: po.lines[0].id, locationId: shelf };
    await ok(receive(po, [{ ...line, quantity: '10' }]));
    const back = (quantity: string, replace: boolean) =>
      keeper.post(`/purchase/receiving/${po.id}/return`, { id: randomUUID(), date: today, remark: '有划痕', replace, lines: [{ ...line, quantity }] });
    expect(await failed(back('11', false))).toEqual({ path: 'lines.0.quantity', code: 'overReturned' });
    const after = await ok(back('4', true));
    expect([after.status, after.lines[0].received]).toEqual(['EFFECTIVE', '6']);
    expect(await stockOf(p.id)).toMatchObject({ usable: '6', value: '18.00', incoming: '4' });
    const returned = (await keeper.get(`/stock/documents?sourceId=${po.id}&kind=PURCHASE_RETURN`)).body.items[0];
    expect(await failed(keeper.post(`/stock/documents/${returned.id}/reverse`, { id: randomUUID(), date: today, reason: 'x' }))).toBe('stockReverseAtSource');
    const restored = await ok(keeper.post(`/purchase/receiving/${po.id}/reverse/${returned.id}`, { id: randomUUID(), date: today, reason: '供应商不收' }));
    expect([restored.status, restored.lines[0].received]).toEqual(['DONE', '10']);
  });

  it('专门为订单买的货,收到就留给那张订单;退回时放开', async () => {
    const p = await ctx.boss.make('products', product());
    const so = await salesOrder([{ productId: p.id, quantity: '6' }]);
    const [demand] = (await buyer.get(`/purchase/options/demands/${p.id}`)).body as unknown as Json[];
    expect(demand).toMatchObject({ code: so.code, remaining: '6' });
    const po = await placed([{ productId: p.id, quantity: '10', unitPrice: '3', salesLineId: demand!.id }]);
    expect(po.lines[0].salesOrderCode).toBe(so.code);
    await ok(receive(po, [{ lineId: po.lines[0].id, quantity: '10' }]));
    expect(await stockOf(p.id)).toMatchObject({ reserved: '6', available: '4' });
    await ok(keeper.post(`/purchase/receiving/${po.id}/return`, { id: randomUUID(), date: today, remark: 'x', lines: [{ lineId: po.lines[0].id, locationId: shelf, quantity: '7' }] }));
    expect(await stockOf(p.id)).toMatchObject({ usable: '3', reserved: '3', available: '0' });
  });
});

describe('缺料', () => {
  it('按 BOM 一层层展开,减去库存和在途', async () => {
    const [cup, lid, steel, box] = [
      await ctx.boss.make('products', product({ code: 'NEED-CUP' })),
      await ctx.boss.make('products', product({ code: 'NEED-LID', type: 'SEMI' })),
      await ctx.boss.make('products', product({ code: 'NEED-STEEL', type: 'MATERIAL', unitCode: 'KG' })),
      await ctx.boss.make('products', product({ code: 'NEED-BOX', type: 'PACKAGING' })),
    ];
    const bom = async (productId: string, lines: Json[]) => {
      const id = randomUUID();
      const b = await ok(ctx.boss.post('/boms', { id, productId, outputQty: '1', lines: lines.map((l) => ({ id: randomUUID(), scrapPercent: '0', ...l })), operations: [] }));
      await ok(ctx.boss.post(`/boms/${id}/status`, { version: b.version, action: 'ACTIVATE' }));
    };
    await bom(lid!.id, [{ productId: steel!.id, quantity: '0.1' }]);
    await bom(cup!.id, [{ productId: lid!.id, quantity: '1' }, { productId: steel!.id, quantity: '0.5' }, { productId: box!.id, quantity: '1' }]);
    const so = await salesOrder([{ productId: cup!.id, quantity: '100' }]);
    const stockIn = (productId: string, quantity: string) =>
      ok(keeper.post('/stock/documents', { id: randomUUID(), kind: 'IN', date: today, remark: 'x', lines: [{ productId, locationId: shelf, quantity }] }));
    await stockIn(cup!.id, '20'); // 只要再做 80
    await stockIn(lid!.id, '30'); // 盖子再做 50
    await placed([{ productId: steel!.id, quantity: '15', unitPrice: '10' }]);
    const needs = (await buyer.get('/purchase/needs')).body as unknown as Json[];
    const of = (p: Json) => needs.find((n) => n.id === p.id)!;
    expect(of(cup!)).toMatchObject({ needed: '100', stock: '20', shortage: '80', make: true, orders: [so.code] });
    expect(of(lid!)).toMatchObject({ needed: '80', shortage: '50', make: true });
    expect(of(steel!)).toMatchObject({ needed: '45', incoming: '15', shortage: '30', make: false }); // 80×0.5 + 50×0.1
    expect(of(steel!).last).toMatchObject({ supplierId: vendor.id, unitPrice: '10' });
    expect(of(box!)).toMatchObject({ shortage: '80', minimum: '0', last: null });

    // 安全库存:出完单还要留下这么多;没有订单要用的也列出来
    const foam = await ctx.boss.make('products', product({ code: 'NEED-FOAM', type: 'MATERIAL', minStock: '40' }));
    await ok(ctx.boss.patch(`/master/products/${steel!.id}`, { version: 1, minStock: '25' }));
    await stockIn(foam.id, '10');
    const again = (await buyer.get('/purchase/needs')).body as unknown as Json[];
    expect(again.find((n) => n.id === steel!.id)).toMatchObject({ needed: '70', minimum: '25', shortage: '55' });
    expect(again.find((n) => n.id === foam.id)).toMatchObject({ needed: '40', minimum: '40', stock: '10', shortage: '30', date: null, orders: [] });
    // 现存量能单独筛出低于安全库存的;补够了就不再列
    const low = async () => ((await ok(keeper.get('/stock/products?show=low'))).items as Json[]).map((p) => p.id).sort();
    expect(await low()).toEqual([steel!.id, foam.id].sort());
    await stockIn(foam.id, '30');
    expect(await low()).toEqual([steel!.id]);
    expect((await ctx.boss.post('/master/products', { id: randomUUID(), ...product({ code: 'NEED-BAD', minStock: '-1' }) })).status).toBe(422);
  });
});

describe('询价比价', () => {
  const request = (lines: Json[], extra: Json = {}): Json => ({ id: randomUUID(), date: today, lines: lines.map((l) => ({ id: randomUUID(), ...l })), ...extra });
  const quote = (supplierId: string, lines: Json[], extra: Json = {}): Json => ({ id: randomUUID(), supplierId, date: today, currencyCode: 'CNY', lines, ...extra });
  const setup = async (quantities: string[]) => {
    const goods = await Promise.all(quantities.map(() => ctx.boss.make('products', product())));
    const input = request(goods.map((p, i) => ({ productId: p.id, quantity: quantities[i] })), { remark: '含税含运' });
    return { goods, input, doc: await ok(buyer.post('/purchase/requests', input)) };
  };

  it('问几家、按本位币比价,定了以后一家一张采购单草稿,重复提交不多建', async () => {
    const other = await ctx.boss.make('suppliers', supplier({ currencyCode: 'USD' }));
    await ctx.boss.make('exchange-rates', { date: '2026-01-01', currencyCode: 'USD', rate: '7.1' });
    const { goods, input, doc } = await setup(['100', '40']);
    const [a, b] = input.lines;
    expect(doc).toMatchObject({ status: 'OPEN', remark: '含税含运', lines: [{ productCode: goods[0]!.code, quantity: '100' }, {}], quotes: [] });
    expect((await ok(buyer.post('/purchase/requests', input))).code).toBe(doc.code);

    const path = `/purchase/requests/${input.id}`;
    const first = quote(vendor.id, [{ lineId: a.id, unitPrice: '8' }, { lineId: b.id, unitPrice: '5', moq: '50' }], { leadDays: 10, charges: '200' });
    await ok(buyer.post(`${path}/quotes`, first));
    await ok(buyer.post(`${path}/quotes`, first));
    const second = quote(other.id, [{ lineId: a.id, unitPrice: '1' }], { currencyCode: 'USD' });
    let now = await ok(buyer.post(`${path}/quotes`, second));
    expect(now.quotes).toHaveLength(2);
    expect(now.quotes[0]).toMatchObject({ baseTotal: '1200', prices: expect.arrayContaining([expect.objectContaining({ lineId: b.id, baseAmount: '200', belowMoq: true })]) });
    expect(now.quotes[1]).toMatchObject({ rate: '7.1', baseTotal: '710', prices: [{ basePrice: '7.1', baseAmount: '710', belowMoq: false }] });

    // 有人报过价,数量就不能改了;备注可以
    expect(await failed(buyer.patch(path, { ...input, version: now.version, lines: [a] }))).toBe('requestQuoted');
    now = await ok(buyer.patch(path, { ...input, version: now.version, remark: '要防水' }));
    expect(await failed(buyer.patch(path, { ...input, version: now.version - 1 }))).toBe('conflict');

    const award = { version: now.version, date: today, orders: [{ id: randomUUID(), quoteId: second.id, lineIds: [a.id] }, { id: randomUUID(), quoteId: first.id, lineIds: [b.id] }] };
    const done = await ok(buyer.post(`${path}/award`, award));
    expect(done).toMatchObject({ status: 'DONE', lines: [{ quoteId: second.id, orderId: award.orders[0]!.id }, { quoteId: first.id }] });
    await ok(buyer.post(`${path}/award`, award));
    const po = await ok(buyer.get(`/purchase/orders/${award.orders[1]!.id}`));
    expect(po).toMatchObject({ status: 'DRAFT', supplierId: vendor.id, currencyCode: 'CNY', lines: [{ quantity: '40', unitPrice: '5' }] });
    expect(po.internalNote).toContain(doc.code);
    expect(po.internalNote).toContain('200 CNY');
    expect(new Date(po.deliveryDate).getTime() - new Date(today).getTime()).toBe(10 * 86_400_000);
    expect(await failed(buyer.post(`${path}/quotes`, quote(vendor.id, [{ lineId: a.id, unitPrice: '1' }])))).toBe('requestClosed');
    expect((await ok(buyer.get(`${path}/history`))).map((h: Json) => h.action)).toEqual(['CONVERT', 'UPDATE', 'QUOTE', 'QUOTE', 'CREATE']);
  });

  it('同一家重新报价,旧的作废;没报的货不能定给这一家', async () => {
    const { input } = await setup(['10', '20']);
    const [a, b] = input.lines;
    const path = `/purchase/requests/${input.id}`;
    const old = quote(vendor.id, [{ lineId: a.id, unitPrice: '9' }]);
    await ok(buyer.post(`${path}/quotes`, old));
    const fresh = quote(vendor.id, [{ lineId: a.id, unitPrice: '8.5' }]);
    const now = await ok(buyer.post(`${path}/quotes`, fresh));
    expect([now.quotes.map((q: Json) => q.id), now.old.map((q: Json) => q.id)]).toEqual([[fresh.id], [old.id]]);
    const award = (quoteId: string, lineIds: string[]) => buyer.post(`${path}/award`, { version: now.version, date: today, orders: [{ id: randomUUID(), quoteId, lineIds }] });
    expect(await failed(award(old.id, [a.id]))).toMatchObject({ code: 'reference' });
    expect(await failed(award(fresh.id, [a.id, b.id]))).toMatchObject({ code: 'reference' });
    expect((await ok(buyer.get(`/purchase/orders?q=${now.lines[0].productCode}`))).total).toBe(0);
    // 数据库也拦着改报价
    await expect(ctx.db.supplierQuote.update({ where: { id: fresh.id }, data: { remark: 'x' } })).rejects.toThrow('locked');
    await expect(ctx.db.supplierQuoteLine.updateMany({ where: { quoteId: fresh.id }, data: { unitPrice: '1' } })).rejects.toThrow('locked');
    const voided = await ok(buyer.post(`${path}/quotes/${fresh.id}/void`, { version: now.version }));
    expect(voided.quotes).toEqual([]);
  });

  it('两个人同时定,只成功一次;不买了要写原因;没权限的看不到', async () => {
    const { input } = await setup(['10']);
    const path = `/purchase/requests/${input.id}`;
    const q = quote(vendor.id, [{ lineId: input.lines[0].id, unitPrice: '3' }]);
    const now = await ok(buyer.post(`${path}/quotes`, q));
    const results = await Promise.all([1, 2].map(() => buyer.post(`${path}/award`, { version: now.version, date: today, orders: [{ id: randomUUID(), quoteId: q.id, lineIds: [input.lines[0].id] }] })));
    expect(results.map((r) => r.status).sort()).toEqual([200, 409]);

    const { input: next, doc } = await setup(['10']);
    const at = `/purchase/requests/${next.id}/status`;
    expect(await failed(buyer.post(at, { version: doc.version, action: 'CLOSE' }))).toMatchObject({ path: 'reason' });
    const closed = await ok(buyer.post(at, { version: doc.version, action: 'CLOSE', reason: '客户取消了' }));
    expect(closed).toMatchObject({ status: 'CLOSED', reason: '客户取消了' });
    await ok(buyer.post(at, { version: closed.version, action: 'REOPEN' }));
    expect((await keeper.get('/purchase/requests')).status).toBe(403);
    expect((await ok(buyer.get(`/purchase/requests?q=${doc.code}`))).items).toMatchObject([{ code: doc.code, lineCount: 1, suppliers: [] }]);
  });
});

describe('供应商表现', () => {
  it('收齐的日期不晚于交货日才算准时;退货和来料不合格都算进去', async () => {
    const day = (n: number) => new Date(Date.now() + n * 86_400_000).toISOString().slice(0, 10);
    const [p, v] = [await ctx.boss.make('products', product()), await ctx.boss.make('suppliers', supplier())];
    const buy = (quantity: string, dates: { date: string; deliveryDate: string }) => placed([{ productId: p.id, quantity, unitPrice: '2' }], { supplierId: v.id, tolerancePercent: '0', ...dates });
    const got = (po: Json, quantity: string, date: string) => ok(receive(po, [{ lineId: po.lines[0].id, quantity }], { date }));
    // 准时;晚 3 天收齐;到期了还差一半;还没到交货日
    const a = await buy('100', { date: day(-20), deliveryDate: day(-10) });
    await got(a, '60', day(-12));
    await got(a, '40', day(-10));
    const b = await buy('100', { date: day(-20), deliveryDate: day(-10) });
    await got(b, '90', day(-11));
    await got(b, '10', day(-7));
    const c = await buy('100', { date: day(-20), deliveryDate: day(-5) });
    await got(c, '50', day(-6));
    await buy('50', { date: day(-20), deliveryDate: day(30) });
    await ok(ctx.boss.post('/inspections', { id: randomUUID(), kind: 'INCOMING', sourceId: a.id, productId: p.id, lotQuantity: '100', date: today, inspector: '李', level: 'II', aqlMajor: '2.5', aqlMinor: '4.0', checks: [{ name: '外观', result: 'OK' }], defects: [] }).then(async (r) => ctx.boss.post(`/inspections/${r.body.id}/finish`, { version: 1, result: 'FAIL', conclusion: '生锈' })));
    const row = async (extra = '') => (await ok(buyer.get(`/purchase/performance?from=${day(-30)}&to=${day(0)}&q=${v.code}${extra}`))).items[0];
    expect(await row()).toMatchObject({ orders: 4, amount: '700', onTime: 1, late: 2, onTimePercent: '33.3', lateDays: '4', inspections: 1, failed: 1, returnPercent: '0' });
    expect((await ok(buyer.get(`/purchase/performance?from=${day(-30)}&to=${day(0)}&sort=late`))).totals.failed).toBe(1);
    expect((await keeper.get(`/purchase/performance?from=${today}&to=${today}`)).status).toBe(403);
  });
});

describe('采购价', () => {
  it('比上次贵太多要审批,不同币种折成本位币比;变更只看改过价格的行;历史里有报价', async () => {
    const p = await ctx.boss.make('products', product());
    const setting = (await ctx.boss.get('/purchase/settings')).body;
    await ok(ctx.boss.patch('/purchase/settings', { ...setting, priceRiseLimit: '5' }));
    const buy = (unitPrice: string, extra: Json = {}) => placed([{ productId: p.id, quantity: '10', unitPrice }], extra);
    expect((await buy('10')).status).toBe('EFFECTIVE');
    expect((await buy('10.5')).status).toBe('EFFECTIVE');
    const dear = await buy('11.03');
    expect([dear.status, dear.approvalReasons]).toEqual(['PENDING', ['PRICE_UP']]);
    await ok(step(dear.id, 'APPROVE'));
    // 改数量不算涨价
    const now = (await buyer.get(`/purchase/orders/${dear.id}`)).body;
    await ctx.db.purchaseSetting.update({ where: { id: 1 }, data: { priceRiseLimit: '0' } });
    const changed = await ok(buyer.post(`/purchase/orders/${dear.id}/change`, { id: randomUUID(), version: now.version, reason: '多买点', lines: [{ ...now.lines[0], quantity: '12' }] }));
    expect(changed.lines[0].quantity).toBe('12');
    await ctx.db.purchaseSetting.update({ where: { id: 1 }, data: { priceRiseLimit: null } });
    await ctx.boss.make('exchange-rates', { currencyCode: 'EUR', date: today, rate: '8' });
    await buy('2', { currencyCode: 'EUR' });
    const history = (await ok(buyer.get(`/purchase/prices/${p.id}`))).items as Json[];
    expect(history.map((h) => [h.kind, h.unitPrice, h.price])).toEqual(expect.arrayContaining([['ORDER', '2', '16'], ['ORDER', '11.03', '11.03']]));
    expect((await keeper.get(`/purchase/prices/${p.id}`)).status).toBe(403);
  });
});
