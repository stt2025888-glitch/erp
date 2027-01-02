import { randomUUID } from 'node:crypto';
import { beforeAll, describe, expect, it } from 'vitest';
import { product, supplier, useApp, type Client, type Json } from './helpers.js';

const ctx = useApp();
const today = new Date().toISOString().slice(0, 10);
let warehouse: Client;
let locationA: string;
let locationB: string;

const doc = (kind: string, lines: Json[], extra: Json = {}): Json => ({ id: randomUUID(), kind, date: today, remark: '测试', lines, ...extra });
const post = async (client: Client, kind: string, lines: Json[], extra: Json = {}) => {
  const res = await client.post('/stock/documents', doc(kind, lines, extra));
  if (res.status !== 201) throw new Error(JSON.stringify(res.body));
  return res.body;
};
const stockOf = async (id: string, client = ctx.boss) => (await client.get(`/stock/products/${id}`)).body;
const failure = async (client: Client, kind: string, lines: Json[], extra: Json = {}) => {
  const res = await client.post('/stock/documents', doc(kind, lines, extra));
  return [res.status, res.body.fields?.[0] ?? res.body.code];
};

beforeAll(async () => {
  warehouse = await ctx.as('WAREHOUSE');
  const w = await ctx.boss.make('warehouses', { code: 'WH1', nameZh: '主仓' });
  locationA = (await ctx.boss.make('locations', { warehouseId: w.id, code: 'A-01' })).id;
  locationB = (await ctx.boss.make('locations', { warehouseId: w.id, code: 'B-01' })).id;
});

describe('出入库', () => {
  it('入库、移仓、出库之后,现存量等于流水合计', async () => {
    const p = await ctx.boss.make('products', product());
    await post(warehouse, 'IN', [{ productId: p.id, locationId: locationA, quantity: '100' }]);
    await post(warehouse, 'TRANSFER', [{ productId: p.id, locationId: locationA, toLocationId: locationB, quantity: '30' }]);
    await post(warehouse, 'OUT', [{ productId: p.id, locationId: locationB, quantity: '5' }]);
    const s = await stockOf(p.id);
    expect([s.usable, s.available]).toEqual(['95', '95']);
    expect(s.balances.map((b: Json) => [b.location.code, b.quantity])).toEqual([['A-01', '70'], ['B-01', '25']]);
    const [row] = await ctx.db.$queryRaw<Json[]>`SELECT sum(quantity)::text AS q FROM "StockMove" WHERE "productId" = ${p.id}::uuid`;
    expect(Number(row!.q)).toBe(95);
  });

  it('不够时拦住,小数位和数量不合规也拦住', async () => {
    const p = await ctx.boss.make('products', product());
    await post(warehouse, 'IN', [{ productId: p.id, locationId: locationA, quantity: '3' }]);
    const line = { productId: p.id, locationId: locationA };
    expect(await failure(warehouse, 'OUT', [{ ...line, quantity: '4' }])).toEqual([422, { path: 'lines.0.quantity', code: 'stockShort' }]);
    // 两行加起来超过也不行
    expect(await failure(warehouse, 'OUT', [{ ...line, quantity: '2' }, { ...line, quantity: '2' }])).toEqual([422, { path: 'lines.1.quantity', code: 'stockShort' }]);
    expect(await failure(warehouse, 'OUT', [{ ...line, quantity: '1.5' }])).toEqual([422, { path: 'lines.0.quantity', code: 'scale' }]);
    expect(await failure(warehouse, 'IN', [{ ...line, quantity: '1' }], { date: '2999-01-01' })).toEqual([422, { path: 'date', code: 'futureDate' }]);
    expect((await stockOf(p.id)).usable).toBe('3');
  });

  it('同一张单重复提交只过一次账', async () => {
    const p = await ctx.boss.make('products', product());
    const input = doc('IN', [{ productId: p.id, locationId: locationA, quantity: '10' }]);
    const results = await Promise.all([1, 2, 3].map(() => warehouse.post('/stock/documents', input)));
    expect(new Set(results.map((r) => r.body.code)).size).toBe(1);
    expect((await stockOf(p.id)).usable).toBe('10');
  });

  it('二十个人同时出同一批货,不会扣成负数', async () => {
    const p = await ctx.boss.make('products', product());
    await post(warehouse, 'IN', [{ productId: p.id, locationId: locationA, quantity: '10' }]);
    const results = await Promise.all(
      Array.from({ length: 20 }, () => warehouse.post('/stock/documents', doc('OUT', [{ productId: p.id, locationId: locationA, quantity: '1' }]))),
    );
    expect(results.filter((r) => r.status === 201)).toHaveLength(10);
    expect(results.filter((r) => r.status === 422)).toHaveLength(10);
    expect((await stockOf(p.id)).usable).toBe('0');
    expect(new Set(results.filter((r) => r.status === 201).map((r) => r.body.code)).size).toBe(10);
  });

  it('两张单的产品顺序相反,同时过账也不会互相卡住', async () => {
    const [a, b] = [await ctx.boss.make('products', product()), await ctx.boss.make('products', product())];
    const lines = [a, b].map((p) => ({ productId: p.id, locationId: locationA, quantity: '1' }));
    const results = await Promise.all(
      Array.from({ length: 12 }, (_, i) => warehouse.post('/stock/documents', doc('IN', i % 2 ? lines : [...lines].reverse()))),
    );
    expect(results.map((r) => r.status)).toEqual(Array(12).fill(201));
    expect((await stockOf(a.id)).usable).toBe('12');
  });

  it('冲回一次,数量和金额都还原;不能再冲第二次', async () => {
    const p = await ctx.boss.make('products', product());
    const line = { productId: p.id, locationId: locationA };
    await post(ctx.boss, 'IN', [{ ...line, quantity: '10', unitCost: '5' }]);
    const second = await post(ctx.boss, 'IN', [{ ...line, quantity: '10', unitCost: '7' }]);
    expect(await stockOf(p.id)).toMatchObject({ value: '120.00', averageCost: '6.0000' });
    const input = { id: randomUUID(), date: today, reason: '录错了' };
    const [r1, r2] = await Promise.all([1, 2].map(() => warehouse.post(`/stock/documents/${second.id}/reverse`, input)));
    expect([r1!.status, r2!.status, r1!.body.reversalOf.code]).toEqual([201, 201, second.code]);
    expect(await stockOf(p.id)).toMatchObject({ usable: '10', value: '50.00' });
    const again = await warehouse.post(`/stock/documents/${second.id}/reverse`, { ...input, id: randomUUID() });
    expect([again.status, again.body.code]).toEqual([422, 'stockReversed']);
  });

  it('冲回移仓,货回到原来的仓位', async () => {
    const p = await ctx.boss.make('products', product({ trackSerial: true }));
    await post(warehouse, 'IN', [{ productId: p.id, locationId: locationA, serials: ['S1', 'S2'] }]);
    const t = await post(warehouse, 'TRANSFER', [{ productId: p.id, locationId: locationA, toLocationId: locationB, serials: ['S2'] }]);
    expect((await stockOf(p.id)).balances.map((b: Json) => `${b.serialNo}@${b.location.code}`).sort()).toEqual(['S1@A-01', 'S2@B-01']);
    expect((await warehouse.post(`/stock/documents/${t.id}/reverse`, { id: randomUUID(), date: today, reason: 'x' })).status).toBe(201);
    expect((await stockOf(p.id)).balances.map((b: Json) => `${b.serialNo}@${b.location.code}`).sort()).toEqual(['S1@A-01', 'S2@A-01']);
  });
});

describe('批次和序列号', () => {
  it('按产品的设置要求填写', async () => {
    const plain = await ctx.boss.make('products', product());
    const batch = await ctx.boss.make('products', product({ trackBatch: true }));
    const serial = await ctx.boss.make('products', product({ trackSerial: true }));
    const at = { locationId: locationA, quantity: '1' };
    expect(await failure(warehouse, 'IN', [{ ...at, productId: plain.id, batchNo: 'B1' }])).toEqual([422, { path: 'lines.0.batchNo', code: 'batchNotTracked' }]);
    expect(await failure(warehouse, 'IN', [{ ...at, productId: batch.id }])).toEqual([422, { path: 'lines.0.batchNo', code: 'batchRequired' }]);
    expect(await failure(warehouse, 'IN', [{ ...at, productId: serial.id }])).toEqual([422, { path: 'lines.0.serials', code: 'serialRequired' }]);
    expect(await failure(warehouse, 'IN', [{ ...at, productId: serial.id, serials: ['A', 'B'] }])).toEqual([422, { path: 'lines.0.serials', code: 'serialCount' }]);
    await post(warehouse, 'IN', [{ productId: serial.id, locationId: locationA, serials: ['a1'] }]);
    // 大小写算同一个;还在库的不能再入
    expect(await failure(warehouse, 'IN', [{ productId: serial.id, locationId: locationB, serials: ['A1'] }])).toEqual([422, { path: 'lines.0.serials', code: 'serialExists' }]);
    expect(await failure(warehouse, 'OUT', [{ productId: serial.id, locationId: locationB, serials: ['A1'] }])).toEqual([422, { path: 'lines.0.serials', code: 'serialNotHere' }]);
  });

  it('同一个序列号同时入库两次,只有一次成功', async () => {
    const p = await ctx.boss.make('products', product({ trackSerial: true }));
    const results = await Promise.all(
      [locationA, locationB].map((locationId) => warehouse.post('/stock/documents', doc('IN', [{ productId: p.id, locationId, serials: ['X1'] }]))),
    );
    expect(results.map((r) => r.status).sort()).toEqual([201, 422]);
  });

  it('检验不合格要写原因,版本对不上会提示', async () => {
    const p = await ctx.boss.make('products', product({ trackBatch: true }));
    await post(warehouse, 'IN', [{ productId: p.id, locationId: locationA, batchNo: 'L1', quantity: '10' }]);
    const input = { productId: p.id, batchNo: 'l1', version: 1, status: 'REJECTED' };
    expect((await warehouse.post('/stock/batches/inspect', input)).body.fields).toEqual([{ path: 'note', code: 'required' }]);
    expect((await warehouse.post('/stock/batches/inspect', { ...input, note: '有裂纹' })).status).toBe(200);
    expect((await warehouse.post('/stock/batches/inspect', { ...input, note: '又改' })).status).toBe(409);
    expect(await stockOf(p.id)).toMatchObject({ usable: '0', hold: '10', available: '0' });
  });
});

describe('盘点', () => {
  it('只记差异;期间有人进出过就要重数', async () => {
    const p = await ctx.boss.make('products', product());
    const line = { productId: p.id, locationId: locationA };
    await post(warehouse, 'IN', [{ ...line, quantity: '10' }]);
    const count = await post(warehouse, 'COUNT', [{ ...line, quantity: '8', expected: '10' }]);
    expect(count.lines.map((l: Json) => l.quantity)).toEqual(['-2']);
    expect(await failure(warehouse, 'COUNT', [{ ...line, quantity: '8', expected: '10' }])).toEqual([422, { path: 'lines.0.quantity', code: 'stockChanged' }]);
    // 没有差异也留一张单,证明盘过
    expect((await post(warehouse, 'COUNT', [{ ...line, quantity: '8', expected: '8' }])).lines).toEqual([]);
    expect((await stockOf(p.id)).usable).toBe('8');
  });
});

describe('成本', () => {
  it('移动加权平均;全部出完后金额归零,不留尾数', async () => {
    const p = await ctx.boss.make('products', product());
    const line = { productId: p.id, locationId: locationA };
    await post(ctx.boss, 'IN', [{ ...line, quantity: '3', unitCost: '10' }]);
    await post(ctx.boss, 'IN', [{ ...line, quantity: '4', unitCost: '11.111111' }]);
    await post(warehouse, 'OUT', [{ ...line, quantity: '2' }]);
    await post(warehouse, 'OUT', [{ ...line, quantity: '5' }]);
    expect(await stockOf(p.id)).toMatchObject({ usable: '0', value: '0.00', averageCost: null });
    // 没填成本时,沿用平均成本或参考成本
    await ctx.boss.patch(`/sales-costs/${p.id}`, { version: 0, cost: '9' });
    await post(warehouse, 'IN', [{ ...line, quantity: '2' }]);
    expect((await stockOf(p.id)).value).toBe('18.00');
  });

  it('调整成本只改金额,要有成本权限;看不到成本的人拿不到任何金额', async () => {
    const p = await ctx.boss.make('products', product());
    const line = { productId: p.id, locationId: locationA };
    await post(warehouse, 'IN', [{ ...line, quantity: '10' }]);
    const finance = await ctx.as('FINANCE');
    expect((await warehouse.post('/stock/documents', doc('REVALUE', [{ productId: p.id, unitCost: '3' }]))).status).toBe(403);
    expect(await failure(warehouse, 'IN', [{ ...line, quantity: '1', unitCost: '3' }])).toEqual([422, { path: 'lines.0.unitCost', code: 'costPermission' }]);
    expect((await finance.post('/stock/documents', doc('IN', [{ ...line, quantity: '1' }]))).status).toBe(403);
    const revalue = await post(finance, 'REVALUE', [{ productId: p.id, unitCost: '3.5' }]);
    expect(await stockOf(p.id)).toMatchObject({ usable: '10', value: '35.00' });
    expect((await warehouse.get(`/stock/documents/${revalue.id}`)).status).toBe(404);
    for (const path of [`/stock/products/${p.id}`, `/stock/products?q=${p.code}`, `/stock/moves?productId=${p.id}`, '/stock/documents']) {
      const text = JSON.stringify((await warehouse.get(path)).body);
      expect(text, path).not.toMatch(/amount|value|averageCost|REVALUE/);
    }
    const logs = await ctx.db.auditLog.findMany({ where: { entity: 'stock-documents' } });
    expect(JSON.stringify(logs.map((l) => l.changes))).not.toMatch(/unitCost|amount/);
  });
});

describe('保护', () => {
  it('数据库不让改流水,也不让绕过流水改现存量', async () => {
    const p = await ctx.boss.make('products', product());
    await post(warehouse, 'IN', [{ productId: p.id, locationId: locationA, quantity: '1' }]);
    await expect(ctx.db.$executeRaw`UPDATE "StockMove" SET quantity = 2`).rejects.toThrow('append-only');
    await expect(ctx.db.$executeRaw`DELETE FROM "StockDocument"`).rejects.toThrow('append-only');
    await expect(ctx.db.$executeRaw`UPDATE "StockBalance" SET quantity = 2`).rejects.toThrow('follows the stock moves');
    await expect(ctx.db.$executeRaw`UPDATE "StockValue" SET amount = 2`).rejects.toThrow('follows the stock moves');
  });

  it('有过进出的产品不能改单位和追踪方式;有货的仓位和仓库不能停用', async () => {
    const p = await ctx.boss.make('products', product());
    const w = await ctx.boss.make('warehouses', { code: 'WH2', nameZh: '二仓' });
    const l = await ctx.boss.make('locations', { warehouseId: w.id, code: 'C-01' });
    const intake = await post(warehouse, 'IN', [{ productId: p.id, locationId: l.id, quantity: '1' }]);
    for (const change of [{ unitCode: 'KG' }, { trackBatch: true }, { trackSerial: true }]) {
      const res = await ctx.boss.patch(`/master/products/${p.id}`, { version: 1, ...change });
      expect(res.body.fields, JSON.stringify(res.body)).toEqual([{ path: Object.keys(change)[0], code: 'productHasStock' }]);
    }
    const off = { version: 1, active: false };
    expect((await ctx.boss.post(`/master/locations/${l.id}/active`, off)).body.code).toBe('locationHasStock');
    expect((await ctx.boss.post(`/master/warehouses/${w.id}/active`, off)).body.code).toBe('locationHasStock');
    await warehouse.post(`/stock/documents/${intake.id}/reverse`, { id: randomUUID(), date: today, reason: 'x' });
    expect((await ctx.boss.post(`/master/locations/${l.id}/active`, off)).status).toBeLessThan(300);
  });

  it('外加工厂的仓位不能手工出入库;锁账后的日期不能录单', async () => {
    const p = await ctx.boss.make('products', product());
    const s = await ctx.boss.make('suppliers', supplier({ isSubcontract: true }));
    const l = await ctx.db.location.findUniqueOrThrow({ where: { supplierId: s.id } });
    expect(await failure(warehouse, 'IN', [{ productId: p.id, locationId: l.id, quantity: '1' }])).toEqual([422, { path: 'lines.0.locationId', code: 'locationOutside' }]);
    await ctx.db.periodLock.update({ where: { id: 1 }, data: { lockedThrough: new Date('2020-01-31') } });
    expect(await failure(warehouse, 'IN', [{ productId: p.id, locationId: locationA, quantity: '1' }], { date: '2020-01-31' })).toEqual([422, { path: 'date', code: 'periodLocked' }]);
  });

  it('没有权限的人看不到也改不了', async () => {
    const engineer = await ctx.as('ENGINEER');
    expect((await engineer.get('/stock/products')).status).toBe(403);
    const sales = await ctx.as('SALES');
    expect((await sales.get('/stock/products')).status).toBe(200);
    expect((await sales.post('/stock/documents', doc('IN', [{ productId: randomUUID(), locationId: locationA, quantity: '1' }]))).status).toBe(403);
  });
});

describe('扫码', () => {
  const scan = async (code: string, client = warehouse) => {
    const res = await client.get(`/stock/scan?${new URLSearchParams({ code })}`);
    return res.status === 200 ? [res.body.product?.code ?? `${res.body.location.warehouse.code}/${res.body.location.code}`, res.body.batchNo, res.body.serialNo] : [res.status, res.body.code];
  };
  it('认得自己的标签、产品条码、批次、序列号和仓位', async () => {
    const batched = await ctx.boss.make('products', product({ trackBatch: true, barcode: '6900000000017' }));
    const numbered = await ctx.boss.make('products', product({ trackSerial: true }));
    await post(warehouse, 'IN', [
      { productId: batched.id, locationId: locationA, quantity: '5', batchNo: 'SCAN-LOT' },
      { productId: numbered.id, locationId: locationA, serials: ['SCAN-SN-1'] },
    ]);
    expect(await scan(`${batched.code.toLowerCase()}|SCAN-LOT`)).toEqual([batched.code, 'SCAN-LOT', '']);
    expect(await scan(batched.code)).toEqual([batched.code, '', '']);
    expect(await scan('6900000000017')).toEqual([batched.code, '', '']);
    expect(await scan('scan-lot')).toEqual([batched.code, 'SCAN-LOT', '']);
    expect((await warehouse.get(`/stock/products?${new URLSearchParams({ q: `${batched.code}|SCAN-LOT` })}`)).body.items.map((i: Json) => i.code)).toEqual([batched.code]);
    expect(await scan('SCAN-SN-1')).toEqual([numbered.code, '', 'SCAN-SN-1']);
    expect(await scan('@WH1/A-01')).toEqual(['WH1/A-01', undefined, undefined]);
    expect(await scan('nothing')).toEqual([404, 'scanUnknown']);
  });

  it('分不出是哪一个就说清楚,不乱猜;看不到库存的不能扫', async () => {
    const w = await ctx.boss.make('warehouses', { code: 'WH9', nameZh: '分仓' });
    await ctx.boss.make('locations', { warehouseId: w.id, code: 'A-01' });
    expect(await scan('a-01')).toEqual([422, 'scanMany']);
    expect(await scan('@WH9/A-01')).toEqual(['WH9/A-01', undefined, undefined]);
    for (const _ of [1, 2]) await ctx.boss.make('products', product({ barcode: '6900000000024' }));
    expect(await scan('6900000000024')).toEqual([422, 'scanMany']);
    expect((await (await ctx.as('ENGINEER')).get('/stock/scan?code=x')).status).toBe(403);
  });
});

describe('库龄', () => {
  const ago = (n: number) => new Date(Date.now() - n * 86_400_000).toISOString().slice(0, 10);
  const aging = async (q: string, client = ctx.boss, rest = '') => (await client.get(`/stock/aging?q=${q}${rest}`)).body;

  it('先进先出:剩下的算最近进来的;冲回的不算;够用几天按近 90 天的用量', async () => {
    const p = await ctx.boss.make('products', product());
    const line = { productId: p.id, locationId: locationA };
    for (const [days, quantity, unitCost] of [[200, '10', '2'], [40, '5', '2'], [0, '3', '2']] as const) await post(ctx.boss, 'IN', [{ ...line, quantity, unitCost }], { date: ago(days) });
    const wrong = await post(ctx.boss, 'IN', [{ ...line, quantity: '100', unitCost: '2' }]);
    await ctx.boss.post(`/stock/documents/${wrong.id}/reverse`, { id: randomUUID(), date: today, reason: '录错' });
    await post(warehouse, 'OUT', [{ ...line, quantity: '8' }]);
    const body = await aging(p.code);
    expect(body).toMatchObject({ total: 1, values: ['6', '10', '0', '4', '0'] });
    expect(body.items[0]).toMatchObject({ quantity: '10', parts: ['3', '5', '0', '2', '0'], oldest: ago(200), lastOut: today, used: '8', enough: 112, value: '20' });
    // 看不到成本的人没有金额
    const plain = await aging(p.code, warehouse);
    expect([plain.values, plain.items[0].value, plain.items[0].quantity]).toEqual([undefined, undefined, '10']);
    expect((await aging(p.code, ctx.boss, '&show=slow')).total).toBe(0);
    expect((await aging(p.code, ctx.boss, '&show=old')).total).toBe(1);
  });

  it('盘盈的没有进货记录,算在最久的一段;移仓不算动过', async () => {
    const p = await ctx.boss.make('products', product());
    await post(ctx.boss, 'IN', [{ productId: p.id, locationId: locationA, quantity: '4', unitCost: '1' }], { date: ago(100) });
    await post(warehouse, 'COUNT', [{ productId: p.id, locationId: locationA, quantity: '6', expected: '4' }]);
    await post(warehouse, 'TRANSFER', [{ productId: p.id, locationId: locationA, toLocationId: locationB, quantity: '1' }]);
    const { items } = await aging(p.code, ctx.boss, '&show=slow');
    expect(items[0]).toMatchObject({ quantity: '6', parts: ['0', '0', '4', '0', '2'], lastOut: null, used: '0', enough: null });
  });
});

describe('收发存', () => {
  const report = async (client: Client, query: string) => (await client.get(`/stock/report?${query}`)).body;
  const before = (n: number) => new Date(Date.now() - n * 86_400_000).toISOString().slice(0, 10);

  it('期初加收进减发出等于期末,金额也一样;冲回算在冲回那天', async () => {
    const p = await ctx.boss.make('products', product());
    const at = (quantity: string, extra: Json = {}) => [{ productId: p.id, locationId: locationA, quantity, ...extra }];
    await post(ctx.boss, 'IN', at('100', { unitCost: '2' }), { date: before(40) });
    const out = await post(ctx.boss, 'OUT', at('10'), { date: before(35) });
    await post(ctx.boss, 'IN', at('100', { unitCost: '4' }), { date: before(5) });
    await post(ctx.boss, 'OUT', at('20'), { date: before(4) });
    await post(ctx.boss, 'TRANSFER', at('30', { toLocationId: locationB }), { date: before(3) });
    await ctx.boss.post(`/stock/documents/${out.id}/reverse`, { id: randomUUID(), date: before(2), reason: '录错' });
    const q = `q=${p.code}`;
    const month = (await report(ctx.boss, `from=${before(30)}&to=${today}&${q}`)).items[0];
    expect(month.quantities).toEqual({ opening: '90', purchase: '0', finish: '0', otherIn: '100', ship: '0', issue: '0', otherOut: '10', adjust: '0', closing: '180' });
    const a = Object.fromEntries(Object.entries(month.amounts as Record<string, string>).map(([k, v]) => [k, Number(v)]));
    expect(a.opening! + a.otherIn! - a.otherOut!).toBeCloseTo(a.closing!, 2);
    expect(month.amounts.closing).toBe(Number((await stockOf(p.id)).value).toString());
    // 以前的月份不因为后来冲回而改变
    expect((await report(ctx.boss, `from=${before(60)}&to=${before(30)}&${q}`)).items[0].quantities).toMatchObject({ opening: '0', otherIn: '100', otherOut: '10', closing: '90' });
  });

  it('按仓库看时不列金额;看不到成本的人拿不到金额;日期反了会提示', async () => {
    const p = await ctx.boss.make('products', product());
    await post(ctx.boss, 'IN', [{ productId: p.id, locationId: locationA, quantity: '5', unitCost: '3' }]);
    const range = `from=${before(1)}&to=${today}&q=${p.code}`;
    const { id } = (await ctx.db.warehouse.findUniqueOrThrow({ where: { code: 'WH1' } }));
    const byWarehouse = await report(ctx.boss, `${range}&warehouseId=${id}`);
    expect([byWarehouse.items[0].quantities.closing, byWarehouse.items[0].amounts, byWarehouse.amounts]).toEqual(['5', undefined, undefined]);
    const seen = await report(warehouse, range);
    expect([seen.items[0].quantities.closing, JSON.stringify(seen).includes('amounts')]).toEqual(['5', false]);
    expect((await ctx.boss.get(`/stock/report?from=${today}&to=${before(1)}`)).body.fields[0]).toEqual({ path: 'to', code: 'beforeDate' });
  });
});
