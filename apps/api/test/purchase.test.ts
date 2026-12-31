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
