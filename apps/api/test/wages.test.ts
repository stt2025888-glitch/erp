import { randomUUID } from 'node:crypto';
import { beforeAll, describe, expect, it } from 'vitest';
import { product, useApp, type Client, type Json } from './helpers.js';

const ctx = useApp();
const today = new Date().toISOString().slice(0, 10);
const month = { from: today, to: today };
let maker: Client;
let finance: Client;

const ok = async (sent: Promise<{ status: number; body: Json }>) => {
  const res = await sent;
  if (res.status >= 300) throw new Error(`${res.status} ${JSON.stringify(res.body)}`);
  return res.body;
};
const failed = async (sent: Promise<{ status: number; body: Json }>) => {
  const res = await sent;
  return res.body?.fields?.[0] ?? res.body?.code ?? res.status;
};
/** 一张已下达的生产单,两道自制工序,名字每次不一样 */
const released = async () => {
  const p = await ctx.boss.make('products', product());
  const id = randomUUID();
  const names = ['冲压', '组装'].map((n) => `${n}-${p.code}`);
  await ok(maker.post('/production/orders', { id, date: today, productId: p.id, quantity: '1000', materials: [], operations: names.map((name) => ({ id: randomUUID(), name, type: 'INHOUSE' })) }));
  const order = await ok(maker.post(`/production/orders/${id}/status`, { version: 1, action: 'RELEASE', note: '' }));
  return { p, order, names };
};
const report = async (order: Json, op: number, worker: string, quantity: string, scrap = '0') => {
  const id = randomUUID();
  await ok(maker.post(`/production/orders/${order.id}/reports`, { id, operationId: order.operations[op].id, kind: 'REPORT', date: today, quantity, scrap, worker }));
  return id;
};
const rate = (productId: string | null, operation: string, unitRate: string, version = 0) => finance.post('/wages/rates', { rates: [{ productId, operation, unitRate, version }] });
const open = (extra: Json = {}) => ok(finance.post('/wages', { id: randomUUID(), ...month, adjustments: [], ...extra }));
const confirm = (s: Json, total = s.total) => finance.post(`/wages/${s.id}/confirm`, { version: s.version, total });
const voidSheet = (s: Json) => finance.post(`/wages/${s.id}/void`, { version: s.version, reason: '算错了' });

beforeAll(async () => {
  [maker, finance] = [await ctx.as('PRODUCTION'), await ctx.as('FINANCE')];
});

describe('计件工资', () => {
  it('按合格数量和单价算;没定单价不能确认;确认后抄下来,改单价和作废报工都动不了它', async () => {
    const { p, order, names } = await released();
    await report(order, 0, '小王', '333', '10');
    await report(order, 0, '小李', '100');
    const last = await report(order, 1, '小王', '200');
    await report(order, 1, '', '50');

    await ok(rate(null, names[0]!, '0.05'));
    await ok(rate(p.id, names[0]!, '0.0555'));
    let sheet = await open({ adjustments: [{ worker: '小李', amount: '-3.5', reason: '借支' }, { worker: '小张', amount: '100', reason: '带新人' }] });
    // 产品自己的单价先用;333 × 0.0555 = 18.4815,每个人的合计到分;废品不算
    expect(sheet.noRate.map((r: Json) => r.operation)).toEqual([names[1]]);
    expect(sheet.noWorker).toBe(1);
    expect(await failed(confirm(sheet))).toBe('wageNoRate');
    await ok(rate(p.id, names[1]!, '0.1'));
    sheet = await ok(finance.get(`/wages/${sheet.id}`));
    expect(Object.fromEntries(sheet.people.map((x: Json) => [x.worker, [x.piece, x.extra, x.total]]))).toEqual({ 小王: ['38.48', '0', '38.48'], 小李: ['5.55', '-3.5', '2.05'], 小张: ['0', '100', '100'] });
    expect(sheet.total).toBe('140.53');

    // 看过以后数字变了,要重新看
    await report(order, 0, '小李', '10');
    expect(await failed(confirm(sheet))).toBe('wageChanged');
    sheet = await ok(finance.get(`/wages/${sheet.id}`));
    expect(sheet.total).toBe('141.09');
    const sent = await Promise.all([confirm(sheet), confirm(sheet)]);
    expect(sent.map((r) => r.status).sort()).toEqual([200, 409]);
    sheet = await ok(finance.get(`/wages/${sheet.id}`));
    expect(sheet).toMatchObject({ status: 'CONFIRMED', total: '141.09' });

    await ok(rate(p.id, names[0]!, '9', 1));
    expect((await ok(finance.get(`/wages/${sheet.id}`))).total).toBe('141.09');
    expect(await failed(rate(p.id, names[0]!, '8', 1))).toBe('conflict');
    expect(await failed(maker.post(`/production/orders/${order.id}/reports/${last}/void`, { reason: '报错' }))).toBe('reportInWage');
    // 算过的报工不会再算一次
    const second = await open();
    expect(second.people).toEqual([]);
    expect(await failed(confirm(second))).toBe('wageEmpty');
    await expect(ctx.db.wageLine.deleteMany({ where: { sheetId: sheet.id } })).rejects.toThrow('record is locked');

    // 付工资登记成“车间工资”;付了就不能作废,作废那笔付款以后才行
    const bank = await ctx.boss.make('bank-accounts', { code: 'WAGE', bankName: '工资户', accountName: '公司', accountNo: '1', currencyCode: 'CNY' });
    const entryId = randomUUID();
    const pay = () => finance.post(`/wages/${sheet.id}/pay`, { version: sheet.version, entryId, date: today, accountId: bank.id });
    const paid = await Promise.all([pay(), pay()]);
    expect(paid.map((r) => r.status)).toEqual([200, 200]);
    sheet = paid[0]!.body;
    const entries = await ctx.db.bankEntry.findMany({ where: { accountId: bank.id } });
    expect(entries.map((e) => [e.type, e.amount.toFixed(), e.reference])).toEqual([['FACTORY_WAGES', '141.09', sheet.code]]);
    expect(await failed(voidSheet(sheet))).toBe('wagePaid');
    await ok(finance.post(`/finance/bank/entries/${entryId}/void`, { version: 1, reason: '付错账户' }));
    await ok(voidSheet(sheet));
    expect((await ok(finance.get(`/wages/${second.id}`))).people.map((x: Json) => x.worker).sort()).toEqual(['小李', '小王'].sort());
    await ok(maker.post(`/production/orders/${order.id}/reports/${last}/void`, { reason: '报错' }));
  });

  it('确认工资和作废报工同时来,只有一边成功', async () => {
    const { order, names } = await released();
    for (const n of names) await ok(rate(null, n, '0'));
    const ids = await Promise.all([1, 2, 3, 4].map((i) => report(order, 0, `并发${i}`, '10')));
    const sheet = await open();
    const [done, ...voided] = await Promise.all([confirm(sheet), ...ids.map((id) => maker.post(`/production/orders/${order.id}/reports/${id}/void`, { reason: '报错' }))]);
    const kept = await ctx.db.wageLine.count({ where: { sheetId: sheet.id, report: { status: 'VOID' } } });
    expect(kept).toBe(0);
    if (done!.status === 200) expect(voided.every((v) => v.status < 300 || v.body.code === 'reportInWage')).toBe(true);
    const now = await ok(finance.get(`/wages/${sheet.id}`));
    if (now.status === 'CONFIRMED') await ok(voidSheet(now));
  });

  it('只有财务和老板看得到;单价表列出没有单价的工序;报工时能选以前的人名', async () => {
    const { p, names } = await released();
    for (const path of ['/wages', '/wages/rates']) expect((await maker.get(path)).status).toBe(403);
    const list = async (query: string) => (await ok(finance.get(`/wages/rates?${query}&q=${p.code}`))).items as Json[];
    expect((await list('status=missing')).map((r) => [r.operation, r.unitRate])).toEqual(names.map((n) => [n, null]));
    await ok(rate(null, names[0]!, '0.2'));
    expect((await list('status=missing')).map((r) => r.operation)).toEqual([names[1]]);
    expect((await list('scope=common')).map((r) => [r.operation, r.unitRate])).toEqual([[names[1], null], [names[0], '0.2']]);
    expect((await ok(maker.get('/production/workers')))).toContain('小王');
    const logs = await ctx.db.auditLog.findMany({ where: { entity: { in: ['piece-rates', 'wage-sheets'] } } });
    expect(logs.length).toBeGreaterThan(5);
  });
});
