import { randomUUID } from 'node:crypto';
import { beforeAll, describe, expect, it } from 'vitest';
import { customer, product, supplier, useApp, type Client, type Json } from './helpers.js';

const ctx = useApp();
const today = new Date().toISOString().slice(0, 10);
let inspector: Client;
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
const sheet = (kind: string, sourceId: string, productId: string, extra: Json = {}): Json => ({
  id: randomUUID(), kind, sourceId, productId, lotQuantity: '1000', date: today, inspector: '小李', level: 'II', aqlMajor: '2.5', aqlMinor: '4.0',
  checks: [{ name: '外观', result: 'OK' }], defects: [], ...extra,
});
const finish = (row: Json, result: string, conclusion = '', client = inspector) => client.post(`/inspections/${row.id}/finish`, { version: row.version, result, conclusion });
const shipmentOf = async (productId: string, quantity = '1000') => {
  const c = await ctx.boss.make('customers', customer(meId, { currencyCode: 'CNY', tradeTerm: 'FOB', paymentTermId: term }));
  const id = randomUUID();
  await ok(ctx.boss.post('/sales/orders', { id, customerId: c.id, date: today, currencyCode: 'CNY', tradeTerm: 'FOB', paymentTermId: term, deliveryDate: today, lines: [{ id: randomUUID(), productId, quantity, unitPrice: '10' }] }));
  const order = await ok(ctx.boss.post(`/sales/orders/${id}/status`, { version: 1, action: 'SUBMIT' }));
  const s = await ok(ctx.boss.post('/shipments', { id: randomUUID(), date: today, customerId: c.id, currencyCode: 'CNY', tradeTerm: 'FOB', lines: [{ id: randomUUID(), salesLineId: order.lines[0].id, quantity }] }));
  return ok(ctx.boss.post(`/shipments/${s.id}/status`, { version: s.version, action: 'READY' }));
};

beforeAll(async () => {
  inspector = await ctx.as('INSPECTOR');
  meId = (await ctx.boss.get('/auth/me')).body.id;
  const w = await ctx.boss.make('warehouses', { code: 'WH1', nameZh: '主仓' });
  shelf = (await ctx.boss.make('locations', { warehouseId: w.id, code: 'A-01' })).id;
  term = (await ctx.boss.get('/lookups')).body.paymentTerms[0].id;
});

describe('来料检验', () => {
  it('没到的货可以去供应商那里验;收进来待检的批次,结论直接改批次', async () => {
    const p = await ctx.boss.make('products', product({ trackBatch: true, type: 'MATERIAL' }));
    const vendor = await ctx.boss.make('suppliers', supplier());
    const po = await ok(ctx.boss.post('/purchase/orders', { id: randomUUID(), date: today, supplierId: vendor.id, currencyCode: 'CNY', paymentTermId: term, deliveryDate: today, lines: [{ id: randomUUID(), productId: p.id, quantity: '1000', unitPrice: '2' }] }));
    await ok(ctx.boss.post(`/purchase/orders/${po.id}/status`, { version: 1, action: 'SUBMIT' }));
    const options = async () => (await ok(inspector.get(`/inspections/options/sources?kind=INCOMING&q=${p.code}`))) as Json[];
    expect((await options()).map((o) => [o.sourceCode, o.supplierName, o.batchNo, o.quantity, o.here])).toEqual([[po.code, vendor.name, '', '1000', false]]);
    expect(JSON.stringify(await options())).not.toContain('unitPrice');
    await ok(ctx.boss.post(`/purchase/receiving/${po.id}/receive`, { id: randomUUID(), date: today, inspect: true, lines: [{ lineId: po.lines[0].id, locationId: shelf, quantity: '600', batchNo: 'B1' }] }));
    const pending = async () => ((await ok(inspector.get('/inspections/pending'))) as Json[]).filter((s) => s.productId === p.id);
    expect((await pending()).map((s) => [s.kind, s.batchNo, s.quantity])).toEqual([['INCOMING', 'B1', '600']]);

    const input = sheet('INCOMING', po.id, p.id, { batchNo: 'b1', lotQuantity: '600', defects: [{ name: '划痕', severity: 'MAJOR', quantity: 6 }] });
    const sent = await Promise.all([1, 2].map(() => inspector.post('/inspections', input)));
    expect(new Set(sent.map((r) => r.body.code)).size).toBe(1);
    const row = sent[0]!.body;
    expect(row).toMatchObject({ batchNo: 'B1', supplierName: vendor.name, sampleSize: 80, acceptMajor: 5, acceptMinor: 7, major: 6, suggested: 'FAIL' });
    expect(await pending()).toEqual([]);
    expect(await failed(finish(row, 'PASS'))).toEqual({ path: 'result', code: 'inspectionOver' });
    expect(await failed(finish(row, 'FAIL'))).toEqual({ path: 'conclusion', code: 'required' });
    await ok(finish(row, 'FAIL', '划痕太多'));
    const batch = async () => (await ctx.boss.get(`/stock/products/${p.id}`)).body.batches[0];
    expect(await batch()).toMatchObject({ status: 'REJECTED', note: `${row.code} 划痕太多` });
    // 让步接收要有权限,预设只有老板有
    const again = await ok(inspector.post('/inspections', { ...input, id: randomUUID() }));
    expect(await failed(finish(again, 'ACCEPTED', '急用,划痕不影响装配'))).toBe('forbidden');
    await ok(finish(again, 'ACCEPTED', '急用,划痕不影响装配', ctx.boss));
    expect((await batch()).status).toBe('PASSED');
  });

  it('来源里没有这个产品就拦住;还有项目没查完不能下结论;两个人同时改只有一个成功', async () => {
    const [p, other] = [await ctx.boss.make('products', product()), await ctx.boss.make('products', product())];
    const s = await shipmentOf(p.id);
    expect(await failed(inspector.post('/inspections', sheet('FINAL', s.id, other.id)))).toEqual({ path: 'sourceId', code: 'reference' });
    const input = sheet('FINAL', s.id, p.id, { checks: [{ name: '外观', result: 'OK' }, { name: '装箱', result: null }] });
    const row = await ok(inspector.post('/inspections', input));
    expect(await failed(finish(row, 'PASS'))).toBe('inspectionChecks');
    const edits = await Promise.all(['甲', '乙'].map((name) => inspector.patch(`/inspections/${row.id}`, { ...input, inspector: name, version: 1, checks: [{ name: '外观', result: 'OK' }] })));
    expect(edits.map((e) => e.status).sort()).toEqual([200, 409]);
    await ok(finish({ id: row.id, version: 2 }, 'PASS'));
    expect(await failed(inspector.patch(`/inspections/${row.id}`, { ...input, version: 3 }))).toBe('inspectionDone');
    await expect(ctx.db.$executeRaw`UPDATE "Inspection" SET result = 'FAIL' WHERE id = ${row.id}::uuid`).rejects.toThrow('locked');
    await expect(ctx.db.$executeRaw`INSERT INTO "InspectionDefect" ("inspectionId", position, name, severity, quantity) VALUES (${row.id}::uuid, 9, 'x', 'MAJOR', 1)`).rejects.toThrow('locked');
  });
});

describe('出货前验货', () => {
  it('最近一次不合格就不能出货,重验合格或作废以后可以', async () => {
    const p = await ctx.boss.make('products', product());
    await ok(ctx.boss.post('/stock/documents', { id: randomUUID(), kind: 'IN', date: today, remark: '期初', lines: [{ productId: p.id, locationId: shelf, quantity: '1000' }] }));
    const s = await shipmentOf(p.id);
    const ship = () => ctx.boss.post(`/deliveries/${s.id}/ship`, { id: randomUUID(), date: today, lines: [{ lineId: s.lines[0].id, locationId: shelf, quantity: '1000' }] });
    const first = await ok(inspector.post('/inspections', sheet('FINAL', s.id, p.id, { checks: [{ name: '唛头', result: 'NG', note: '印错目的港' }] })));
    await ok(finish(first, 'FAIL', '唛头印错'));
    expect(await failed(ship())).toBe('inspectionFailed');
    expect((await ctx.boss.get(`/deliveries/${s.id}`)).body.failed).toEqual([p.id]);
    // 不合格的还要再验,所以还在等着验的清单里
    expect(((await ok(inspector.get('/inspections/pending'))) as Json[]).filter((x) => x.productId === p.id).map((x) => x.last)).toEqual(['FAIL']);
    await ok(finish(await ok(inspector.post('/inspections', sheet('FINAL', s.id, p.id))), 'PASS'));
    expect((await ship()).status).toBeLessThan(300);
  });

  it('能看发货单的业务员看得到结论,别人的客户看不到;没有权限的不能验', async () => {
    const p = await ctx.boss.make('products', product());
    const s = await shipmentOf(p.id);
    const row = await ok(inspector.post('/inspections', sheet('FINAL', s.id, p.id)));
    const sales = await ctx.as('SALES');
    expect([(await sales.get(`/inspections/of/FINAL/${s.id}`)).status, (await sales.get('/inspections')).status]).toEqual([404, 403]);
    expect((await ctx.boss.get(`/inspections/of/FINAL/${s.id}`)).body.map((x: Json) => x.code)).toEqual([row.code]);
    const keeper = await ctx.as('WAREHOUSE');
    expect([(await keeper.get('/inspections')).status, (await keeper.post('/inspections', sheet('FINAL', s.id, p.id))).status]).toEqual([200, 403]);
    // 质检看不到客户名称
    expect(JSON.stringify(await ok(inspector.get(`/inspections/${row.id}`)))).not.toContain(s.customerName);
    // 照片能加,作废后不能
    const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64');
    expect((await inspector.raw(`/sales-files/inspections/${row.id}?id=${randomUUID()}&name=a.png`, png, 'image/png')).status).toBe(201);
    await ok(inspector.post(`/inspections/${row.id}/void`, { version: row.version, reason: '录错' }));
    expect((await inspector.raw(`/sales-files/inspections/${row.id}?id=${randomUUID()}&name=a.png`, png, 'image/png')).status).toBe(422);
  });
});
