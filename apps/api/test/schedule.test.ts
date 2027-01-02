import { randomUUID } from 'node:crypto';
import { beforeAll, describe, expect, it } from 'vitest';
import { addDays, D } from '../src/decimal.js';
import { planOrders, type PlannedOperation, type PlannedOrder } from '../src/production/plan.js';
import { product, supplier, useApp, type Client, type Json } from './helpers.js';

const ctx = useApp();
const today = new Date().toISOString().slice(0, 10);

// ───────────── 算法:2026-01-05 是星期一 ─────────────

const MONDAY = '2026-01-05';
const press = { id: 'press', minutes: 480, rest: 'SUN' };
const op = (extra: Partial<PlannedOperation> = {}): PlannedOperation => ({
  id: randomUUID(), outsourced: false, remaining: new D(100), started: false, outside: new D(0), sentOn: null, dueDate: null,
  centerId: 'press', unitMinutes: new D(1), setupMinutes: new D(0), outsideDays: null, notBefore: null, ...extra,
});
const order = (operations: PlannedOperation[], extra: Partial<PlannedOrder> = {}): PlannedOrder => ({ id: randomUUID(), productId: randomUUID(), remaining: new D(100), operations, materials: [], ...extra });
const run = (orders: PlannedOrder[], { stock = {}, incoming = {}, calendar = {}, centers = [press] }: Json = {}) => {
  const plan = planOrders(
    orders,
    new Map(centers.map((c: Json) => [c.id, c])) as never,
    new Map(Object.entries(calendar)) as never,
    new Map(Object.entries(stock).map(([k, v]) => [k, new D(v as string)])),
    new Map(Object.entries(incoming)) as never,
    MONDAY,
  );
  return orders.map((o) => plan.results.get(o.id)!);
};
const span = (r: { start: string; end: string }) => [r.start.slice(5), r.end.slice(5)];

describe('排程算法', () => {
  it('按产能一天一天排,星期天跳过;准备时间只算一次;数量乘时间向上取整', () => {
    const [a] = run([order([op({ remaining: new D('2400'), unitMinutes: new D('1.2'), setupMinutes: new D(30) })])]);
    // 2400 × 1.2 + 30 = 2910 分钟,每天 480:六天 2880,剩 30 排到下个星期一
    expect(span(a!)).toEqual(['01-05', '01-12']);
    expect(a!.operations[0]!.days.map((d) => d.minutes)).toEqual([480, 480, 480, 480, 480, 480, 30]);
    const [b] = run([order([op({ remaining: new D('7'), unitMinutes: new D('0.15'), started: true, setupMinutes: new D(30) })])]);
    expect(b!.operations[0]!.minutes).toBe(2); // 1.05 分钟
  });

  it('两张单抢同一个工作中心:前面的先占,后面的用剩下的;放假和补班按日历', () => {
    const [a, b] = run([order([op({ remaining: new D(700) })]), order([op({ remaining: new D(500) })])], { calendar: { '2026-01-07': 'REST', '2026-01-11': 'WORK' } });
    expect(span(a!)).toEqual(['01-05', '01-06']);
    expect(b!.operations[0]!.days).toEqual([{ date: '2026-01-06', minutes: 260 }, { date: '2026-01-08', minutes: 240 }]);
    const [c] = run([order([op({ remaining: new D(480 * 7) })])], { calendar: { '2026-01-11': 'WORK' } });
    expect(span(c!)).toEqual(['01-05', '01-11']);
  });

  it('后一道从前一道做完那天开始;外加工按天数或约好的日期;已经发出的从发出那天算', () => {
    const steps = (out: Partial<PlannedOperation>) => run([order([op({ remaining: new D(600) }), op({ outsourced: true, centerId: null, unitMinutes: null, outsideDays: 5, ...out }), op({ remaining: new D(100) })])])[0]!.operations.map(span);
    expect(steps({})).toEqual([['01-05', '01-06'], ['01-06', '01-11'], ['01-12', '01-12']]);
    expect(steps({ dueDate: '2026-01-09' })[1]).toEqual(['01-06', '01-09']);
    expect(steps({ dueDate: '2026-01-02' })[1]).toEqual(['01-06', '01-11']); // 约的日期已经来不及
    expect(run([order([op({ outsourced: true, outside: new D(100), sentOn: '2026-01-03', outsideDays: 5 })])])[0]!.operations.map(span)).toEqual([['01-03', '01-08']]);
    expect(run([order([op({ outsourced: true, outside: new D(100), sentOn: '2025-12-01', outsideDays: 5 })])])[0]!.operations.map(span)).toEqual([['12-01', '01-05']]); // 过期没回来,当作今天回来
    expect(run([order([op({ outsourced: true })])])[0]!.operations[0]).toMatchObject({ end: '2026-01-12', guess: true });
  });

  it('料没到就等;前面的单先用库存;没有来源的列成缺料;半成品等它做完', () => {
    const material = (productId: string, left: string, operationId: string | null = null) => ({ id: `${productId}-${left}`, productId, left: new D(left), operationId });
    const second = op({ remaining: new D(10) });
    const [a, b, c] = run(
      [
        order([op({ remaining: new D(10) })], { materials: [material('steel', '60')] }),
        order([op({ remaining: new D(10) })], { materials: [material('steel', '60')] }),
        order([op({ remaining: new D(10) }), second], { materials: [material('steel', '30', second.id), material('box', '5')] }),
      ],
      { stock: { steel: '80' }, incoming: { steel: [{ date: '2026-01-20', quantity: new D(50) }, { date: '2026-01-08', quantity: new D(30) }] } },
    );
    expect([a!.materialsOn, a!.end]).toEqual([null, MONDAY]);
    expect([b!.materialsOn, b!.start, b!.short]).toEqual(['2026-01-20', '2026-01-20', []]); // 剩 20,加 1 月 8 日的 30,还差 10 等 20 日的
    expect(c!.operations.map((o) => o.start)).toEqual([MONDAY, '2026-01-20']); // 只有第二道要等料
    expect(c!.short.map((s) => [s.materialId, s.quantity.toFixed()])).toEqual([['box-5', '5']]);

    // 灯要用灯座;灯座的单排在后面也会先排
    const base = order([op({ remaining: new D(960) })], { productId: 'base' });
    const [lamp, made] = run([order([op({ remaining: new D(10) })], { materials: [material('base', '100')] }), base]);
    expect([made!.end, lamp!.start]).toEqual(['2026-01-06', '2026-01-07']); // 6 日已经排满
  });

  it('没有填工时的当作一个工作日,不占产能;产能太小也不会一直排下去;指定了最早开工日', () => {
    const [a, b] = run([order([op({ unitMinutes: null, remaining: new D(9999) })]), order([op({ remaining: new D(480) })])]);
    expect([a!.operations[0]!.guess, a!.end, b!.end]).toEqual([true, MONDAY, MONDAY]);
    const [far] = run([order([op({ remaining: new D('99999999999999') })])]);
    expect(far!.end).toBe(addDays(MONDAY, 730));
    expect(run([order([op({ notBefore: '2026-01-11' })])])[0]!.start).toBe('2026-01-12'); // 11 日是星期天
  });
});

// ───────────── 接口 ─────────────

let maker: Client;
let finance: Client;
let shelf: string;
let plater: Json;
let center: Json;
const ok = async (sent: Promise<{ status: number; body: Json }>) => {
  const res = await sent;
  if (res.status >= 300) throw new Error(`${res.status} ${JSON.stringify(res.body)}`);
  return res.body;
};
const failed = async (sent: Promise<{ status: number; body: Json }>) => {
  const res = await sent;
  return res.body?.fields?.[0] ?? res.body?.code ?? res.status;
};

/** 架子:用 1 块铝板,冲压自己做,电镀外加工 */
const rack = async () => {
  const [item, plate] = [await ctx.boss.make('products', product({ type: 'FINISHED', nameZh: '架子' })), await ctx.boss.make('products', product({ type: 'MATERIAL', nameZh: '铝板' }))];
  const [cut, coat, id] = [randomUUID(), randomUUID(), randomUUID()];
  await ok(
    ctx.boss.post('/boms', {
      id, productId: item.id, outputQty: '1',
      operations: [{ id: cut, name: '冲压', type: 'INHOUSE' }, { id: coat, name: '电镀', type: 'OUTSOURCED', supplierId: plater.id }],
      lines: [{ id: randomUUID(), productId: plate.id, quantity: '1', scrapPercent: '0' }],
    }),
  );
  await ok(ctx.boss.post(`/boms/${id}/status`, { version: 1, action: 'ACTIVATE' }));
  return { item, plate, cut, coat };
};
const draft = async (item: Json, quantity: string, extra: Json = {}) => {
  const { bomId, materials, operations } = (await maker.get(`/production/orders/options/plan/${item.id}?quantity=${quantity}`)).body;
  return ok(maker.post('/production/orders', { id: randomUUID(), date: today, dueDate: addDays(today, 30), productId: item.id, quantity, bomId, materials, operations, ...extra }));
};
const release = (o: Json) => ok(maker.post(`/production/orders/${o.id}/status`, { version: o.version, action: 'RELEASE' }));
const standard = (r: Json, extra: Json = {}, client = maker) =>
  client.post(`/production/times/${r.item.id}`, {
    version: 0,
    operations: [{ operationId: r.cut, workCenterId: center.id, unitMinutes: '2', setupMinutes: '30' }, { operationId: r.coat, outsideDays: 4 }],
    ...extra,
  });
const scheduled = async (id: string, query = '') => (await ok(maker.get(`/production/schedule${query}`))).orders.find((o: Json) => o.id === id);

beforeAll(async () => {
  [maker, finance] = [await ctx.as('PRODUCTION'), await ctx.as('FINANCE')];
  const w = await ctx.boss.make('warehouses', { code: 'WH1', nameZh: '主仓' });
  shelf = (await ctx.boss.make('locations', { warehouseId: w.id, code: 'A-01' })).id;
  plater = await ctx.boss.make('suppliers', supplier({ code: 'PLATE', name: '光华电镀厂', isSubcontract: true }));
  center = await maker.make('work-centers', { code: 'PRESS', nameZh: '冲压组', dailyHours: '8', rest: 'NONE' });
});

describe('工时、每小时成本和排程页面', () => {
  it('标准工时:按产品保存,生产单自动用它;同时改只有一个成功;别的产品的工序不能填', async () => {
    const r = await rack();
    const both = await Promise.all([standard(r), standard(r)]);
    expect(both.map((x) => x.status).sort()).toEqual([200, 409]);
    expect(await failed(standard(r, { version: 1, operations: [{ operationId: randomUUID() }] }))).toEqual({ path: 'operations.0.operationId', code: 'reference' });
    expect(await failed(standard(r, { version: 1, operations: [{ operationId: r.cut, unitMinutes: '0' }] }))).toEqual({ path: 'operations.0.unitMinutes', code: 'positive' });
    await ok(ctx.boss.post('/stock/documents', { id: randomUUID(), kind: 'IN', date: today, remark: '期初', lines: [{ productId: r.plate.id, locationId: shelf, quantity: '100', unitCost: '3' }] }));
    const o = await draft(r.item, '100');
    expect(await scheduled(o.id)).toBeUndefined();
    expect(await scheduled(o.id, '?draft=1')).toMatchObject({ status: 'DRAFT' });
    await release(o);
    const seen = await scheduled(o.id);
    // 100 × 2 + 30 = 230 分钟,当天做完;电镀 4 天
    expect(seen.operations).toMatchObject([{ name: '冲压', start: today, end: today, minutes: 230, guess: false }, { name: '电镀', start: today, end: addDays(today, 4) }]);
    expect(seen).toMatchObject({ end: addDays(today, 4), late: 0, short: [], materialsOn: null });
    const { body } = await maker.get('/production/schedule');
    expect(body.centers.find((c: Json) => c.id === center.id)).toMatchObject({ dailyHours: '8' });
    expect(body.centers.find((c: Json) => c.id === center.id).weeks[0].booked).toBeGreaterThanOrEqual(230);

    // 做了 40 个:只剩 60 个要排,准备时间不再算
    await ok(maker.post(`/production/orders/${o.id}/reports`, { id: randomUUID(), operationId: o.operations[0].id, kind: 'REPORT', date: today, quantity: '40', worker: '王师傅', hours: '1.5' }));
    expect((await scheduled(o.id)).operations[0]).toMatchObject({ remaining: '60', minutes: 120 });
    expect((await ok(maker.get(`/production/orders/${o.id}`))).reports[0]).toMatchObject({ worker: '王师傅', hours: '1.5' });
  });

  it('一张单可以改急单和工时;跟标准一样的不另外存;可以顺便改标准;没权限的不能改', async () => {
    const r = await rack();
    await ok(standard(r));
    const o = await release(await draft(r.item, '10', { dueDate: today }));
    const now = await ok(maker.get(`/production/orders/${o.id}/schedule`));
    expect(now).toMatchObject({ version: 0, priority: 0, operations: [{ name: '冲压', unitMinutes: '2', workCenterId: center.id }, { name: '电镀', outsideDays: 4 }] });
    const operations = now.operations.map(({ name: _, type: __, supplierName: ___, usualDays: ____, ...x }: Json) => x);
    const set = (body: Json, client = maker) => client.post(`/production/orders/${o.id}/schedule`, { version: 0, priority: 0, operations, ...body });
    await ok(set({ priority: 1 }));
    expect((await ctx.db.productionSchedule.findUniqueOrThrow({ where: { orderId: o.id } })).operations).toEqual([]);
    // 标准改了,这张单跟着变
    await ok(standard(r, { version: 1, operations: [{ operationId: r.cut, workCenterId: center.id, unitMinutes: '3', setupMinutes: '0' }] }));
    expect((await scheduled(o.id)).operations[0].minutes).toBe(30);
    expect((await ok(maker.get(`/production/times/${r.item.id}`))).operations).toHaveLength(2); // 没传的电镀还在
    const mine = [{ ...operations[0], unitMinutes: '5', setupMinutes: '0', notBefore: addDays(today, 2) }, operations[1]];
    expect(await failed(set({ version: 0, operations: mine }))).toBe('conflict');
    await ok(set({ version: 1, operations: mine }));
    const seen = await scheduled(o.id);
    expect(seen).toMatchObject({ late: 6, end: addDays(today, 6) });
    expect(seen.operations[0]).toMatchObject({ start: addDays(today, 2), minutes: 50 });
    await ok(set({ version: 2, operations: mine, asStandard: true }));
    expect((await ok(maker.get(`/production/times/${r.item.id}`))).operations).toEqual(
      expect.arrayContaining([{ operationId: r.cut, workCenterId: center.id, unitMinutes: '5', setupMinutes: '0', outsideDays: null }]),
    );
    expect(await failed(set({ version: 3, priority: 2 }))).toMatchObject({ path: 'priority' });
    expect((await set({ version: 3 }, await ctx.as('WAREHOUSE'))).status).toBe(403);
    expect((await (await ctx.as('SALES')).get('/production/schedule')).status).toBe(403);
    const actions = (await ok(maker.get(`/production/orders/${o.id}/history`))) as unknown as Json[];
    expect(actions.filter((a) => a.action === 'SCHEDULE')).toHaveLength(2); // 只存成标准那次,这张单没有变化
  });

  it('自己做的工序按工时和每小时成本算人工,下达时抄下;每小时成本只有能看加工费的人看得到', async () => {
    const r = await rack();
    await ok(standard(r));
    expect((await maker.get(`/production/rates/${center.id}`)).status).toBe(403);
    expect(await ok(finance.get(`/production/rates/${center.id}`))).toMatchObject({ version: 0, hourlyRate: null, currencyCode: 'CNY' });
    await ok(finance.post(`/production/rates/${center.id}`, { version: 0, hourlyRate: '45' }));
    expect((await finance.post(`/production/rates/${center.id}`, { version: 0, hourlyRate: '50' })).status).toBe(409);
    // 只看改了什么:编号和时间里碰巧也会有 45
    expect(JSON.stringify(((await maker.get(`/master/work-centers/${center.id}/history`)).body as unknown as Json[]).map((h) => h.changes))).not.toContain('45');

    const estimate = (await ok(ctx.boss.get(`/sales-costs/${r.item.id}/estimate`))) as Json;
    expect(estimate.operations.map((x: Json) => x.amount)).toEqual(['1.5', null]); // 2 分钟 ÷ 60 × 45

    const o = await release(await draft(r.item, '100'));
    await ok(finance.post(`/production/rates/${center.id}`, { version: 1, hourlyRate: '60' })); // 下达以后再改,不影响这张单
    await ok(ctx.boss.post('/stock/documents', { id: randomUUID(), kind: 'IN', date: today, remark: '期初', lines: [{ productId: r.plate.id, locationId: shelf, quantity: '100', unitCost: '3' }] }));
    await ok(ctx.boss.post(`/production/orders/${o.id}/issue`, { id: randomUUID(), date: today, lines: [{ materialId: o.materials[0].id, locationId: shelf, quantity: '100' }] }));
    await ok(maker.post(`/production/orders/${o.id}/reports`, { id: randomUUID(), operationId: o.operations[0].id, kind: 'REPORT', date: today, quantity: '100' }));
    for (const kind of ['SEND', 'RECEIVE']) await ok(maker.post(`/production/orders/${o.id}/reports`, { id: randomUUID(), operationId: o.operations[1].id, kind, date: today, quantity: '100' }));
    await ok(ctx.boss.post(`/production/orders/${o.id}/finish`, { id: randomUUID(), date: today, lines: [{ locationId: shelf, quantity: '100' }] }));
    const cost = await ok(finance.get(`/production/orders/${o.id}/cost`));
    // (2 + 30 ÷ 100) ÷ 60 × 45 = 1.725 每件,料 3
    expect(cost).toMatchObject({ material: '300.00', fee: '172.50', absorbed: '472.50', unitCost: '4.7250' });
    expect((await ok(maker.get(`/production/orders/${o.id}`))).operations[0].unitFee).toBeUndefined();
  });

  it('生产日历一天只能有一条;工作中心停用后按没有工时算', async () => {
    await maker.make('calendar-days', { date: '2027-02-17', kind: 'REST', remark: '春节' });
    expect(await failed(maker.post('/master/calendar-days', { id: randomUUID(), date: '2027-02-17', kind: 'WORK' }))).toEqual({ path: 'date', code: 'duplicate' });
    const r = await rack();
    const other = await maker.make('work-centers', { code: 'OLD', nameZh: '旧机器', dailyHours: '1', rest: 'SUN' });
    await ok(standard(r, { operations: [{ operationId: r.cut, workCenterId: other.id, unitMinutes: '60' }] }));
    const o = await release(await draft(r.item, '3'));
    expect((await scheduled(o.id)).operations[0]).toMatchObject({ guess: false, minutes: 180 });
    await ok(maker.post(`/master/work-centers/${other.id}/active`, { version: 1, active: false }));
    expect((await scheduled(o.id)).operations[0]).toMatchObject({ guess: true });
    expect((await (await ctx.as('WAREHOUSE')).post('/master/work-centers', { id: randomUUID(), code: 'X', nameZh: 'X', dailyHours: '1', rest: 'NONE' })).status).toBe(403);
  });

  it('报工汇总:按人和按工序,效率只比两边都有工时的报工,作废的不算', async () => {
    const r = await rack();
    await ok(standard(r)); // 冲压 2 分钟一件
    const on = addDays(today, -9); // 别的测试都报在今天
    const o = await release(await draft(r.item, '300', { date: on }));
    const report = (data: Json) => ok(maker.post(`/production/orders/${o.id}/reports`, { id: randomUUID(), operationId: o.operations[0].id, kind: 'REPORT', date: on, ...data }));
    await report({ quantity: '90', scrap: '10', worker: '甲', hours: '4' });
    await report({ quantity: '60', worker: '甲' }); // 没写工时,不参加效率
    await report({ quantity: '30', worker: '乙', hours: '0.8' });
    await report({ quantity: '50', worker: '乙' });
    const { reports } = await ok(maker.get(`/production/orders/${o.id}`));
    await ok(maker.post(`/production/orders/${o.id}/reports/${reports.find((x: Json) => x.quantity === '50').id}/void`, { reason: '录错' }));
    await ok(maker.post(`/production/orders/${o.id}/reports`, { id: randomUUID(), operationId: o.operations[1].id, kind: 'SEND', date: on, quantity: '20' })); // 发外不是报工
    const { workers, operations } = await ok(maker.get(`/production/work?from=${addDays(on, -1)}&to=${on}`));
    expect(workers).toEqual([
      { name: '甲', reports: 2, quantity: '150', scrap: '10', scrapRate: '6.3', hours: '4', standard: '5.3', efficiency: '83' },
      { name: '乙', reports: 1, quantity: '30', scrap: '0', scrapRate: '0', hours: '0.8', standard: '1', efficiency: '125' },
    ]);
    expect(operations).toEqual([expect.objectContaining({ name: '冲压', quantity: '180', hours: '4.8' })]);
    expect((await ok(maker.get(`/production/work?from=${addDays(on, 1)}&to=${addDays(on, 2)}`))).workers).toEqual([]);
    expect((await maker.get('/production/work')).status).toBe(422);
  });

  it('车间看板:工序进度和今天报的数量对得上,没有客户和价格', async () => {
    const r = await rack();
    await ok(standard(r));
    const o = await release(await draft(r.item, '200'));
    const report = (quantity: string, worker: string) => ok(maker.post(`/production/orders/${o.id}/reports`, { id: randomUUID(), operationId: o.operations[0].id, kind: 'REPORT', date: today, quantity, worker }));
    await report('50', '看板甲');
    await report('30', '看板乙');
    const board = await ok(maker.get('/production/board'));
    const row = board.orders.find((x: Json) => x.id === o.id);
    expect(row.operations[0]).toMatchObject({ good: '80', today: '80' });
    expect(row.operations[1]).toMatchObject({ good: '0', today: '0' });
    expect(board.reports[0]).toMatchObject({ worker: '看板乙', quantity: '30', code: o.code });
    expect(board.people).toBeGreaterThanOrEqual(2);
    expect(board.days).toHaveLength(14);
    expect(JSON.stringify(board)).not.toMatch(/customer|salesOrder|fee|cost/i);
    expect((await (await ctx.as('SALES')).get('/production/board')).status).toBe(403);
  });
});
