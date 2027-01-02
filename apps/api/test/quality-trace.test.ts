import { randomUUID } from 'node:crypto';
import { beforeAll, describe, expect, it } from 'vitest';
import { customer, product, useApp, type Client, type Json } from './helpers.js';

// 质量反馈的追溯、处理报告和导出

const ctx = useApp();
const today = new Date().toISOString().slice(0, 10);
const ok = async (sent: Promise<{ status: number; body: Json }>) => {
  const res = await sent;
  if (res.status >= 300) throw new Error(`${res.status} ${JSON.stringify(res.body)}`);
  return res.body;
};
type User = Client & { userId: string };
let [sales, other, engineer, keeper, clerk]: User[] = [];
let shelf: string;
let term: string;
let type: string;
let cup: Json;
let buyer: Json;
let orderId: string;
let shipment: Json;

beforeAll(async () => {
  [sales, other, engineer, keeper, clerk] = [await ctx.as('SALES'), await ctx.as('SALES'), await ctx.as('ENGINEER'), await ctx.as('WAREHOUSE'), await ctx.as('SHIPPING')];
  const w = await ctx.boss.make('warehouses', { code: 'WH1', nameZh: '主仓' });
  shelf = (await ctx.boss.make('locations', { warehouseId: w.id, code: 'A-01' })).id;
  term = (await ctx.boss.get('/lookups')).body.paymentTerms[0].id;
  type = (await ctx.db.defectType.findFirstOrThrow({ where: { code: 'FUNCTION' } })).id;
  await ctx.boss.make('exchange-rates', { currencyCode: 'USD', date: today, rate: '7' });
  cup = await ctx.boss.make('products', product({ trackBatch: true }));
  buyer = await ctx.boss.make('customers', customer(sales!.userId, { currencyCode: 'USD', tradeTerm: 'FOB', paymentTermId: term }));
  const lots = [{ batchNo: 'B01', quantity: '6' }, { batchNo: 'B02', quantity: '4' }];
  await ok(ctx.boss.post('/stock/documents', { id: randomUUID(), kind: 'IN', date: today, remark: '期初', lines: lots.map((l) => ({ productId: cup.id, locationId: shelf, unitCost: '30', ...l })) }));
  orderId = randomUUID();
  const lineId = randomUUID();
  await ok(ctx.boss.post('/sales/orders', { id: orderId, customerId: buyer.id, date: today, currencyCode: 'USD', tradeTerm: 'FOB', paymentTermId: term, deliveryDate: today, lines: [{ id: lineId, productId: cup.id, quantity: '10', unitPrice: '10' }] }));
  await ok(ctx.boss.post(`/sales/orders/${orderId}/status`, { version: 1, action: 'SUBMIT' }));
  const id = randomUUID();
  shipment = await ok(ctx.boss.post('/shipments', { id, date: today, customerId: buyer.id, currencyCode: 'USD', tradeTerm: 'FOB', lines: [{ id: randomUUID(), salesLineId: lineId, quantity: '10' }] }));
  await ok(ctx.boss.post(`/shipments/${id}/status`, { version: 1, action: 'READY' }));
  await ok(keeper!.post(`/deliveries/${id}/ship`, { id: randomUUID(), date: today, lines: lots.map((l) => ({ lineId: shipment.lines[0].id, locationId: shelf, ...l })) }));
});

const make = (extra: Json = {}) =>
  ok(sales!.post('/quality/cases', { id: randomUUID(), date: today, customerId: buyer.id, defectTypeId: type, severity: 'MAJOR', title: '杯盖漏水', description: '倒置漏水', ...extra }));

describe('追溯', () => {
  it('列出发货单、批次和退货,不带价格;别的业务员看不到', async () => {
    const c = await make({ orderId, productId: cup.id, batchNo: 'B01' });
    const returned = { id: randomUUID(), date: today, shipmentId: shipment.id, goodsBack: true, replace: false, reason: '漏水', lines: [{ id: randomUUID(), shipmentLineId: shipment.lines[0].id, quantity: '2', credit: '20' }] };
    const back = await ok(clerk!.post('/customer-returns', returned));
    const trace = await ok(engineer!.get(`/quality/cases/${c.id}/trace`));
    expect(trace.shipments).toHaveLength(1);
    expect(trace.shipments[0]).toMatchObject({ shippedOn: today, quantity: '10', code: shipment.code, returns: [{ code: back.code, quantity: '2', status: 'PENDING' }] });
    expect(trace.shipments[0].batches).toMatchObject([{ batchNo: 'B01', quantity: '6' }, { batchNo: 'B02', quantity: '4' }]);
    expect(JSON.stringify(trace)).not.toMatch(/price|credit|cost|amount/i);
    expect((await other!.get(`/quality/cases/${c.id}/trace`)).status).toBe(404);
    // 作废的退货不再列出
    await ok(clerk!.post(`/customer-returns/${back.id}/status`, { version: back.version, action: 'VOID', note: '录错' }));
    expect((await ok(sales!.get(`/quality/cases/${c.id}/trace`))).shipments[0].returns).toEqual([]);
  });

  it('供应商名称只给能看供应商的人', async () => {
    await ctx.db.stockBatch.update({ where: { productId_batchNo: { productId: cup.id, batchNo: 'B01' } }, data: { partnerName: '杯盖供应商' } });
    const c = await make({ productId: cup.id });
    const named = async (client: Client) => (await ok(client.get(`/quality/cases/${c.id}/trace`))).shipments[0].batches[0].partnerName;
    expect(await named(ctx.boss)).toBe('杯盖供应商');
    expect(await named(engineer!)).toBe('');
  });

  it('数出同一个产品的同类反馈,不算作废的和自己', async () => {
    const p = await ctx.boss.make('products', product());
    const [a, b] = [await make({ productId: p.id }), await make({ productId: p.id })];
    const repeats = async () => (await ok(sales!.get(`/quality/cases/${a.id}/trace`))).repeats;
    expect(await repeats()).toBe(1);
    await ok(sales!.post(`/quality/cases/${b.id}/status`, { version: b.version, action: 'VOID', note: '重复' }));
    expect(await repeats()).toBe(0);
  });

  it('登记时能选出过货的批次,只限自己的客户', async () => {
    const query = `customerId=${buyer.id}&productId=${cup.id}`;
    expect((await ok(sales!.get(`/quality/options/batches?${query}`))) as unknown as Json[]).toMatchObject([{ batchNo: 'B01', code: shipment.code }, { batchNo: 'B02' }]);
    expect(await ok(other!.get(`/quality/options/batches?${query}`))).toEqual([]);
  });
});

describe('处理报告', () => {
  it('英文另外保存,结案后也能写;原文改了会提醒;内部内容不带出来', async () => {
    let c = await make({ sourceText: '客户原话', assigneeId: engineer!.userId });
    const path = `/quality/cases/${c.id}/report`;
    expect(await ok(sales!.get(path))).toMatchObject({ english: { version: 0, title: '' }, outdated: [] });
    let report = await ok(engineer!.patch(path, { version: 0, title: 'Leaking lid', description: 'Leaks upside down' }));
    expect(report).toMatchObject({ english: { version: 1, title: 'Leaking lid' }, outdated: [] });
    c = await ok(sales!.patch(`/quality/cases/${c.id}`, { version: c.version, description: '倒置 5 分钟漏水' }));
    expect((await ok(sales!.get(path))).outdated).toEqual(['description']);
    c = await ok(engineer!.patch(`/quality/cases/${c.id}/solution`, { version: c.version, rootCause: '密封圈偏小', causeType: 'MATERIAL', corrective: '更换' }));
    c = await ok(engineer!.post(`/quality/cases/${c.id}/status`, { version: c.version, action: 'SUBMIT' }));
    c = await ok(sales!.post(`/quality/cases/${c.id}/status`, { version: c.version, action: 'CLOSE' }));
    report = await ok(sales!.patch(path, { ...report.english, rootCause: 'Gasket too small' }));
    expect(report).toMatchObject({ english: { version: 2, rootCause: 'Gasket too small' }, outdated: [] });
    expect(JSON.stringify(report)).not.toMatch(/客户原话|MATERIAL|assignee|notes/);
    expect((await ok(sales!.get(`/quality/cases/${c.id}`))).version).toBe(c.version);
    const [entry] = (await ok(sales!.get(`/quality/cases/${c.id}/history`))) as unknown as Json[];
    expect(entry).toMatchObject({ action: 'UPDATE', changes: { 'english.rootCause': ['', 'Gasket too small'] } });
  });

  it('同时保存只有一个成功;作废的不能写;不能删除;没有范围的看不到', async () => {
    const c = await make();
    const path = `/quality/cases/${c.id}/report`;
    const both = await Promise.all(['A', 'B'].map((title) => sales!.patch(path, { version: 0, title })));
    expect(both.map((r) => r.status).sort()).toEqual([200, 409]);
    expect((await other!.get(path)).status).toBe(404);
    expect((await other!.patch(path, { version: 1, title: 'x' })).status).toBe(404);
    await expect(ctx.db.qualityReport.delete({ where: { caseId: c.id } })).rejects.toThrow();
    await ok(sales!.post(`/quality/cases/${c.id}/status`, { version: c.version, action: 'VOID', note: '重复' }));
    expect((await sales!.patch(path, { version: 1, title: 'x' })).body.code).toBe('qualityStatus');
  });
});

describe('整改事项', () => {
  const task = (assigneeId: string, extra: Json = {}): Json => ({ id: randomUUID(), title: '来料抽检内径', assigneeId, dueDate: today, ...extra });
  const mine = async (client: Client) => (await ok(client.get('/quality/tasks/mine'))).items as Json[];

  it('分给谁,谁就看得到这张反馈;做的人只能点做好了;结案后也能继续', async () => {
    let c = await make({ assigneeId: engineer!.userId });
    const path = `/quality/cases/${c.id}/tasks`;
    expect((await other!.get(`/quality/cases/${c.id}`)).status).toBe(404);
    const input = task(other!.userId);
    const sent = await Promise.all([1, 2, 3].map(() => sales!.post(path, input)));
    expect(sent.map((r) => r.status)).toEqual([201, 201, 201]);
    c = await ok(other!.get(`/quality/cases/${c.id}`));
    expect(c.tasks).toMatchObject([{ id: input.id, title: '来料抽检内径', status: 'TODO', dueDate: today }]);
    expect((await mine(other!)).map((k) => k.id)).toContain(input.id);
    c = await ok(engineer!.patch(`/quality/cases/${c.id}/solution`, { version: c.version, rootCause: '密封圈偏小', causeType: 'MATERIAL', corrective: '更换' }));
    c = await ok(engineer!.post(`/quality/cases/${c.id}/status`, { version: c.version, action: 'SUBMIT' }));
    c = await ok(sales!.post(`/quality/cases/${c.id}/status`, { version: c.version, action: 'CLOSE' }));
    const open = async () => (await ok(sales!.get(`/quality/cases?status=ACTIONS`))).items.map((r: Json) => r.id);
    expect(await open()).toContain(c.id);
    // 两个人同时点,只有一个成功
    const both = await Promise.all([other!, sales!].map((u) => u.post(`${path}/${input.id}/status`, { version: 1, action: 'DONE', doneDate: today })));
    expect(both.map((r) => r.status).sort()).toEqual([200, 409]);
    expect(await open()).not.toContain(c.id);
    expect(await mine(other!)).toEqual([]);
    expect((await sales!.patch(`${path}/${input.id}`, { ...input, version: 2, title: '改' })).status).toBe(409);
    await ok(other!.post(`${path}/${input.id}/status`, { version: 2, action: 'REOPEN' }));
    const moved = await ok(sales!.patch(`${path}/${input.id}`, { ...input, version: 3, assigneeId: engineer!.userId, title: '每批抽检' }));
    expect(moved.tasks[0]).toMatchObject({ title: '每批抽检', version: 4 });
    expect((await other!.get(`/quality/cases/${c.id}`)).status).toBe(404);
    await ok(sales!.post(`${path}/${input.id}/status`, { version: 4, action: 'VOID' }));
    expect((await ok(sales!.get(`/quality/cases/${c.id}`))).tasks).toEqual([]);
    const history = (await ok(sales!.get(`/quality/cases/${c.id}/history`))) as unknown as Json[];
    expect(history.slice(0, 5).map((h) => h.action)).toEqual(['ACTION_VOID', 'ACTION_UPDATE', 'ACTION_REOPEN', 'ACTION_DONE', 'QUALITY_CLOSE']);
    await expect(ctx.db.qualityTask.delete({ where: { id: input.id } })).rejects.toThrow();
  });

  it('只能分给能看质量反馈的人;作废的反馈不能再动;别人的事项不能碰', async () => {
    const c = await make();
    const path = `/quality/cases/${c.id}/tasks`;
    expect((await sales!.post(path, task(keeper!.userId))).body.fields).toEqual([{ path: 'assigneeId', code: 'notHelper' }]);
    expect((await sales!.post(path, task(engineer!.userId, { title: '' }))).status).toBe(422);
    expect((await other!.post(path, task(engineer!.userId))).status).toBe(404);
    const input = task(engineer!.userId);
    await ok(sales!.post(path, input));
    const another = await make();
    expect((await sales!.post(`/quality/cases/${another.id}/tasks/${input.id}/status`, { version: 1, action: 'DONE' })).status).toBe(404);
    await ok(sales!.post(`/quality/cases/${c.id}/status`, { version: c.version, action: 'VOID', note: '重复' }));
    expect((await sales!.post(`${path}/${input.id}/status`, { version: 1, action: 'DONE' })).body.code).toBe('qualityStatus');
    expect((await sales!.post(path, task(engineer!.userId))).body.code).toBe('qualityStatus');
    expect((await mine(engineer!)).map((k) => k.id)).not.toContain(input.id);
  });
});

describe('以前出过的质量问题', () => {
  it('按问题类型合并,只给提交过的方案;做生产和验货的人看得到内容,看不到客户也不能点进去', async () => {
    const worker = await ctx.as('PRODUCTION');
    const p = await ctx.boss.make('products', product());
    const a = await make({ productId: p.id, assigneeId: engineer!.userId, title: '不能给车间看的标题', severity: 'CRITICAL' });
    await make({ productId: p.id });
    const path = `/quality/products/${a.productId}/lessons`;
    const c = await ok(engineer!.patch(`/quality/cases/${a.id}/solution`, { version: a.version, rootCause: '草稿原因', causeType: 'MATERIAL', corrective: '更换', preventive: '每批抽检内径' }));
    const draft = JSON.stringify((await worker.get(path)).body);
    expect(draft).not.toContain('草稿原因');
    await ok(engineer!.post(`/quality/cases/${a.id}/status`, { version: c.version, action: 'SUBMIT' }));
    const list = (await ok(worker.get(path))) as unknown as Json[];
    expect(list[0]).toMatchObject({ count: 2, open: 2, serious: true, rootCause: '草稿原因', preventive: '每批抽检内径', caseId: null });
    expect(JSON.stringify(list)).not.toContain('不能给车间看的标题');
    expect(JSON.stringify(list)).not.toContain(a.customerName);
    expect(((await ok(sales!.get(path))) as unknown as Json[])[0]!.caseId).toBe(a.id);
    expect(((await ok(other!.get(path))) as unknown as Json[])[0]!.caseId).toBeNull();
    expect((await (await ctx.as('ADMIN')).get(path)).status).toBe(403);
    expect((await worker.get('/quality/products/abc/lessons')).status).toBe(422);
  });
});

describe('给客户的回复', () => {
  it('写好以后方案又重新提交过,提醒核对;改了回复就不再提醒', async () => {
    let c = await make({ assigneeId: engineer!.userId });
    const solve = async (corrective: string) => {
      c = await ok(engineer!.patch(`/quality/cases/${c.id}/solution`, { version: c.version, rootCause: '密封圈偏小', causeType: 'MATERIAL', corrective }));
      c = await ok(engineer!.post(`/quality/cases/${c.id}/status`, { version: c.version, action: 'SUBMIT' }));
    };
    await solve('补发 36 个');
    const reply = async (customerReply: string) => (c = await ok(sales!.patch(`/quality/cases/${c.id}/reply`, { version: c.version, customerReply })));
    await reply('补发 36 个');
    expect(c.replyOutdated).toBe(false);
    c = await ok(sales!.post(`/quality/cases/${c.id}/status`, { version: c.version, action: 'REJECT', note: '要多补' }));
    await solve('补发 46 个');
    expect(c.replyOutdated).toBe(true);
    await reply('补发 46 个');
    expect(c.replyOutdated).toBe(false);
  });
});

describe('汇总', () => {
  it('算出反复出现的问题、处理人和每百次发货的反馈数,只算自己的客户', async () => {
    const stats = async (client: Client) => ok(client.get(`/quality/stats?productId=${cup.id}`));
    await make({ productId: cup.id, assigneeId: engineer!.userId });
    const mine = await stats(sales!);
    expect(mine.total).toBeGreaterThan(2);
    expect(mine).toMatchObject({ shipments: 1, perHundred: (mine.total * 100).toFixed(1), repeats: [{ id: `${cup.id}|${type}`, count: mine.total }], solvers: [{ id: engineer!.userId, count: 1 }] });
    // 整改事项:按时做好、超期做好、超期没做、不做了
    const p = await ctx.boss.make('products', product());
    const c = await make({ productId: p.id });
    const old = '2020-01-01';
    for (const [dueDate, action] of [[today, 'DONE'], [old, 'DONE'], [old, ''], [old, 'VOID']] as const) {
      const id = randomUUID();
      await ok(sales!.post(`/quality/cases/${c.id}/tasks`, { id, title: 'x', assigneeId: engineer!.userId, dueDate }));
      if (action) await ok(sales!.post(`/quality/cases/${c.id}/tasks/${id}/status`, { version: 1, action, doneDate: today }));
    }
    expect((await ok(sales!.get(`/quality/stats?productId=${p.id}&today=${today}`))).actions).toEqual({ total: 3, done: 2, onTime: 1, overdue: 1 });
    expect(await stats(other!)).toMatchObject({ total: 0, shipments: 0, perHundred: null, repeats: [], solvers: [] });
  });
});

describe('导出', () => {
  it('要有导出权限,只导出看得到的,带原因和方案', async () => {
    const mine = await make({ quantity: '12.5', productId: cup.id });
    expect((await sales!.post('/exports/quality-cases', { query: {} })).status).toBe(403);
    const role = { id: randomUUID(), code: 'EXPORTER', nameZh: '导出', nameEn: 'Export', permissions: ['data.export'] };
    await ok(ctx.boss.post('/roles', role));
    for (const u of [sales!, other!, clerk!]) await ctx.db.userRole.create({ data: { userId: u.userId, roleId: role.id } });
    const out = await ok(sales!.post('/exports/quality-cases', { query: { pageSize: '1', page: '2', today } }));
    expect(out.items.length).toBeGreaterThan(2);
    expect(out.items.find((r: Json) => r.id === mine.id)).toMatchObject({ quantity: '12.5', rootCause: '', description: '倒置漏水' });
    expect((await ok(other!.post('/exports/quality-cases', { query: {} }))).items).toEqual([]);
    expect((await clerk!.post('/exports/quality-cases', { query: {} })).status).toBe(403);
    // 列表本身不带这些长文字
    expect((await ok(sales!.get('/quality/cases'))).items[0]).not.toHaveProperty('rootCause');
  });
});
