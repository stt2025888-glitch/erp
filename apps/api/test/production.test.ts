import { randomUUID } from 'node:crypto';
import { beforeAll, describe, expect, it } from 'vitest';
import { customer, product, supplier, useApp, type Client, type Json } from './helpers.js';

const ctx = useApp();
const today = new Date().toISOString().slice(0, 10);
let maker: Client;
let keeper: Client;
let finance: Client;
let shelf: string;
let term: string;
let meId: string;
let plater: Json;
let n = 0;

const ok = async (sent: Promise<{ status: number; body: Json }>) => {
  const res = await sent;
  if (res.status >= 300) throw new Error(`${res.status} ${JSON.stringify(res.body)}`);
  return res.body;
};
const failed = async (sent: Promise<{ status: number; body: Json }>) => {
  const res = await sent;
  return res.body?.fields?.[0] ?? res.body?.code ?? res.status;
};
const make = (type: string, extra: Json = {}) => ctx.boss.make('products', product({ code: `P-${type}-${++n}`, type, nameZh: `${type}${n}`, ...extra }));
const stockIn = (productId: string, quantity: string, unitCost: string, extra: Json = {}) =>
  ok(ctx.boss.post('/stock/documents', { id: randomUUID(), kind: 'IN', date: today, remark: '期初', lines: [{ productId, locationId: shelf, quantity, unitCost, ...extra }] }));
/** 灯:每个用 2 片钢板(按批次)和 1 个纸盒;冲压自己做,电镀外加工,每个 0.5 元 */
const lampWithBom = async () => {
  const [lamp, steel, box] = [await make('FINISHED', { trackBatch: true }), await make('MATERIAL', { trackBatch: true }), await make('PACKAGING')];
  const [press, plate] = [randomUUID(), randomUUID()];
  const id = randomUUID();
  await ok(
    ctx.boss.post('/boms', {
      id, productId: lamp.id, outputQty: '1',
      operations: [{ id: press, name: '冲压', type: 'INHOUSE' }, { id: plate, name: '电镀', type: 'OUTSOURCED', supplierId: plater.id }],
      lines: [{ id: randomUUID(), productId: steel.id, quantity: '2', scrapPercent: '0', operationId: press }, { id: randomUUID(), productId: box.id, quantity: '1', scrapPercent: '0' }],
    }),
  );
  let bom = (await ctx.boss.get(`/boms/${id}`)).body;
  await ok(ctx.boss.post(`/boms/${id}/fees`, { version: bom.version, fees: [{ id: press, unitFee: '0.2', currencyCode: 'CNY' }, { id: plate, unitFee: '0.5', currencyCode: 'CNY' }] }));
  bom = (await ctx.boss.get(`/boms/${id}`)).body;
  await ok(ctx.boss.post(`/boms/${id}/status`, { version: bom.version, action: 'ACTIVATE' }));
  return { lamp, steel, box };
};
const orderInput = async (lamp: Json, quantity: string, extra: Json = {}): Promise<Json> => {
  const { bomId, materials, operations } = (await maker.get(`/production/orders/options/plan/${lamp.id}?quantity=${quantity}`)).body;
  return { id: randomUUID(), date: today, dueDate: today, productId: lamp.id, quantity, bomId, materials, operations, ...extra };
};
const step = async (id: string, action: string, note = '', client = maker) => {
  const { version } = (await maker.get(`/production/orders/${id}`)).body;
  return client.post(`/production/orders/${id}/status`, { version, action, note });
};
const release = async (lamp: Json, quantity: string, extra: Json = {}) => {
  const input = await orderInput(lamp, quantity, extra);
  await ok(maker.post('/production/orders', input));
  return ok(step(input.id, 'RELEASE'));
};
const report = (o: Json, op: number, kind: string, quantity: string, scrap = '0') =>
  maker.post(`/production/orders/${o.id}/reports`, { id: randomUUID(), operationId: o.operations[op].id, kind, date: today, quantity, scrap });
const issue = (o: Json, lines: [number, string, string?][], extra: Json = {}, path = 'issue') =>
  keeper.post(`/production/orders/${o.id}/${path}`, {
    id: randomUUID(), date: today, lines: lines.map(([i, quantity, batchNo]) => ({ materialId: o.materials[i].id, locationId: shelf, quantity, batchNo })), ...extra,
  });
const finish = (o: Json, quantity: string, batchNo: string, extra: Json = {}) =>
  keeper.post(`/production/orders/${o.id}/finish`, { id: randomUUID(), date: today, lines: [{ locationId: shelf, quantity, batchNo }], ...extra });
const valueOf = async (id: string) => (await ctx.boss.get(`/stock/products/${id}`)).body;

beforeAll(async () => {
  [maker, keeper, finance] = [await ctx.as('PRODUCTION'), await ctx.as('WAREHOUSE'), await ctx.as('FINANCE')];
  meId = (await ctx.boss.get('/auth/me')).body.id;
  const w = await ctx.boss.make('warehouses', { code: 'WH1', nameZh: '主仓' });
  shelf = (await ctx.boss.make('locations', { warehouseId: w.id, code: 'A-01' })).id;
  term = (await ctx.boss.get('/lookups')).body.paymentTerms[0].id;
  plater = await ctx.boss.make('suppliers', supplier({ code: 'PLATE', name: '光华电镀厂', isSubcontract: true }));
  await ctx.boss.make('exchange-rates', { currencyCode: 'USD', date: today, rate: '7' });
});

describe('生产单', () => {
  it('按 BOM 算出用料和工序,重复提交只有一张;缺料里算“在做”,改为缺原料', async () => {
    const { lamp, steel, box } = await lampWithBom();
    const input = await orderInput(lamp, '100');
    expect(input.materials.map((m: Json) => m.required)).toEqual(['200', '100']);
    const [a, b] = await Promise.all([maker.post('/production/orders', input), maker.post('/production/orders', input)]);
    expect([a.status, b.status]).toEqual([201, 201]);
    expect(a.body.code).toBe(b.body.code);
    expect(a.body.materials[0]).toMatchObject({ required: '200', issued: '0', shortage: '200' });
    await ok(step(input.id, 'RELEASE'));
    const needs = (await ctx.boss.get('/purchase/needs')).body as unknown as Json[];
    expect(needs.find((x) => x.id === steel.id)).toMatchObject({ needed: '200', shortage: '200', orders: [a.body.code] });
    expect(needs.find((x) => x.id === box.id)).toMatchObject({ shortage: '100' });
    expect(needs.find((x) => x.id === lamp.id)).toBeUndefined();
  });

  it('为订单做的:订单缺的数量扣掉在做的;完工自动留给订单', async () => {
    const { lamp, steel, box } = await lampWithBom();
    const buyer = await ctx.boss.make('customers', customer(meId, { currencyCode: 'USD', tradeTerm: 'FOB', paymentTermId: term }));
    const id = randomUUID();
    await ok(ctx.boss.post('/sales/orders', { id, customerId: buyer.id, date: today, currencyCode: 'USD', tradeTerm: 'FOB', paymentTermId: term, deliveryDate: today, lines: [{ id: randomUUID(), productId: lamp.id, quantity: '100', unitPrice: '10' }] }));
    const order = await ok(ctx.boss.post(`/sales/orders/${id}/status`, { version: 1, action: 'SUBMIT' }));
    const demands = (await maker.get(`/production/orders/options/demands/${lamp.id}`)).body;
    expect(demands).toEqual([{ id: order.lines[0].id, code: order.code, deliveryDate: today, remaining: '100', unitCode: 'PCS' }]);
    await stockIn(steel.id, '200', '3', { batchNo: 'S1' });
    await stockIn(box.id, '100', '1');
    const mo = await release(lamp, '60', { salesLineId: order.lines[0].id });
    expect(mo.salesOrderCode).toBe(order.code);
    const need = (await ctx.boss.get('/purchase/needs')).body.find((x: Json) => x.id === lamp.id);
    expect(need).toMatchObject({ needed: '100', making: '60', shortage: '40' });
    await ok(issue(mo, [[0, '120', 'S1'], [1, '60']]));
    await ok(report(mo, 0, 'REPORT', '60'));
    await ok(report(mo, 1, 'SEND', '60'));
    await ok(report(mo, 1, 'RECEIVE', '60'));
    await ok(finish(mo, '60', 'L1'));
    const progress = (await ctx.boss.get(`/stock/orders/${order.id}`)).body;
    expect(progress.lines[0].reserved).toBe('60');
    expect(progress.production).toMatchObject([{ code: mo.code, quantity: '60', finished: '60' }]);
  });

  it('后一道不能多过前一道的合格数;报废后可以从第一道补做', async () => {
    const { lamp } = await lampWithBom();
    const mo = await release(lamp, '100');
    expect(await failed(report(mo, 0, 'REPORT', '101'))).toMatchObject({ code: 'reportOverOrder' });
    await ok(report(mo, 0, 'REPORT', '95', '5'));
    expect(await failed(report(mo, 1, 'SEND', '96'))).toMatchObject({ code: 'reportOverPrevious' });
    expect(await failed(report(mo, 1, 'REPORT', '10'))).toMatchObject({ path: 'kind' }); // 外加工要用发出和收回
    await ok(report(mo, 1, 'SEND', '95'));
    expect(await failed(report(mo, 1, 'RECEIVE', '90', '6'))).toMatchObject({ code: 'receiveOverSent' });
    let now = await ok(report(mo, 1, 'RECEIVE', '90', '2'));
    expect(now.operations[1]).toMatchObject({ sent: '95', good: '90', scrap: '2', outside: '3', open: '0' });
    now = await ok(report(mo, 0, 'REPORT', '7')); // 补做报废的 5 + 2
    expect(now.operations[0].open).toBe('0');
    expect(await failed(report(mo, 0, 'REPORT', '1'))).toMatchObject({ code: 'reportOverOrder' });
    // 作废前一道的报工会让后一道多出来,要拦下
    const first = now.reports.find((r: Json) => r.quantity === '95' && r.kind === 'REPORT');
    expect(await failed(maker.post(`/production/orders/${mo.id}/reports/${first.id}/void`, { reason: '报错了' }))).toBe('reportOverPrevious');
    const extra = now.reports.find((r: Json) => r.quantity === '7');
    now = await ok(maker.post(`/production/orders/${mo.id}/reports/${extra.id}/void`, { reason: '报错了' }));
    expect(now.operations[0].good).toBe('95');
  });

  it('两个人同时报工,加起来不会超过', async () => {
    const { lamp } = await lampWithBom();
    const mo = await release(lamp, '100');
    const results = await Promise.all([report(mo, 0, 'REPORT', '60'), report(mo, 0, 'REPORT', '60')]);
    expect(results.map((r) => r.status).sort()).toEqual([201, 422]);
    const input = { id: randomUUID(), operationId: mo.operations[0].id, kind: 'REPORT', date: today, quantity: '10', scrap: '0' };
    await Promise.all([maker.post(`/production/orders/${mo.id}/reports`, input), maker.post(`/production/orders/${mo.id}/reports`, input)]);
    expect((await maker.get(`/production/orders/${mo.id}`)).body.operations[0].good).toBe('70');
  });
});

describe('领料、完工和成本', () => {
  it('成本 = 领的料 + 加工费;多领的要写原因,完成时差额调进库存成本', async () => {
    const { lamp, steel, box } = await lampWithBom();
    await stockIn(steel.id, '300', '3', { batchNo: 'S1' });
    await stockIn(box.id, '200', '1');
    const mo = await release(lamp, '100');
    expect(await failed(finish(mo, '10', 'L1'))).toMatchObject({ code: 'finishOverGood' });
    await ok(report(mo, 0, 'REPORT', '100'));
    await ok(report(mo, 1, 'SEND', '100'));
    await ok(report(mo, 1, 'RECEIVE', '100'));
    expect(await failed(finish(mo, '10', 'L1'))).toBe('finishNoIssue');
    await ok(issue(mo, [[0, '200', 'S1'], [1, '100']]));
    expect(await failed(issue(mo, [[0, '10', 'S1']]))).toMatchObject({ path: 'remark', code: 'issueOver' });
    await ok(finish(mo, '40', 'L1'));
    // 每个:2 × 3 + 1 + 0.2 + 0.5 = 7.7
    expect(await valueOf(lamp.id)).toMatchObject({ value: '308.00', averageCost: '7.7000' });
    await ok(issue(mo, [[0, '10', 'S1']], { remark: '压坏了 5 个' }));
    await ok(issue(mo, [[0, '4', 'S1']], { remark: '多的退回' }, 'return'));
    expect(await failed(issue(mo, [[0, '300', 'S1']], {}, 'return'))).toMatchObject({ code: 'overIssued' });
    await ok(finish(mo, '30', 'L2'));
    const early = (await finance.get(`/production/orders/${mo.id}/cost`)).body;
    expect(early).toMatchObject({ material: '718.00', fee: '70.00', absorbed: '539.00', left: '249.00' });
    // 只做了 70 个就结束:加工费按做好的 100 个算,差额调进还在库的产品
    await ok(step(mo.id, 'COMPLETE'));
    expect(await valueOf(lamp.id)).toMatchObject({ value: '788.00' });
    expect((await finance.get(`/production/orders/${mo.id}/cost`)).body.left).toBe('0.00');
    expect(await failed(finish(mo, '1', 'L2'))).toBe('productionNotOpen');
    await ok(step(mo.id, 'REOPEN', '还要接着做'));
    expect(await valueOf(lamp.id)).toMatchObject({ value: '539.00' });
    await ok(finish(mo, '30', 'L2'));
    expect(await valueOf(lamp.id)).toMatchObject({ value: '788.00', averageCost: '7.8800' }); // 最后一批带走剩下的料钱
    expect(await failed(finish(mo, '1', 'L2'))).toMatchObject({ code: 'finishOverGood' });
  });

  it('外加工费登记后变成应付,成本用实际金额;没收回完不能完成', async () => {
    const { lamp, steel, box } = await lampWithBom();
    await stockIn(steel.id, '300', '3', { batchNo: 'S1' });
    await stockIn(box.id, '200', '1');
    const mo = await release(lamp, '100');
    await ok(issue(mo, [[0, '200', 'S1'], [1, '100']]));
    await ok(report(mo, 0, 'REPORT', '100'));
    await ok(report(mo, 1, 'SEND', '100'));
    await ok(report(mo, 1, 'RECEIVE', '98'));
    await ok(finish(mo, '98', 'L1'));
    expect(await failed(step(mo.id, 'COMPLETE'))).toBe('productionOutside');
    const open = (await finance.get(`/finance/expenses/options/processing?q=${mo.code}`)).body[0];
    expect(open).toMatchObject({ code: mo.code, sent: '100', good: '98', outside: '2', amount: '49', supplierId: plater.id });
    await ok(report(mo, 1, 'RECEIVE', '0', '2'));
    const fee = { id: randomUUID(), date: today, type: 'PROCESSING', supplierId: plater.id, currencyCode: 'CNY', amount: '60', operationId: open.id };
    expect(await failed(finance.post('/finance/expenses', { ...fee, operationId: null }))).toMatchObject({ path: 'operationId' });
    const other = await ctx.boss.make('suppliers', supplier({ code: 'OTHER', name: '别的厂' }));
    expect(await failed(finance.post('/finance/expenses', { ...fee, supplierId: other.id }))).toMatchObject({ code: 'expenseSupplier' });
    expect((await ok(finance.post('/finance/expenses', fee))).targetCode).toBe(mo.code);
    const owed = (await finance.get(`/finance/payables?q=${encodeURIComponent('光华电镀厂')}`)).body.items;
    expect(owed[0]).toMatchObject({ owed: '60', payeeName: '光华电镀厂' });
    await ok(step(mo.id, 'COMPLETE'));
    // 料 700 + 冲压 100 × 0.2 + 电镀实际 60
    expect(await valueOf(lamp.id)).toMatchObject({ value: '780.00' });
  });

  it('冲回完工和领料;已经动过的生产单不能退回草稿', async () => {
    const { lamp, steel, box } = await lampWithBom();
    await stockIn(steel.id, '300', '3', { batchNo: 'S1' });
    await stockIn(box.id, '200', '1');
    const mo = await release(lamp, '10');
    const input = { id: randomUUID(), date: today, lines: [{ materialId: mo.materials[0].id, locationId: shelf, quantity: '20', batchNo: 'S1' }] };
    const twice = await Promise.all([keeper.post(`/production/orders/${mo.id}/issue`, input), keeper.post(`/production/orders/${mo.id}/issue`, input)]);
    expect(twice.map((r) => r.status)).toEqual([201, 201]);
    expect((await maker.get(`/production/orders/${mo.id}`)).body.materials[0].issued).toBe('20');
    expect(await failed(step(mo.id, 'WITHDRAW', '写错了'))).toBe('productionStarted');
    await ok(keeper.post(`/production/orders/${mo.id}/reverse/${input.id}`, { id: randomUUID(), date: today, reason: '领错了' }));
    expect((await valueOf(steel.id)).usable).toBe('300');
    const draft = await ok(step(mo.id, 'WITHDRAW', '写错了'));
    expect(draft.status).toBe('DRAFT');
    expect((await ok(step(mo.id, 'VOID', '不做了'))).status).toBe('VOID');
    await expect(ctx.db.$executeRaw`UPDATE "ProductionOrder" SET quantity = 1 WHERE id = ${mo.id}::uuid`).rejects.toThrow();
  });
});

describe('权限和追溯', () => {
  it('生产看不到加工费和成本;各做各的事', async () => {
    const { lamp } = await lampWithBom();
    const mo = await release(lamp, '10');
    expect('unitFee' in mo.operations[0]).toBe(false);
    expect((await finance.get(`/production/orders/${mo.id}`)).body.operations[0].unitFee).toBe('0.2');
    expect((await maker.get(`/production/orders/${mo.id}/cost`)).status).toBe(403);
    expect((await issue(mo, [[0, '1', 'S1']]).then(() => maker.post(`/production/orders/${mo.id}/issue`, {}))).status).toBe(403);
    expect((await keeper.post(`/production/orders/${mo.id}/reports`, {})).status).toBe(403);
    expect((await finance.post('/production/orders', {})).status).toBe(403);
    expect((await (await ctx.as('SALES')).get('/production/orders')).status).toBe(403);
    const history = JSON.stringify((await maker.get(`/production/orders/${mo.id}/history`)).body);
    expect(history).not.toContain('0.2');
  });

  it('从成品批次查到原料的供应商,从原料批次查到客户', async () => {
    const { lamp, steel, box } = await lampWithBom();
    const po = randomUUID();
    await ok(ctx.boss.post('/purchase/orders', { id: po, date: today, supplierId: plater.id, currencyCode: 'CNY', paymentTermId: term, deliveryDate: today, lines: [{ id: randomUUID(), productId: steel.id, quantity: '20', unitPrice: '3' }] }));
    const bought = await ok(ctx.boss.post(`/purchase/orders/${po}/status`, { version: 1, action: 'SUBMIT' }));
    await ok(ctx.boss.post(`/purchase/receiving/${po}/receive`, { id: randomUUID(), date: today, lines: [{ lineId: bought.lines[0].id, locationId: shelf, quantity: '20', batchNo: 'HEAT-9' }] }));
    await stockIn(box.id, '10', '1');
    const mo = await release(lamp, '10');
    await ok(issue(mo, [[0, '20', 'HEAT-9'], [1, '10']]));
    await ok(report(mo, 0, 'REPORT', '10'));
    await ok(report(mo, 1, 'SEND', '10'));
    await ok(report(mo, 1, 'RECEIVE', '10'));
    await ok(finish(mo, '10', 'LAMP-1'));
    const buyer = await ctx.boss.make('customers', customer(meId, { name: 'Nordic Light', currencyCode: 'USD', tradeTerm: 'FOB', paymentTermId: term }));
    const id = randomUUID();
    await ok(ctx.boss.post('/sales/orders', { id, customerId: buyer.id, date: today, currencyCode: 'USD', tradeTerm: 'FOB', paymentTermId: term, deliveryDate: today, lines: [{ id: randomUUID(), productId: lamp.id, quantity: '10', unitPrice: '10' }] }));
    const order = await ok(ctx.boss.post(`/sales/orders/${id}/status`, { version: 1, action: 'SUBMIT' }));
    const shipment = randomUUID();
    await ok(ctx.boss.post('/shipments', { id: shipment, date: today, customerId: buyer.id, currencyCode: 'USD', tradeTerm: 'FOB', lines: [{ id: randomUUID(), salesLineId: order.lines[0].id, quantity: '10' }] }));
    const s = await ok(ctx.boss.post(`/shipments/${shipment}/status`, { version: 1, action: 'READY' }));
    await ok(ctx.boss.post(`/deliveries/${shipment}/ship`, { id: randomUUID(), date: today, lines: [{ lineId: s.lines[0].id, locationId: shelf, quantity: '10', batchNo: 'LAMP-1' }] }));

    const found = (await keeper.get('/stock/trace/search?q=lamp-')).body[0];
    expect(found).toMatchObject({ batchNo: 'LAMP-1', product: { id: lamp.id } });
    const up = (await keeper.get(`/stock/trace?productId=${lamp.id}&batchNo=LAMP-1`)).body;
    expect(up.sources[0].document).toMatchObject({ kind: 'FINISH', sourceCode: mo.code });
    const metal = up.sources[0].children.find((c: Json) => c.lot.productId === steel.id);
    expect(metal.lot).toMatchObject({ batchNo: 'HEAT-9', quantity: '20' });
    expect(metal.children[0].document).toMatchObject({ kind: 'PURCHASE', partnerName: '光华电镀厂' });
    expect(up.uses[0].document).toMatchObject({ kind: 'SHIPMENT', partnerName: 'Nordic Light' });
    const down = (await keeper.get(`/stock/trace?productId=${steel.id}&batchNo=HEAT-9`)).body;
    expect(down.uses[0].children[0].children[0].document).toMatchObject({ kind: 'SHIPMENT', partnerName: 'Nordic Light' });
    // 看不到全部客户的人,看不到客户名称
    const hidden = (await maker.get(`/stock/trace?productId=${lamp.id}&batchNo=LAMP-1`)).body;
    expect(hidden.uses[0].document.partnerName).toBe('');
  });
});
