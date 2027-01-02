import { randomUUID } from 'node:crypto';
import { beforeAll, describe, expect, it } from 'vitest';
import { marginPercentOf, priceForMargin, standardPrice } from '@erp/shared';
import { D } from '../src/decimal.js';
import { customer, product, useApp, type Client, type Json } from './helpers.js';

const app = useApp();
const fieldCode = (res: { body: Json }, path: string) => res.body.fields?.find((f: Json) => f.path === path)?.code;
const today = new Date().toISOString().slice(0, 10);
const future = '2099-01-31';

let sales: Client & { userId: string };
let other: Client & { userId: string };
let finance: Client & { userId: string };
let shipping: Client;
let buyer: Json;
let cup: Json;
let term: string;
let bank: Json;

const line = (quantity = '100', unitPrice = '2.5', extra: Json = {}): Json => ({
  id: randomUUID(),
  productId: cup.id,
  quantity,
  unitPrice,
  ...extra,
});
const input = (extra: Json = {}): Json => ({
  id: randomUUID(),
  date: today,
  customerId: buyer.id,
  currencyCode: 'USD',
  tradeTerm: 'FOB',
  paymentTermId: term,
  validUntil: future,
  deliveryDate: future,
  lines: [line()],
  ...extra,
});
const ok = (res: { status: number; body: Json }) => {
  if (res.status >= 300) throw new Error(`${res.status} ${JSON.stringify(res.body)}`);
  return res.body;
};
const create = async (kind: string, extra: Json = {}, client: Client = sales) => ok(await client.post(`/sales/${kind}`, input(extra)));
const act = (kind: string, doc: Json, action: string, client: Client = sales, note?: string) =>
  client.post(`/sales/${kind}/${doc.id}/status`, { version: doc.version, action, note });
const effective = async (kind: string, extra: Json = {}, client: Client = sales) => {
  const doc = ok(await act(kind, await create(kind, extra, client), 'SUBMIT', client));
  expect(doc.status).toBe('EFFECTIVE');
  return doc;
};
const change = (kind: string, doc: Json, extra: Json, client: Client = sales) =>
  client.post(`/sales/${kind}/${doc.id}/change`, { id: randomUUID(), version: doc.version, reason: '客户要求', ...extra });
const setCost = async (p: Json, cost: string | null) => {
  const { items } = ok(await finance.get(`/sales-costs?q=${p.code}`));
  ok(await finance.patch(`/sales-costs/${p.id}`, { version: items[0].version, cost }));
};
const setMargin = async (minMarginPercent: string | null) => {
  const { version } = ok(await finance.get('/sales-costs/setting'));
  ok(await finance.patch('/sales-costs/setting', { version, minMarginPercent }));
};

beforeAll(async () => {
  [sales, other, finance, shipping] = await Promise.all([
    app.as('SALES'),
    app.as('SALES'),
    app.as('FINANCE'),
    app.as('SHIPPING'),
  ]);
  await app.boss.make('exchange-rates', { currencyCode: 'USD', date: '2026-01-01', rate: '7.1234' });
  buyer = await app.boss.make('customers', customer(sales.userId));
  cup = await app.boss.make('products', product({ nameEn: 'Steel cup' }));
  term = (await app.db.paymentTerm.findFirstOrThrow({ where: { code: 'TT30-BL' } })).id;
  bank = await app.boss.make('bank-accounts', {
    code: 'USD1', currencyCode: 'USD', accountName: 'Test Co', accountNo: '123', bankName: 'Test Bank',
  });
});

describe('草稿', () => {
  it('保存原币金额、汇率和本位币金额,并锁定本位币', async () => {
    const q = await create('quotations', {
      lines: [line('3', '1.005'), line('1000', '12.3456')],
      charges: [{ id: randomUUID(), name: '模具费', amount: '50' }],
      discount: '0.62',
    });
    // 3.02 + 12345.60 − 0.62 + 50;× 7.1234
    expect(q).toMatchObject({ status: 'DRAFT', goodsAmount: '12348.62', total: '12398', rate: '7.1234', baseTotal: '88315.91' });
    expect(q.code).toMatch(new RegExp(`^QT${today.slice(0, 7).replace('-', '')}-\\d{3}$`));
    const company = ok(await app.boss.get('/company'));
    expect(company.baseCurrencyLockedAt).not.toBeNull();
    expect(fieldCode(await app.boss.patch('/company', { version: company.version, baseCurrencyCode: 'USD' }), 'baseCurrencyCode')).toBe('lockedByDocuments');
  });

  it('同一张表单同时提交 5 次只建一张;同时建 10 张编号不重复', async () => {
    const same = input();
    const results = await Promise.all(Array.from({ length: 5 }, () => sales.post('/sales/orders', same)));
    expect(new Set(results.map((r) => ok(r).code)).size).toBe(1);
    expect(await app.db.auditLog.count({ where: { entityId: same.id } })).toBe(1);
    const docs = await Promise.all(Array.from({ length: 10 }, () => create('orders')));
    expect(new Set(docs.map((d) => d.code)).size).toBe(10);
  });

  it('两个人同时改,后保存的被拒绝;没有改动不增加版本号', async () => {
    const o = await create('orders');
    const results = await Promise.all(
      ['5', '6'].map((unitPrice) =>
        sales.patch(`/sales/orders/${o.id}`, { version: 1, lines: [{ ...o.lines[0], unitPrice }] }),
      ),
    );
    expect(results.map((r) => r.status).sort()).toEqual([200, 409]);
    const same = ok(await sales.patch(`/sales/orders/${o.id}`, { version: 2, remark: '' }));
    expect(same.version).toBe(2);
  });

  it('改行、加行、删行,行的 id 不变', async () => {
    const o = await create('orders', { lines: [line('1', '1'), line('2', '1'), line('3', '1')] });
    const [a, b, c] = o.lines;
    const extra = line('9', '1');
    const next = ok(await sales.patch(`/sales/orders/${o.id}`, { version: 1, lines: [c, { ...a, quantity: '7' }, extra] }));
    expect(next.lines.map((l: Json) => [l.id, l.quantity])).toEqual([[c.id, '3'], [a.id, '7'], [extra.id, '9']]);
    expect(next.total).toBe('19');
    expect(b.id).toBeTruthy();
  });

  it('拦住不合理的内容', async () => {
    const bad = async (extra: Json, path: string) => fieldCode(await sales.post('/sales/orders', input(extra)), path);
    expect(await bad({ lines: [line('1.5')] }, 'lines.0.quantity')).toBe('scale');
    expect(await bad({ lines: [line('0')] }, 'lines.0.quantity')).toBe('positive');
    expect(await bad({ lines: [line('99999999999999', '999999999999')] }, 'lines.0.unitPrice')).toBe('range');
    expect(await bad({ discount: '250.01' }, 'discount')).toBe('discountTooLarge');
    expect(await bad({ discount: '0.001' }, 'discount')).toBe('scale');
    expect(await bad({ date: future }, 'date')).toBe('futureDate');
    expect(await bad({ customerId: randomUUID() }, 'customerId')).toBe('reference');
    const cny = await app.boss.make('bank-accounts', { code: 'CNY1', currencyCode: 'CNY', accountName: 'A', accountNo: '1', bankName: 'B' });
    expect(await bad({ bankAccountId: cny.id }, 'bankAccountId')).toBe('bankCurrency');
    const gone = await app.boss.make('products', product());
    await app.boss.post(`/master/products/${gone.id}/active`, { version: 1, active: false });
    expect(await bad({ lines: [{ ...line(), productId: gone.id }] }, 'lines.0.productId')).toBe('referenceInactive');
    const taken = await create('orders');
    const stolen = await sales.post('/sales/orders', input({ lines: [{ ...line(), id: taken.lines[0].id }] }));
    expect(stolen.status).toBe(422);
  });

  it('200 行也能保存', async () => {
    const o = await create('orders', { lines: Array.from({ length: 200 }, (_, i) => line(String(i + 1), '0.01')) });
    expect(o.total).toBe('201');
  });
});

describe('提交和状态', () => {
  it('没填完或没有汇率不能提交', async () => {
    const empty = await create('orders', { tradeTerm: null, paymentTermId: null, deliveryDate: null, lines: [] });
    const res = await act('orders', empty, 'SUBMIT');
    expect(['tradeTerm', 'paymentTermId', 'deliveryDate'].map((f) => fieldCode(res, f))).toEqual(['required', 'required', 'required']);
    expect(fieldCode(res, 'lines')).toBe('salesNoLines');
    const past = await create('quotations', { validUntil: '2020-01-01' });
    expect(fieldCode(await act('quotations', past, 'SUBMIT'), 'validUntil')).toBe('beforeDate');
    const eur = await create('orders', { currencyCode: 'EUR' });
    expect(eur).toMatchObject({ rate: null, baseTotal: null });
    expect(fieldCode(await act('orders', eur, 'SUBMIT'), 'currencyCode')).toBe('rateMissing');
    expect((await act('orders', eur, 'VOID')).body.status).toBe('VOID');
  });

  it('汇率取单据日期当天或之前最近的一条', async () => {
    await app.boss.make('exchange-rates', { currencyCode: 'GBP', date: '2026-02-01', rate: '9' });
    await app.boss.make('exchange-rates', { currencyCode: 'GBP', date: '2026-03-01', rate: '10' });
    expect(await create('orders', { currencyCode: 'GBP', date: '2026-02-28' })).toMatchObject({ rate: '9', rateDate: '2026-02-01' });
    expect(await create('orders', { currencyCode: 'GBP', date: '2026-01-31' })).toMatchObject({ rate: null });
    expect(await create('orders', { currencyCode: 'CNY' })).toMatchObject({ rate: '1', baseTotal: '250' });
  });

  it('生效后锁定,基础资料再改也不影响;接口和数据库都不能改或删', async () => {
    const p = await app.boss.make('products', product({ nameEn: 'Old name' }));
    const o = await effective('orders', { lines: [{ ...line(), productId: p.id }], bankAccountId: bank.id });
    ok(await app.boss.patch(`/master/products/${p.id}`, { version: 1, nameEn: 'New name' }));
    expect(fieldCode(await app.boss.patch(`/master/products/${p.id}`, { version: 2, unitCode: 'SET' }), 'unitCode')).toBe('productInSales');
    const again = ok(await sales.get(`/sales/orders/${o.id}`));
    expect(again.lines[0].nameEn).toBe('Old name');
    expect(again.bank.accountNo).toBe('123');
    expect((await sales.patch(`/sales/orders/${o.id}`, { version: o.version, remark: 'x' })).body.code).toBe('salesStatus');
    expect((await sales.call('DELETE', `/sales/orders/${o.id}`)).status).toBe(404);
    await expect(app.db.$executeRaw`UPDATE "SalesDocument" SET total = 1 WHERE id = ${o.id}::uuid`).rejects.toThrow();
    await expect(app.db.$executeRaw`UPDATE "SalesDocument" SET status = 'DRAFT' WHERE id = ${o.id}::uuid`).rejects.toThrow();
    await expect(app.db.$executeRaw`UPDATE "SalesLine" SET quantity = 1 WHERE "documentId" = ${o.id}::uuid`).rejects.toThrow();
    await expect(app.db.$executeRaw`DELETE FROM "SalesDocument" WHERE id = ${o.id}::uuid`).rejects.toThrow();
  });

  it('草稿提交时重新抄产品名称', async () => {
    const p = await app.boss.make('products', product({ nameEn: 'Draft name' }));
    const o = await create('orders', { lines: [{ ...line(), productId: p.id }] });
    await app.boss.patch(`/master/products/${p.id}`, { version: 1, nameEn: 'Final name' });
    expect(ok(await act('orders', o, 'SUBMIT')).lines[0].nameEn).toBe('Final name');
  });

  it('作废要写原因;完成后可以重新打开;报价单不能完成', async () => {
    const o = await effective('orders');
    expect(fieldCode(await act('orders', o, 'VOID'), 'note')).toBe('required');
    const done = ok(await act('orders', o, 'COMPLETE', finance));
    expect(done.status).toBe('DONE');
    expect((await act('orders', done, 'VOID', sales, 'x')).body.code).toBe('salesStatus');
    const open = ok(await act('orders', done, 'REOPEN'));
    expect(ok(await act('orders', open, 'VOID', sales, '客户取消')).statusNote).toBe('客户取消');
    expect((await act('quotations', await effective('quotations'), 'COMPLETE')).body.code).toBe('salesStatus');
  });

  it('业务员不能自己标已完成,财务和审批人可以', async () => {
    const o = await effective('orders');
    expect((await act('orders', o, 'COMPLETE')).status).toBe(403);
    expect((await act('orders', o, 'COMPLETE', shipping)).status).toBe(403);
    const done = ok(await act('orders', o, 'COMPLETE', finance));
    expect((await act('orders', done, 'REOPEN', shipping)).status).toBe(403);
    expect(ok(await act('orders', done, 'REOPEN', finance)).status).toBe('EFFECTIVE');
    // 其他操作财务仍然不能做
    expect((await act('orders', done, 'VOID', finance, 'x')).status).toBe(403);
  });
});

describe('审批', () => {
  it('低于最低利润率要审批,业务员看不到成本和原因', async () => {
    const p = await app.boss.make('products', product());
    await setCost(p, '14.24'); // 2.5 × 7.1234 = 17.8085,利润率 20.03%
    await setMargin('20');
    const lines = () => [line('100', '2.5', { productId: p.id })];
    await effective('quotations', { lines: lines() });
    const o = ok(await act('quotations', await create('quotations', { lines: lines(), discount: '1' }), 'SUBMIT'));
    expect(o.status).toBe('PENDING');
    expect(o.approvalReasons).toEqual([]);
    expect(JSON.stringify(o)).not.toMatch(/unitCost|margin|MARGIN|14\.24/i);
    expect(JSON.stringify(ok(await sales.get(`/sales/quotations/${o.id}/history`)))).not.toMatch(/14\.24|MARGIN/);
    const seen = ok(await finance.get(`/sales/quotations/${o.id}`));
    expect(seen.approvalReasons).toEqual(['MARGIN']);
    expect(seen.margin).toMatchObject({ missing: 0, cost: '1424.00', profit: '349.73', percent: '19.71' });
    expect(seen.lines[0].marginPercent).toBe('19.71');

    expect((await act('quotations', o, 'APPROVE')).status).toBe(403);
    expect((await act('quotations', o, 'APPROVE', finance)).status).toBe(403);
    expect(fieldCode(await act('quotations', o, 'REJECT', app.boss), 'note')).toBe('required');
    const back = ok(await act('quotations', o, 'REJECT', app.boss, '价格太低'));
    expect(back).toMatchObject({ status: 'DRAFT', statusNote: '价格太低' });
    const again = ok(await act('quotations', back, 'SUBMIT'));
    const both = await Promise.all([1, 2].map(() => act('quotations', again, 'APPROVE', app.boss)));
    expect(both.map((r) => r.status).sort()).toEqual([200, 409]);
    await setMargin(null);
  });

  it('有审批权限的人提交直接生效;单价 0 要审批;可以撤回', async () => {
    const lines = () => [line(), line('1', '0')];
    await effective('orders', { lines: lines() }, app.boss);
    const o = ok(await act('orders', await create('orders', { lines: lines() }), 'SUBMIT'));
    expect(o).toMatchObject({ status: 'PENDING', approvalReasons: ['ZERO_PRICE'] });
    expect(ok(await act('orders', o, 'WITHDRAW')).status).toBe('DRAFT');
  });

  it('超过信用额度要审批,两张同时提交也不会漏;完成后释放额度', async () => {
    const c = await app.boss.make('customers', customer(sales.userId, { creditLimit: '400' }));
    const [a, b] = [await create('orders', { customerId: c.id }), await create('orders', { customerId: c.id })];
    const results = await Promise.all([a, b].map((d) => act('orders', d, 'SUBMIT')));
    expect(results.map((r) => ok(r).status).sort()).toEqual(['EFFECTIVE', 'PENDING']);
    const first = results.find((r) => r.body.status === 'EFFECTIVE')!.body;
    const second = results.find((r) => r.body.status === 'PENDING')!.body;
    expect(second.approvalReasons).toEqual(['CREDIT']);
    ok(await act('orders', first, 'COMPLETE', finance));
    const retry = ok(await act('orders', ok(await act('orders', second, 'WITHDRAW')), 'SUBMIT'));
    expect(retry.status).toBe('EFFECTIVE');
    // 其他币种折算:1068.51 CNY = 150 USD,250 + 150 刚好 400
    await effective('orders', { customerId: c.id, currencyCode: 'CNY', lines: [line('1', '1068.51')] });
    expect(ok(await act('orders', await create('orders', { customerId: c.id, lines: [line('1', '0.01')] }), 'SUBMIT')).status).toBe('PENDING');
    // 报价不占用额度
    await effective('quotations', { customerId: c.id });
  });

  it('单价不是 0,但金额四舍五入后是 0,也要审批', async () => {
    const o = ok(await act('orders', await create('orders', { lines: [line(), line('1', '0.004')] }), 'SUBMIT'));
    expect(o.lines[1].amount).toBe('0');
    expect(o).toMatchObject({ status: 'PENDING', approvalReasons: ['ZERO_PRICE'] });
    await effective('orders', { lines: [line('1', '0.005')] }); // 0.01
  });

  it('重新打开订单会超过额度时,只有能审批的人可以打开', async () => {
    const c = await app.boss.make('customers', customer(sales.userId, { creditLimit: '400' }));
    const first = ok(await act('orders', await effective('orders', { customerId: c.id }), 'COMPLETE', finance));
    const second = await effective('orders', { customerId: c.id });
    const refused = await act('orders', first, 'REOPEN');
    expect(refused).toMatchObject({ status: 422, body: { code: 'reopenOverCredit' } });
    expect(ok(await sales.get(`/sales/orders/${first.id}`)).status).toBe('DONE');
    // 额度够了,业务员自己就能打开
    const closed = ok(await act('orders', second, 'COMPLETE', finance));
    const open = ok(await act('orders', first, 'REOPEN'));
    expect(open.status).toBe('EFFECTIVE');
    expect(ok(await act('orders', closed, 'REOPEN', app.boss)).status).toBe('EFFECTIVE');
  });

  it('待审批的订单显示现在的额度占用,不是提交时的', async () => {
    const c = await app.boss.make('customers', customer(sales.userId, { creditLimit: '400' }));
    const free = { customerId: c.id, lines: [line(), line('1', '0')] };
    const waiting = ok(await act('orders', await create('orders', free), 'SUBMIT'));
    expect(waiting.approvalReasons).toEqual(['ZERO_PRICE']);
    const credit = async (id: string) => ok(await app.boss.get(`/sales/orders/${id}`)).credit;
    expect(await credit(waiting.id)).toEqual({ limit: '400', currencyCode: 'USD', used: '250', over: false });
    const other = await effective('orders', { customerId: c.id });
    expect(await credit(waiting.id)).toEqual({ limit: '400', currencyCode: 'USD', used: '500', over: true });
    // 变更按改后的金额算,自己原来的金额不重复算
    expect(await credit(other.id)).toBeUndefined();
    ok(await change('orders', other, { lines: [{ ...other.lines[0], quantity: '200' }] }));
    expect(await credit(other.id)).toMatchObject({ used: '500', over: true });
    // 没设额度的客户不显示
    const none = ok(await act('orders', await create('orders', { lines: [line('1', '0')] }), 'SUBMIT'));
    expect(await credit(none.id)).toBeNull();
  });
});

describe('变更', () => {
  it('直接生效的变更:版本加 1,旧版本和原因保留,行 id 和汇率不变', async () => {
    const o = await effective('orders', { date: '2026-01-05' });
    await app.boss.make('exchange-rates', { currencyCode: 'USD', date: '2026-01-04', rate: '6.5' });
    const id = randomUUID();
    const body = { id, version: o.version, reason: '客户加单', lines: [{ ...o.lines[0], quantity: '200' }, line('1', '3')] };
    const results = await Promise.all([1, 2].map(() => sales.post(`/sales/orders/${o.id}/change`, body)));
    expect(results.map((r) => r.status).sort()).toEqual([200, 200]);
    const next = ok(await sales.get(`/sales/orders/${o.id}`));
    expect(next).toMatchObject({ revision: 2, total: '503', rate: '7.1234', status: 'EFFECTIVE' });
    expect(next.lines[0].id).toBe(o.lines[0].id);
    expect(next.changes).toHaveLength(1);
    expect(next.changes[0]).toMatchObject({ status: 'APPLIED', revision: 2, reason: '客户加单', before: { total: '250' } });
    const [log] = ok(await sales.get(`/sales/orders/${o.id}/history`)) as unknown as Json[];
    expect(log).toMatchObject({ action: 'CHANGE', changes: { total: ['250 USD', '503 USD'] } });
  });

  it('要审批的变更:通过前仍是旧内容,期间不能做别的', async () => {
    const q = await effective('quotations');
    const free = { lines: [{ ...q.lines[0], unitPrice: '0' }] };
    const pending = ok(await change('quotations', q, free));
    expect(pending).toMatchObject({ status: 'EFFECTIVE', revision: 1, total: '250', changes: [{ status: 'PENDING' }] });
    expect((await change('quotations', pending, { remark: 'x' })).body.code).toBe('salesChangePending');
    expect((await act('quotations', pending, 'VOID', sales, 'x')).body.code).toBe('salesChangePending');
    expect((await sales.post(`/sales/quotations/${q.id}/order`, { id: randomUUID(), date: today })).body.code).toBe('salesChangePending');
    const list = ok(await app.boss.get('/sales/quotations?status=PENDING'));
    expect(list.items.find((d: Json) => d.id === q.id)).toMatchObject({ changePending: true });

    const rejected = ok(await act('quotations', pending, 'REJECT', app.boss, '不行'));
    expect(rejected).toMatchObject({ total: '250', changes: [{ status: 'REJECTED', note: '不行' }] });
    const applied = ok(await act('quotations', ok(await change('quotations', rejected, free)), 'APPROVE', app.boss));
    expect(applied).toMatchObject({ status: 'EFFECTIVE', revision: 2, total: '0' });
  });

  it('审批过的单据,价格和金额没动时改交期不用再审批;动了价格、贸易条款或增加金额才要', async () => {
    const c = await app.boss.make('customers', customer(sales.userId, { creditLimit: '100' }));
    const waiting = ok(await act('orders', await create('orders', { customerId: c.id, lines: [line(), line('1', '0')] }), 'SUBMIT'));
    expect(waiting.approvalReasons).toEqual(['ZERO_PRICE', 'CREDIT']);
    const o = ok(await act('orders', waiting, 'APPROVE', app.boss));
    const later = ok(await change('orders', o, { deliveryDate: '2099-03-01', remark: '改交期' }));
    expect(later).toMatchObject({ revision: 2, deliveryDate: '2099-03-01', changes: [{ status: 'APPLIED' }] });
    const reasons = async (extra: Json) => {
      const next = ok(await change('orders', ok(await sales.get(`/sales/orders/${o.id}`)), extra));
      ok(await act('orders', next, 'WITHDRAW'));
      return next.changes[0].approvalReasons;
    };
    expect(await reasons({ tradeTerm: 'DDP' })).toEqual(['ZERO_PRICE']);
    expect(await reasons({ charges: [{ id: randomUUID(), name: '运费', amount: '1' }] })).toEqual(['CREDIT']);
    expect(await reasons({ lines: [{ ...o.lines[0], quantity: '101' }, o.lines[1]] })).toEqual(['ZERO_PRICE', 'CREDIT']);
  });

  it('客户、币种和日期不能变更;必须写原因;没有改动不算变更', async () => {
    const o = await effective('orders');
    expect(fieldCode(await change('orders', o, { currencyCode: 'CNY' }), 'currencyCode')).toBe('immutable');
    expect(fieldCode(await change('orders', o, { date: '2026-01-02' }), 'date')).toBe('immutable');
    expect(fieldCode(await change('orders', o, { reason: '', remark: 'x' }), 'reason')).toBe('required');
    expect((await change('orders', o, {})).body.code).toBe('salesNoChange');
    expect(fieldCode(await change('orders', o, { deliveryDate: null }), 'deliveryDate')).toBe('required');
  });

  it('产品改了名称或停用,改别的内容时旧行不受影响', async () => {
    const p = await app.boss.make('products', product({ nameEn: 'Before' }));
    const o = await effective('orders', { lines: [{ ...line(), productId: p.id }] });
    await app.boss.patch(`/master/products/${p.id}`, { version: 1, nameEn: 'After' });
    await app.boss.post(`/master/products/${p.id}/active`, { version: 2, active: false });
    const next = ok(await change('orders', o, { remark: 'ship early' }));
    expect(next.lines[0].nameEn).toBe('Before');
  });
});

describe('收款', () => {
  const pay = (o: Json, amount: string, extra: Json = {}, client: Client = finance) =>
    client.post('/sales-receipts', { id: randomUUID(), documentId: o.id, date: today, amount, ...extra });
  const state = async (o: Json, client: Client = sales) => ok(await client.get(`/sales-receipts/order/${o.id}`));

  it('定金和余款:抄下汇率和账户,不能收多,作废后重新算;只有财务和老板能登记', async () => {
    const o = await effective('orders', { tolerancePercent: '5', lines: [line('100', '10')] }); // 1000 USD,30% 定金
    const first = ok(await pay(o, '300', { bankFee: '15', bankAccountId: bank.id, reference: 'TT-1' }));
    expect(first).toMatchObject({ amount: '300', bankFee: '15', currencyCode: 'USD', baseCurrencyCode: 'CNY', bank: 'USD1 Test Bank', status: 'VALID' });
    expect(first.baseAmount).toBe((300 * Number(first.rate)).toFixed(2).replace(/\.?0+$/, ''));
    expect(await state(o)).toMatchObject({ total: '1000', deposit: '300', received: '300', outstanding: '700' });
    expect(fieldCode(await pay(o, '750.01'), 'amount')).toBe('receiptTooMuch');
    expect(fieldCode(await pay(o, '1.001'), 'amount')).toBe('scale');
    expect(fieldCode(await pay(o, '0'), 'amount')).toBe('positive');
    expect(fieldCode(await pay(o, '1', { bankFee: '2' }), 'bankFee')).toBe('receiptFee');
    expect(fieldCode(await pay(o, '1', { date: '2999-01-01' }), 'date')).toBe('futureDate');
    expect((await pay(o, '1', {}, sales)).status).toBe(403);
    ok(await pay(o, '750'));
    expect(await state(o)).toMatchObject({ received: '1050', outstanding: '-50' });

    // 同一个水单号登记在两张订单上:两边都提醒,不拦住;看不到的客户不提醒
    const again = await effective('orders', { lines: [line('10', '10')] });
    const second = ok(await pay(again, '10', { reference: 'tt-1' }));
    expect((await state(again)).items[0].sameReference).toEqual([o.code]);
    expect((await state(o)).items.map((r: Json) => r.sameReference)).toEqual([[again.code], []]);
    ok(await finance.post(`/sales-receipts/${second.id}/void`, { version: 1, reason: '重复' }));
    expect((await state(o)).items[0].sameReference).toEqual([]);

    // 有收款的订单不能作废
    expect((await act('orders', o, 'VOID', sales, '取消')).body.code).toBe('orderHasReceipts');
    expect((await finance.post(`/sales-receipts/${first.id}/void`, { version: 1 })).status).toBe(422);
    const gone = ok(await finance.post(`/sales-receipts/${first.id}/void`, { version: 1, reason: '录错订单' }));
    expect(gone).toMatchObject({ status: 'VOID', voidReason: '录错订单' });
    expect((await finance.post(`/sales-receipts/${first.id}/void`, { version: 1, reason: '再来' })).status).toBe(409);
    expect(await state(o)).toMatchObject({ received: '750', outstanding: '250' });
    const log = ok(await sales.get(`/sales/orders/${o.id}/history`)) as unknown as Json[];
    expect(log.slice(0, 3).map((e) => e.action)).toEqual(['RECEIPT_VOID', 'RECEIPT', 'RECEIPT']);
    expect((await other.get(`/sales-receipts/order/${o.id}`)).status).toBe(404);
  });

  it('重复提交只登记一笔;同时登记两笔也不会收多;草稿不能收款;数据库不让改和删', async () => {
    const o = await effective('orders', { lines: [line('10', '10')] });
    const id = randomUUID();
    const twice = await Promise.all([1, 2, 3].map(() => pay(o, '60', { id })));
    expect(twice.map((r) => r.status)).toEqual([201, 201, 201]);
    const both = await Promise.all([pay(o, '30'), pay(o, '30')]);
    expect(both.map((r) => r.status).sort()).toEqual([201, 422]);
    expect(await state(o)).toMatchObject({ received: '90', items: [{}, {}] });
    expect((await pay(await create('orders'), '1')).body.code).toBe('salesStatus');
    await expect(app.db.salesReceipt.update({ where: { id }, data: { amount: '1' } })).rejects.toThrow(/locked/);
    await expect(app.db.salesReceipt.delete({ where: { id } })).rejects.toThrow(/locked/);
  });

  it('一笔钱付几张订单:手续费按金额分摊,要么全部登记要么都不登记;重复提交不会多登', async () => {
    const c = await app.boss.make('customers', customer(sales.userId, { currencyCode: 'USD' }));
    const [a, b] = [await effective('orders', { customerId: c.id, lines: [line('10', '10')] }), await effective('orders', { customerId: c.id, lines: [line('20', '10')] })];
    const split = (lines: Json[], extra: Json = {}, client: Client = finance) =>
      client.post('/sales-receipts/split', { customerId: c.id, date: today, amount: '250', bankFee: '10.01', reference: 'TT-SPLIT', lines, ...extra });
    const row = (o: Json, amount: string) => ({ id: randomUUID(), documentId: o.id, amount });
    expect((await split([row(a, '100'), row(b, '150')], {}, sales)).status).toBe(403);
    expect(fieldCode(await split([row(a, '100'), row(b, '149')]), 'amount')).toBe('receiptSplit');
    expect(fieldCode(await split([row(a, '150'), row(b, '100')]), 'lines.0.amount')).toBe('receiptTooMuch');
    expect(fieldCode(await split([row(b, '149'), row(a, '101')]), 'lines.1.amount')).toBe('receiptTooMuch');
    expect((await state(b)).received).toBe('0');
    const foreign = await effective('orders', { lines: [line('100', '10')] });
    expect(fieldCode(await split([row(a, '100'), row(foreign, '150')]), 'lines.1.documentId')).toBe('receiptMixed');

    const lines = [row(a, '100'), row(b, '150')];
    const sent = await Promise.all([1, 2, 3].map(() => split(lines)));
    expect(sent.map((r) => r.status)).toEqual([201, 201, 201]);
    const [x, y] = [await state(a), await state(b)];
    expect([x.received, x.items.length, y.received, y.items.length]).toEqual(['100', 1, '150', 1]);
    expect([x.items[0].bankFee, y.items[0].bankFee]).toEqual(['4', '6.01']);
    expect(x.items[0]).toMatchObject({ splitWith: [b.code], sameReference: [], reference: 'TT-SPLIT' });
    const both = await Promise.all([1, 2].map(() => split([row(b, '50')], { amount: '50', bankFee: null })));
    expect(both.map((r) => r.status).sort()).toEqual([201, 422]);
  });

  it('业务提成:按当月收款扣掉退款乘比例;比例从设的那个月起用;业务员只看到自己的', async () => {
    const seller = await app.as('SALES');
    const c = await app.boss.make('customers', customer(seller.userId, { currencyCode: 'USD' }));
    const o = await effective('orders', { customerId: c.id, lines: [line('100', '10')] }, app.boss);
    const first = ok(await pay(o, '400', { date: '2026-02-10' }));
    ok(await pay(o, '200', { date: '2026-02-28' }));
    ok(await pay(o, '100', { date: '2026-03-01' }));
    const refund = ok(await finance.post('/sales-receipts/refunds', { id: randomUUID(), documentId: o.id, date: '2026-02-20', amount: '100', reason: '多付' }));
    const of = async (month: string, client: Client = app.boss) => ok(await client.get(`/sales-commission?month=${month}`)).rows.find((r: Json) => r.id === seller.userId);
    const set = (month: string, percent: unknown, version = 0, client: Client = app.boss) => client.patch(`/sales-commission/${month}/${seller.userId}`, { percent, version });
    const base = new D(first.baseAmount).plus(new D(first.rate).times('200')).minus(refund.baseAmount);
    expect(await of('2026-02')).toMatchObject({ percent: null, commission: null, received: base.toFixed(), items: [{}, { amount: `-${refund.baseAmount}` }, {}] });
    expect((await set('2026-01', '3', 0, seller)).status).toBe(403);
    expect((await set('2026-01', '3', 0, finance)).status).toBe(403);
    expect(fieldCode(await set('2026-01', '101'), 'percent')).toBe('range');
    const twice = await Promise.all([set('2026-01', '3'), set('2026-01', '3')]);
    expect(twice.map((r) => r.status).sort()).toEqual([200, 409]);
    ok(await set('2026-03', '5'));
    expect(await of('2026-02')).toMatchObject({ percent: '3', since: '2026-01', version: 0, commission: base.times('0.03').toDecimalPlaces(2).toFixed() });
    expect((await of('2026-03')).percent).toBe('5');
    expect((await of('2025-12')).percent).toBeNull();
    const own = ok(await seller.get('/sales-commission?month=2026-02'));
    expect(own).toMatchObject({ canSet: false, rows: [{ id: seller.userId, percent: '3' }] });
    expect(ok(await finance.get('/sales-commission?month=2026-02')).rows.some((r: Json) => r.id === seller.userId)).toBe(false);
    ok(await finance.post(`/sales-receipts/${first.id}/void`, { version: 1, reason: '录错' }));
    expect((await of('2026-02')).items).toHaveLength(2);
  });

  it('退款:不能退得比收到的多,重复提交只退一笔;退清以后订单可以作废;占用的额度和对账单跟着变', async () => {
    const back = (o: Json, amount: string, extra: Json = {}, client: Client = finance) =>
      client.post('/sales-receipts/refunds', { id: randomUUID(), documentId: o.id, date: today, amount, reason: '客户多付', ...extra });
    const c = await app.boss.make('customers', customer(sales.userId, { currencyCode: 'USD', creditLimit: '1000' }));
    const o = await effective('orders', { customerId: c.id, tolerancePercent: '10', lines: [line('10', '10')] });
    expect(fieldCode(await back(o, '1'), 'amount')).toBe('refundTooMuch');
    const receipt = ok(await pay(o, '110'));
    expect(fieldCode(await back(o, '10', { reason: '' }), 'reason')).toBe('required');
    expect((await back(o, '10', {}, sales)).status).toBe(403);
    const id = randomUUID();
    const twice = await Promise.all([1, 2, 3].map(() => back(o, '10', { id, bankFee: '15', bankAccountId: bank.id, reference: 'RF-1' })));
    expect(twice.map((r) => r.status)).toEqual([201, 201, 201]);
    expect(twice[0]!.body).toMatchObject({ amount: '10', bankFee: '15', bank: 'USD1 Test Bank', reason: '客户多付', status: 'VALID' });
    expect(await state(o)).toMatchObject({ received: '100', refunded: '10', outstanding: '0', items: [{}], refunds: [{ id }] });
    const paper = ok(await sales.get(`/sales-receipts/statement/${c.id}?from=${o.date}&to=${today}`));
    expect(paper.accounts).toMatchObject([{ ordered: '100', received: '100', closing: '0', rows: [{ debit: '100' }, { credit: '110' }, { debit: '10', reference: 'Refund RF-1' }] }]);
    // 退过款以后,收款不能随便作废
    expect((await finance.post(`/sales-receipts/${receipt.id}/void`, { version: 1, reason: '录错' })).body.code).toBe('receiptRefunded');
    // 同时退两笔,只有一笔够退
    const both = await Promise.all([back(o, '60', { reason: '取消订单' }), back(o, '60', { reason: '取消订单' })]);
    expect(both.map((r) => r.status).sort()).toEqual([201, 422]);
    expect((await act('orders', o, 'VOID', sales, '取消')).body.code).toBe('orderHasReceipts');
    ok(await back(o, '40', { reason: '取消订单' }));
    expect(ok(await sales.get(`/sales-receipts/balance/${c.id}`)).credit.used).toBe('100');
    ok(await act('orders', o, 'VOID', sales, '客户取消'));
    // 订单作废后钱已经结清,不能只作废其中一笔
    expect((await finance.post(`/sales-receipts/refunds/${id}/void`, { version: 1, reason: '录错' })).body.code).toBe('salesStatus');
    await expect(app.db.salesRefund.update({ where: { id }, data: { amount: '1' } })).rejects.toThrow(/locked/);
    const log = ok(await sales.get(`/sales/orders/${o.id}/history`)) as unknown as Json[];
    expect(log.map((e) => e.action)).toContain('REFUND');
  });

  it('作废退款后按没退过算;锁账以前的日期不能收退款', async () => {
    const o = await effective('orders', { lines: [line('10', '10')] });
    ok(await pay(o, '50'));
    const r = ok(await finance.post('/sales-receipts/refunds', { id: randomUUID(), documentId: o.id, date: today, amount: '20', reason: '退定金' }));
    expect(await state(o)).toMatchObject({ received: '30', outstanding: '70' });
    ok(await finance.post(`/sales-receipts/refunds/${r.id}/void`, { version: 1, reason: '录错' }));
    expect(await state(o)).toMatchObject({ received: '50', refunded: '0', refunds: [{ status: 'VOID' }] });
    const period = ok(await app.boss.get('/finance/period'));
    const locked = ok(await app.boss.patch('/finance/period', { version: period.version, lockedThrough: '2020-01-31', reason: '' }));
    expect(fieldCode(await pay(o, '1', { date: '2020-01-31' }), 'date')).toBe('periodLocked');
    ok(await app.boss.patch('/finance/period', { version: locked.version, lockedThrough: null, reason: '测试完' }));
  });

  it('应收款列表按范围和状态筛选;已收的钱不再占用信用额度', async () => {
    const c = await app.boss.make('customers', customer(sales.userId, { currencyCode: 'USD', creditLimit: '1000' }));
    const at = (amount: string, extra: Json = {}) => ({ customerId: c.id, lines: [line('1', amount)], ...extra });
    const first = await effective('orders', at('900', { deliveryDate: '2099-01-01' }));
    const list = async (status: string, client: Client = sales) => ok(await client.get(`/sales-receipts?status=${status}&customerId=${c.id}`));
    expect(await list('DEPOSIT')).toMatchObject({ total: 1, items: [{ id: first.id, deposit: '270', received: '0', outstanding: '900' }] });
    ok(await pay(first, '400'));
    expect((await list('DEPOSIT')).total).toBe(0);
    // 900 − 400 + 450 = 950,没超过 1000
    const second = await effective('orders', at('450', { deliveryDate: '2099-01-02' }));
    expect(await list('OPEN')).toMatchObject({ total: 2, items: [{ id: first.id, outstanding: '500', lastDate: today }, { id: second.id }], totals: [{ currencyCode: 'USD', outstanding: '950' }] });
    const balance = (who: Client) => who.get(`/sales-receipts/balance/${c.id}`);
    expect(ok(await balance(sales))).toEqual({
      totals: [{ currencyCode: 'USD', outstanding: '950', overdue: '0' }],
      credit: { limit: '1000', currencyCode: 'USD', used: '950', over: false },
      habit: { times: 0, late: 0, average: null, longest: null },
      hold: '',
    });
    expect([(await balance(other)).status, (await balance(await app.as('WAREHOUSE'))).status]).toEqual([404, 403]);
    // 再来 60 就超过了
    expect(ok(await act('orders', await create('orders', at('60')), 'SUBMIT')).status).toBe('PENDING');
    ok(await pay(first, '500'));
    expect((await list('PAID')).items).toMatchObject([{ id: first.id, outstanding: '0' }]);
    expect((await list('ALL', other)).total).toBe(0);
    expect(ok(await sales.get(`/sales-receipts?status=ALL&q=${first.code}`)).total).toBe(1);
    expect(ok(await sales.get('/sales-receipts?q=%25')).total).toBe(0);
  });
});

describe('估算装箱', () => {
  it('每一行不满一箱算一箱;没填装箱资料的行不算,并说明有几行', async () => {
    const p = await app.boss.make('products', product({ qtyPerCarton: '24', cartonVolume: '0.045', cartonGrossWeight: '9.5', cartonNetWeight: '8' }));
    const q = await create('quotations', { lines: [line('100', '1', { productId: p.id }), line('24', '1', { productId: p.id }), line()] });
    expect(ok(await sales.get(`/sales/quotations/${q.id}`)).packing).toEqual({ missing: 1, cartons: '6', volume: '0.27', grossWeight: '57', netWeight: '48' });
  });
});

describe('销售汇总', () => {
  it('只算生效和完成的订单,换成本位币;折扣分摊到产品;利润只有能看成本的人拿得到', async () => {
    const seller = await app.as('SALES');
    const c = await app.boss.make('customers', customer(seller.userId, { country: 'FR' }));
    const [a, b] = await Promise.all([app.boss.make('products', product()), app.boss.make('products', product())]);
    await setCost(a, '5');
    const at = (extra: Json) => ({ customerId: c.id, ...extra });
    const l = (p: Json, quantity: string, unitPrice: string) => line(quantity, unitPrice, { productId: p.id });
    // 1000 − 100 + 50 = 950 USD × 7.1234
    const q = await effective('quotations', at({ date: '2026-01-01', lines: [l(a, '100', '1')] }), seller);
    await effective('orders', at({
      date: '2026-01-03', lines: [l(a, '600', '1'), l(b, '400', '1')], discount: '100', charges: [{ id: randomUUID(), name: '模具费', amount: '50' }],
    }), seller);
    const second = await effective('orders', at({ date: '2026-03-31', currencyCode: 'CNY', lines: [l(a, '100', '10')] }), seller);
    ok(await act('orders', second, 'COMPLETE', finance));
    await create('orders', at({ date: '2026-03-01' }), seller);
    await effective('orders', at({ date: '2026-04-01' }), seller);
    const stats = async (who: Client, more = '') => ok(await who.get(`/sales-stats?from=2026-01-01&to=2026-03-31&customerId=${c.id}${more}`));
    const s = await stats(seller);
    expect(s).toMatchObject({
      baseCurrencyCode: 'CNY', count: 2, amount: '7767', open: 1, customerCount: 1,
      months: [{ month: '2026-01', count: 1, amount: '6767' }, { month: '2026-03', count: 1, amount: '1000' }],
      customers: [{ id: c.id, count: 2, amount: '7767' }], countries: [{ id: 'FR' }],
      products: [{ id: a.id, count: 2, amount: '4847' }, { id: b.id, count: 1, amount: '2564' }], // 540 × 7.1234 + 1000;360 × 7.1234
      quotations: { count: 1, ordered: 0 },
    });
    expect(s.sources).toMatchObject([{ id: '', amount: '7767' }]);
    expect(s.previous).toEqual({ from: '2025-01-01', to: '2025-03-31', count: 0, amount: '0' });
    const later = ok(await seller.get(`/sales-stats?from=2027-01-01&to=2027-01-31&customerId=${c.id}`));
    expect(later).toMatchObject({ amount: '0', previous: { count: 1, amount: '6767' } });
    expect((await seller.get(`/sales-stats?customerId=${c.id}`)).body.previous).toBeUndefined();
    const now = ok(await app.boss.get(`/master/customers/${c.id}`)).version;
    expect(fieldCode(await app.boss.patch(`/master/customers/${c.id}`, { version: now, source: 'x' }), 'source')).toBe('invalid');
    ok(await app.boss.patch(`/master/customers/${c.id}`, { version: now, source: 'FAIR', level: 'A' }));
    expect((await stats(seller)).sources).toMatchObject([{ id: 'FAIR', amount: '7767' }]);
    expect(ok(await seller.get(`/master/customers?source=FAIR&level=A&q=${c.code}`)).total).toBe(1);
    expect(ok(await seller.get(`/master/customers?source=FAIR&level=B&q=${c.code}`)).total).toBe(0);
    expect(s.margin).toBeUndefined();
    // 第一张有产品没有成本,不算;第二张 1000 − 500
    expect((await stats(finance)).margin).toEqual({ profit: '500', percent: '50.0', missing: 1 });
    expect(q.status).toBe('EFFECTIVE');
    expect(await stats(other)).toMatchObject({ count: 0, amount: '0', customers: [] });
    expect((await (await app.as('WAREHOUSE')).get('/sales-stats')).status).toBe(403);
    expect(ok(await seller.get(`/sales/orders?status=CONFIRMED&customerId=${c.id}&from=2026-01-01&to=2026-03-31`)).total).toBe(2);
  });
});

describe('快到期', () => {
  it('报价 7 天内到期且没有订单;订单 7 天内交货或已超期,早的在前', async () => {
    const c = await app.boss.make('customers', customer(sales.userId));
    const on = (day: string, extra: Json = {}) => ({ customerId: c.id, date: '2026-01-01', validUntil: day, deliveryDate: day, ...extra });
    const list = async (kind: string, who = sales) =>
      ok(await who.get(`/sales/${kind}?status=DUE&today=2099-03-10&customerId=${c.id}`)).items.map((d: Json) => d.id);
    const [first, last, , , ordered] = [
      await effective('quotations', on('2099-03-10')),
      await effective('quotations', on('2099-03-17')),
      await effective('quotations', on('2099-03-18')),
      await effective('quotations', on('2099-03-09')),
      await effective('quotations', on('2099-03-12')),
    ];
    await create('quotations', on('2099-03-11'));
    ok(await sales.post(`/sales/quotations/${ordered.id}/order`, { id: randomUUID(), date: today }));
    expect(await list('quotations')).toEqual([first.id, last.id]);
    const soon = await effective('orders', on('2099-03-15'));
    const late = await effective('orders', on('2099-02-01'));
    await effective('orders', on('2099-04-01'));
    expect(await list('orders')).toEqual([late.id, soon.id]);
    expect(await list('orders', other)).toEqual([]);
  });
});

describe('复制和上次的价格', () => {
  it('复制成新草稿:日期、有效期和客户参考号重新填,品名和汇率按现在的,重复点击只建一张', async () => {
    const p = await app.boss.make('products', product({ nameEn: 'Before' }));
    const q = await effective('quotations', {
      date: '2026-01-02', customerRef: 'RFQ-7', lines: [line('5', '2', { productId: p.id })],
      charges: [{ id: randomUUID(), name: '模具费', amount: '30' }],
    });
    await app.boss.patch(`/master/products/${p.id}`, { version: 1, nameEn: 'After' });
    const id = randomUUID();
    const twice = await Promise.all([1, 2].map(() => sales.post(`/sales/quotations/${q.id}/copy`, { id, date: today })));
    const copy = ok(twice[0]!);
    expect(ok(twice[1]!).code).toBe(copy.code);
    expect(copy).toMatchObject({ status: 'DRAFT', revision: 1, date: today, total: '40', validUntil: null, customerRef: '', source: null });
    expect(copy.lines[0]).toMatchObject({ nameEn: 'After', quantity: '5', sourceLineId: null });
    expect(copy.lines[0].id).not.toBe(q.lines[0].id);
    const [log] = ok(await sales.get(`/sales/quotations/${id}/history`)) as unknown as Json[];
    expect(log!.changes.copiedFrom).toEqual([null, q.code]);
    const at = `/sales/quotations/${q.id}/copy`;
    expect((await other.post(at, { id: randomUUID(), date: today })).status).toBe(404);
    expect((await finance.post(at, { id: randomUUID(), date: today })).status).toBe(403);
  });

  it('按产品查单据,带上这个产品的数量和单价', async () => {
    const p = await app.boss.make('products', product());
    const o = await effective('orders', { lines: [line(), line('7', '1.25', { productId: p.id })] });
    await effective('orders');
    const { items, total } = ok(await sales.get(`/sales/orders?productId=${p.id}`));
    expect([total, items[0].id, items[0].lines]).toEqual([1, o.id, [{ quantity: '7', unitPrice: '1.25', unitCode: p.unitCode }]]);
    expect(ok(await other.get(`/sales/orders?productId=${p.id}`)).total).toBe(0);
    expect(ok(await sales.get('/sales/orders?pageSize=1')).items[0].lines).toBeUndefined();
  });

  it('上次的价格:同一客户、同一币种、生效过的最近一张,看不到的客户查不到', async () => {
    const c = await app.boss.make('customers', customer(sales.userId));
    const at = (unitPrice: string) => ({ customerId: c.id, lines: [line('10', unitPrice)] });
    await effective('quotations', { ...at('3'), date: '2026-01-05' });
    const newest = await effective('orders', { ...at('2.8'), date: '2026-01-06' });
    await effective('orders', { ...at('9'), currencyCode: 'CNY' });
    await create('orders', at('1'));
    const ask = async (who: Client, extra: Json = {}) =>
      ok(await who.post('/sales/quotations/options/prices', { customerId: c.id, currencyCode: 'USD', productIds: [cup.id], ...extra }));
    expect((await ask(sales)).last).toEqual([{ productId: cup.id, unitPrice: '2.8', quantity: '10', code: newest.code, date: '2026-01-06' }]);
    expect((await ask(sales, { exceptId: newest.id })).last).toMatchObject([{ unitPrice: '3' }]);
    expect((await ask(other)).last).toEqual([]);
  });
});

describe('标准售价和客户货号', () => {
  it('批量调价:全部一起改,重复提交不会涨两次,变成 0 的不让存', async () => {
    const [a, b] = [await app.boss.make('products', product()), await app.boss.make('products', product())];
    ok(await set(app.boss, a.id, [tier('1', '3.33'), tier('1000', '2.8')], 0, 'EUR'));
    ok(await set(app.boss, b.id, [tier('1', '0.05')], 0, 'EUR'));
    const adjust = (body: Json, who: Client = app.boss) => who.post('/product-prices/adjust', { currencyCode: 'EUR', direction: 'UP', percent: '5', decimals: 2, ...body });
    const both = [{ productId: a.id, version: 1 }, { productId: b.id, version: 1 }];
    const prices = async (id: string) => ok(await app.boss.get(`/product-prices/${id}`))[0].tiers.map((x: Json) => x.unitPrice);
    expect((await adjust({ products: both }, sales)).status).toBe(403);
    expect((await sales.get('/product-prices/adjust?currencyCode=EUR')).status).toBe(403);
    expect(fieldCode(await adjust({ products: both, percent: '0' }), 'percent')).toBe('positive');
    expect(fieldCode(await adjust({ products: both, percent: '101' }), 'percent')).toBe('range');
    expect((await adjust({ products: both, direction: 'DOWN', percent: '95' })).body.code).toBe('priceAdjustZero');
    expect(await prices(a.id)).toEqual(['3.33', '2.8']); // 一个不行就都不改
    const twice = await Promise.all([adjust({ products: both }), adjust({ products: both.toReversed() })]);
    expect(twice.map((r) => r.status).sort()).toEqual([200, 409]);
    expect(await prices(a.id)).toEqual(['3.5', '2.94']);
    expect(await prices(b.id)).toEqual(['0.05']); // 0.0525 保留两位还是 0.05
    const list = ok(await app.boss.get('/product-prices/adjust?currencyCode=EUR')).items;
    expect(list.find((x: Json) => x.product.id === a.id)).toMatchObject({ version: 2, product: { code: a.code } });
    expect(ok(await app.boss.get('/audit?entity=product-prices')).items[0]).toMatchObject({ entityId: a.id, changes: { prices: [['≥ 1: 3.33 EUR', '≥ 1000: 2.8 EUR'], ['≥ 1: 3.5 EUR', '≥ 1000: 2.94 EUR']] } });
  });

  const set = (who: Client, id: string, tiers: Json[], version = 0, currencyCode = 'USD') =>
    who.patch(`/product-prices/${id}`, { currencyCode, version, tiers });
  const tier = (minQuantity: string, unitPrice: string) => ({ minQuantity, unitPrice });

  it('按数量分档,只有老板能设;同时修改只有一个成功;有操作记录', async () => {
    const p = await app.boss.make('products', product());
    expect((await set(sales, p.id, [tier('1', '3')])).status).toBe(403);
    expect((await set(finance, p.id, [tier('1', '3')])).status).toBe(403);
    expect(fieldCode(await set(app.boss, p.id, [tier('10', '3'), tier('10.0', '2')]), 'tiers')).toBe('duplicate');
    expect(fieldCode(await set(app.boss, p.id, [tier('0', '3')]), 'tiers.0.minQuantity')).toBe('positive');
    const twice = await Promise.all([set(app.boss, p.id, [tier('1000', '2.8'), tier('100', '3.1')]), set(app.boss, p.id, [tier('1', '9')])]);
    expect(twice.map((r) => r.status).sort()).toEqual([200, 409]);
    // 哪一个先存都可能;内容没变时版本不增加
    const { version } = ok(await set(app.boss, p.id, [tier('1000', '2.8'), tier('100', '3.1')], 1));
    expect(ok(await sales.get(`/product-prices/${p.id}`))).toMatchObject([{ currencyCode: 'USD', tiers: [tier('100', '3.1'), tier('1000', '2.8')] }]);
    expect((await shipping.get(`/product-prices/${p.id}`)).status).toBe(403);
    expect(ok(await app.boss.get('/audit?entity=product-prices')).items[0].changes.prices[1]).toEqual(['≥ 100: 3.1 USD', '≥ 1000: 2.8 USD']);
    expect((await set(app.boss, randomUUID(), [])).status).toBe(404);
    ok(await set(app.boss, p.id, [], version));

    // 利润率:成本 14 元,汇率 7。30% → 14 ÷ 0.7 ÷ 7 = 2.857142…,向上取整
    expect(priceForMargin({ cost: '14', rate: '7', marginPercent: '30' })).toBe('2.8572');
    expect(priceForMargin({ cost: '14', rate: '7', marginPercent: '0' })).toBe('2');
    // 成本有 6 位小数,不能截掉
    expect(priceForMargin({ cost: '0.000099', rate: '0.01', marginPercent: '1' })).toBe('0.01');
    expect(marginPercentOf({ cost: '0.00005', rate: '1', unitPrice: '0.0001' })).toBe('50');
    expect([marginPercentOf({ cost: '14', rate: '7', unitPrice: '2.8572' }), marginPercentOf({ cost: '14', rate: '7', unitPrice: '1.6' })]).toEqual(['30', '-25']);
    await setCost(p, '14');
    expect(ok(await finance.get(`/product-prices/${p.id}/cost`))).toMatchObject({ baseCurrencyCode: 'CNY', cost: '14', rates: { CNY: '1', USD: expect.any(String) } });
    expect((await sales.get(`/product-prices/${p.id}/cost`)).status).toBe(403);

    const catalog = ok(await sales.get(`/product-prices/catalog?currencyCode=USD&q=${p.code}`));
    expect(catalog.items).toMatchObject([{ code: p.code, tiers: [] }]);
    expect(JSON.stringify(catalog)).not.toMatch(/cost/i);
    expect((await shipping.get('/product-prices/catalog')).status).toBe(403);

    expect(standardPrice([tier('100', '3.1'), tier('1000', '2.8')], '99.5')).toBeNull();
    expect(standardPrice([tier('100', '3.1'), tier('1000', '2.8')], '999')).toBe('3.1');
    expect(standardPrice([tier('100', '3.1'), tier('1000', '2.8')], '1000.0')).toBe('2.8');
  });

  it('客户货号跟着单据走,下次同一个客户买同一个产品时提示', async () => {
    const [c, p] = [await app.boss.make('customers', customer(sales.userId)), await app.boss.make('products', product())];
    ok(await set(app.boss, p.id, [tier('1', '3')]));
    const q = await effective('quotations', { customerId: c.id, lines: [line('10', '3', { productId: p.id, customerItemNo: 'NW-77' })] });
    const { id } = ok(await sales.post(`/sales/quotations/${q.id}/order`, { id: randomUUID(), date: today }));
    expect(ok(await sales.get(`/sales/orders/${id}`)).lines[0].customerItemNo).toBe('NW-77');
    const hints = async (who: Client, customerId = c.id) =>
      ok(await who.post('/sales/orders/options/prices', { customerId, currencyCode: 'USD', productIds: [p.id] }));
    expect(await hints(sales)).toMatchObject({ itemNos: [{ customerItemNo: 'NW-77' }], standard: [{ tiers: [tier('1', '3')] }] });
    expect(await hints(other)).toMatchObject({ itemNos: [], last: [] });
    expect((await hints(shipping)).standard).toEqual([]);
  });
});

describe('样品单', () => {
  const sample = async (extra: Json = {}) => ({
    id: randomUUID(), date: today, customerId: (await app.boss.make('customers', customer(sales.userId))).id, samplePayer: 'SELLER', freightPayer: 'BUYER',
    items: [{ id: randomUUID(), productId: null, name: '新款杯盖', quantity: '2', unitCode: 'PCS' }], ...extra,
  });

  it('准备 → 寄出 → 反馈 → 再寄一次;寄出后内容不能改', async () => {
    const p = await app.boss.make('products', product());
    const input = await sample();
    input.items.push({ id: randomUUID(), productId: p.id, quantity: '1', unitCode: 'KG' } as Json as never);
    const twice = await Promise.all([sales.post('/samples', input), sales.post('/samples', input)]);
    expect(twice.map((r) => r.status)).toEqual([201, 201]);
    expect(twice[0]!.body).toMatchObject({ id: input.id, status: 'PREPARING', items: [{ name: '新款杯盖' }, { productCode: p.code, name: p.nameZh, unitCode: p.unitCode }] });
    expect(ok(await sales.get(`/samples?productId=${p.id}`)).items.map((s: Json) => s.id)).toEqual([input.id]);
    // 按样品名称和产品编号也找得到,别的业务员看不到
    const found = async (q: string, who: Client = sales) => ok(await who.get(`/samples?q=${encodeURIComponent(q)}`)).items.map((s: Json) => s.id);
    expect(await found('款杯')).toContain(input.id);
    expect(await found(p.code)).toEqual([input.id]);
    expect(await found(p.code, other)).toEqual([]);

    const step = (name: string, version: number, body: Json, who: Client = sales) => who.post(`/samples/${input.id}/${name}`, { version, ...body });
    expect((await step('feedback', 1, { feedbackDate: today, result: 'APPROVED' })).body.code).toBe('salesStatus');
    expect(fieldCode(await step('send', 1, { sentDate: '2099-01-01', courier: 'DHL' }), 'sentDate')).toBe('futureDate');
    const sent = await Promise.all([step('send', 1, { sentDate: '2026-01-10', courier: 'DHL', trackingNo: '1' }, shipping), step('send', 1, { sentDate: '2026-01-10', courier: 'UPS' })]);
    expect(sent.map((r) => r.status).sort()).toEqual([200, 409]);
    expect((await sales.patch(`/samples/${input.id}`, { ...input, version: 2 })).body.code).toBe('salesStatus');
    await expect(app.db.sample.update({ where: { id: input.id }, data: { items: [] } })).rejects.toThrow(/locked/);

    const waiting = async (day: string) => ok(await sales.get(`/samples?status=WAITING&today=${day}&customerId=${input.customerId}`)).total;
    expect([await waiting('2026-01-23'), await waiting('2026-01-24')]).toEqual([0, 1]);
    expect(fieldCode(await step('feedback', 2, { feedbackDate: '2026-01-09', result: 'CHANGE' }), 'feedbackDate')).toBe('beforeDate');
    expect(ok(await step('feedback', 2, { feedbackDate: '2026-01-20', result: 'CHANGE', feedback: '太松' }))).toMatchObject({ status: 'CLOSED', result: 'CHANGE' });
    expect(await waiting('2026-01-24')).toBe(0);

    const again = await sample({ customerId: input.customerId, previousId: input.id });
    ok(await sales.post('/samples', again));
    expect(ok(await sales.get(`/samples/${input.id}`)).next).toMatchObject([{ id: again.id }]);
    expect(fieldCode(await sales.post('/samples', await sample({ previousId: input.id })), 'customerId')).toBe('reference');
    expect(ok(await sales.get(`/samples/${input.id}/history`)).map((h: Json) => h.action)).toEqual(['SAMPLE_FEEDBACK', 'SAMPLE_SENT', 'CREATE']);

    ok(await step('void', 3, { reason: '登记错了' }));
    expect((await step('void', 4, { reason: 'x' })).body.code).toBe('salesStatus');
    await expect(app.db.sample.delete({ where: { id: input.id } })).rejects.toThrow(/locked/);
  });

  it('只看得到自己客户的;内容要填对', async () => {
    const input = await sample();
    ok(await sales.post('/samples', input));
    expect([(await other.get(`/samples/${input.id}`)).status, (await other.post(`/samples/${input.id}/void`, { version: 1, reason: 'x' })).status]).toEqual([404, 404]);
    expect((await finance.get('/samples')).status).toBe(403);
    expect(fieldCode(await other.post('/samples', { ...input, id: randomUUID() }), 'customerId')).toBe('reference');
    expect((await other.post('/samples', input)).status).toBe(409);
    const item = (x: Json) => sample({ items: [{ id: randomUUID(), productId: null, name: 'x', quantity: '1', unitCode: 'PCS', ...x }] });
    expect(fieldCode(await sales.post('/samples', await item({ name: '' })), 'items.0.name')).toBe('required');
    expect(fieldCode(await sales.post('/samples', await item({ quantity: '1.5' })), 'items.0.quantity')).toBe('scale');
    expect(fieldCode(await sales.post('/samples', await item({ unitCode: 'NOPE' })), 'items.0.unitCode')).toBe('reference');
    expect(fieldCode(await sales.post('/samples', await sample({ items: [] })), 'items')).toBe('required');
  });
});

describe('附件', () => {
  it('按内容判断格式;能看单据就能看,能改才能加;移除后看不到,内容不能删', async () => {
    const doc = await effective('orders');
    const pdf = Buffer.from('%PDF-1.4 test');
    const send = (who: Client, name: string, content: Buffer, id = randomUUID(), kind = 'orders') =>
      who.raw(`/sales-files/${kind}/${doc.id}?${new URLSearchParams({ id, name })}`, content);
    const id = randomUUID();
    expect((await Promise.all([send(sales, '客户订单.pdf', pdf, id), send(sales, '客户订单.pdf', pdf, id)])).map((r) => r.status)).toEqual([201, 201]);
    const office = (inside: string) => Buffer.from(`PK\x03\x04 [Content_Types].xml ${inside}`, 'latin1');
    ok(await send(sales, '唛头.xlsx', office('xl/workbook.xml')));
    for (const bad of [Buffer.from('<html>'), office('xl/workbook.xml vbaProject.bin'), office('a.txt')]) {
      expect((await send(sales, 'x.pdf', bad)).body.code).toBe('salesFileType');
    }
    const list = ok(await finance.get(`/sales-files/orders/${doc.id}`));
    expect(list.map((f: Json) => f.name)).toEqual(['客户订单.pdf', '唛头.xlsx']);
    expect(JSON.stringify(list)).not.toContain('content');
    expect((await send(finance, 'a.pdf', pdf)).status).toBe(403);
    expect([(await other.get(`/sales-files/orders/${doc.id}`)).status, (await other.get(`/sales-files/orders/${doc.id}/${id}`)).status, (await send(other, 'a.pdf', pdf)).status]).toEqual([404, 404, 404]);
    expect([(await sales.get(`/sales-files/quotations/${doc.id}`)).status, (await sales.get(`/sales-files/x/${doc.id}`)).status]).toEqual([404, 404]);
    expect((await sales.get(`/sales-files/orders/${doc.id}/${id}`)).status).toBe(200);

    ok(await sales.post(`/sales-files/orders/${doc.id}/${id}/remove`, {}));
    expect((await sales.get(`/sales-files/orders/${doc.id}/${id}`)).status).toBe(404);
    expect((await sales.post(`/sales-files/orders/${doc.id}/${id}/remove`, {})).status).toBe(404);
    await expect(app.db.salesFile.delete({ where: { id } })).rejects.toThrow(/locked/);
    expect(ok(await sales.get(`/sales/orders/${doc.id}/history`)).slice(0, 3).map((h: Json) => h.action)).toEqual(['FILE_REMOVE', 'FILE_ADD', 'FILE_ADD']);
    ok(await act('orders', doc, 'VOID', sales, '取消'));
    expect((await send(sales, 'a.pdf', pdf)).body.code).toBe('salesStatus');
  });
});

describe('询盘', () => {
  const inquiry = (extra: Json = {}) => ({ id: randomUUID(), date: '2026-01-05', replyBy: '2026-01-06', companyName: `Neu ${randomUUID().slice(0, 6)}`, contact: 'a@b.example', need: '保温杯 5000 个', ...extra });

  it('询盘和样品单也能放附件,只有看得到的人能打开,作废后不能再加', async () => {
    const input = inquiry();
    ok(await sales.post('/inquiries', input));
    const base = `/sales-files/inquiries/${input.id}`;
    const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64');
    const id = randomUUID();
    const send = (who: Client, at = base, fileId = id) => who.raw(`${at}?${new URLSearchParams({ id: fileId, name: '名片.png' })}`, png);
    expect((await Promise.all([send(sales), send(sales)])).map((r) => r.status)).toEqual([201, 201]);
    expect(ok(await sales.get(base))).toMatchObject([{ id, name: '名片.png', mime: 'image/png' }]);
    expect([(await sales.get(`${base}/${id}`)).status, (await other.get(`${base}/${id}`)).status, (await finance.get(base)).status]).toEqual([200, 404, 403]);
    // 换一种单据的网址也拿不到
    expect([(await sales.get(`/sales-files/samples/${input.id}/${id}`)).status, (await send(sales, `/sales-files/samples/${input.id}`, randomUUID())).status]).toEqual([404, 404]);
    expect(ok(await sales.get(`/inquiries/${input.id}/history`))[0]).toMatchObject({ action: 'FILE_ADD', changes: { file: [null, '名片.png'] } });
    await expect(app.db.recordFile.delete({ where: { id } })).rejects.toThrow(/locked/);
    ok(await sales.post(`${base}/${id}/remove`, {}));
    expect(ok(await sales.get(base))).toEqual([]);
    ok(await sales.post(`/inquiries/${input.id}/void`, { version: 1, reason: 'x' }));
    expect((await send(sales, base, randomUUID())).body.code).toBe('salesStatus');
  });

  it('还没有客户时先登记,选好客户才能做报价单;重复点击只做一张', async () => {
    const input = inquiry({ reference: 'RFQ-9' });
    const twice = await Promise.all([sales.post('/inquiries', input), sales.post('/inquiries', input)]);
    expect(twice.map((r) => r.status)).toEqual([201, 201]);
    expect(ok(twice[0]!)).toMatchObject({ status: 'OPEN', ownerId: sales.userId, customerId: null });
    const quote = (version: number, quotationId = randomUUID()) => sales.post(`/inquiries/${input.id}/quote`, { version, quotationId, date: today });
    expect((await quote(1)).body.code).toBe('inquiryNoCustomer');

    const c = await app.boss.make('customers', customer(sales.userId, { contacts: [], addresses: [] }));
    const saved = ok(await sales.patch(`/inquiries/${input.id}`, { ...input, customerId: c.id, version: 1 }));
    expect(saved).toMatchObject({ companyName: c.name, customerCode: c.code });
    const id = randomUUID();
    const results = await Promise.all([quote(2, id), quote(2, id), quote(2)]);
    const made = await app.db.inquiry.findUniqueOrThrow({ where: { id: input.id } });
    // 哪一个先到都可能:先到的那个 id 重复提交也算成功,另一个 id 得到 conflict
    expect(results.map((r) => r.status)).toEqual(made.quotationId === id ? [200, 200, 409] : [409, 409, 200]);
    expect(await app.db.salesDocument.count({ where: { customerId: c.id } })).toBe(1);
    expect(made).toMatchObject({ status: 'QUOTED', version: 3 });
    const doc = ok(await sales.get(`/sales/quotations/${made.quotationId}`));
    expect(doc).toMatchObject({ status: 'DRAFT', customerId: c.id, currencyCode: c.currencyCode, customerRef: 'RFQ-9' });
    expect(doc.internalNote).toContain('保温杯 5000 个');

    expect(ok(await sales.get(`/sales-stats?customerId=${c.id}`)).inquiries).toEqual([{ source: '', count: 1, quoted: 1, ordered: 0, days: expect.any(String) }]);
    expect(ok(await finance.get(`/sales-stats?customerId=${c.id}`)).inquiries).toBeUndefined();

    // 报价单作废后可以再做一张
    expect((await quote(3)).body.code).toBe('salesStatus');
    ok(await act('quotations', doc, 'VOID'));
    ok(await quote(3));
    expect(await app.db.salesDocument.count({ where: { customerId: c.id } })).toBe(2);
    expect(ok(await sales.get(`/inquiries/${input.id}/history`)).map((h: Json) => h.action)).toEqual(['INQUIRY_QUOTE', 'INQUIRY_QUOTE', 'UPDATE', 'CREATE']);
    await expect(app.db.inquiry.delete({ where: { id: input.id } })).rejects.toThrow(/locked/);
  });

  it('不报价要写原因,可以重新处理;过了回复日期单独列出', async () => {
    const input = inquiry();
    ok(await sales.post('/inquiries', input));
    const late = async (day: string) => ok(await sales.get(`/inquiries?status=LATE&today=${day}&q=${encodeURIComponent(input.companyName)}`)).total;
    expect([await late('2026-01-06'), await late('2026-01-07')]).toEqual([0, 1]);
    const step = (name: string, version: number, body: Json = {}) => sales.post(`/inquiries/${input.id}/${name}`, { version, ...body });
    expect(fieldCode(await step('close', 1, { closeReason: 'OTHER' }), 'note')).toBe('required');
    ok(await step('close', 1, { closeReason: 'TOO_SMALL' }));
    expect(await late('2026-01-07')).toBe(0);
    expect((await sales.patch(`/inquiries/${input.id}`, { ...input, version: 2 })).body.code).toBe('salesStatus');
    expect(ok(await step('reopen', 2))).toMatchObject({ status: 'OPEN', closeReason: null });
    ok(await step('void', 3, { reason: '重复了' }));
    expect((await step('reopen', 4)).body.code).toBe('salesStatus');
  });

  it('只看得到自己的;客户换了负责人就跟着换', async () => {
    const input = inquiry();
    ok(await sales.post('/inquiries', input));
    expect((await other.get(`/inquiries/${input.id}`)).status).toBe(404);
    expect((await other.post(`/inquiries/${input.id}/void`, { version: 1, reason: 'x' })).status).toBe(404);
    expect((await finance.get('/inquiries')).status).toBe(403);
    expect(fieldCode(await sales.post('/inquiries', inquiry({ ownerId: other.userId })), 'ownerId')).toBe('ownCustomersOnly');
    expect(fieldCode(await app.boss.post('/inquiries', inquiry({ ownerId: finance.userId })), 'ownerId')).toBe('ownerNoAccess');
    expect(fieldCode(await sales.post('/inquiries', inquiry({ companyName: '' })), 'companyName')).toBe('required');
    expect(fieldCode(await sales.post('/inquiries', inquiry({ replyBy: '2026-01-04' })), 'replyBy')).toBe('beforeDate');

    // 老板分给另一个业务员
    const given = inquiry({ ownerId: other.userId });
    ok(await app.boss.post('/inquiries', given));
    expect([(await other.get(`/inquiries/${given.id}`)).status, (await sales.get(`/inquiries/${given.id}`)).status]).toEqual([200, 404]);

    const c = await app.boss.make('customers', customer(sales.userId));
    expect(fieldCode(await other.post('/inquiries', inquiry({ customerId: c.id })), 'customerId')).toBe('reference');
    const own = inquiry({ customerId: c.id });
    ok(await sales.post('/inquiries', own));
    ok(await app.boss.patch(`/master/customers/${c.id}`, { ...c, ownerId: other.userId }));
    expect([(await other.get(`/inquiries/${own.id}`)).status, (await sales.get(`/inquiries/${own.id}`)).status]).toEqual([200, 404]);
  });
});

describe('客户订单号', () => {
  it('同一个客户的订单号重复时列出另一张,作废的和别的客户不算', async () => {
    const c = await app.boss.make('customers', customer(sales.userId));
    const first = await create('orders', { customerId: c.id, customerRef: 'PO-9' });
    await create('orders', { customerRef: 'PO-9' });
    const second = await create('orders', { customerId: c.id, customerRef: 'po-9 ' });
    const same = async () => ok(await sales.get(`/sales/orders/${second.id}`)).sameRef;
    expect(await same()).toEqual([{ id: first.id, code: first.code }]);
    ok(await act('orders', first, 'VOID'));
    expect(await same()).toEqual([]);
  });
});

describe('转订单', () => {
  it('带出内容,可以转几张,重复点击只建一张', async () => {
    const q = await effective('quotations', { customerRef: 'RFQ-1', remark: '含彩盒', discount: '5' });
    const id = randomUUID();
    const twice = await Promise.all([1, 2].map(() => sales.post(`/sales/quotations/${q.id}/order`, { id, date: today })));
    const o = ok(twice[0]!);
    expect(twice.map((r) => r.status)).toEqual([201, 201]);
    expect(o).toMatchObject({ status: 'DRAFT', total: '245', remark: '含彩盒', customerRef: '', source: { code: q.code } });
    expect(o.lines[0].sourceLineId).toBe(q.lines[0].id);
    const edited = ok(await sales.patch(`/sales/orders/${id}`, { version: 1, lines: [{ ...o.lines[0], quantity: '40' }] }));
    expect(edited.total).toBe('95');
    expect(edited.lines[0].sourceLineId).toBe(q.lines[0].id);
    ok(await sales.post(`/sales/quotations/${q.id}/order`, { id: randomUUID(), date: today }));
    expect(ok(await sales.get(`/sales/quotations/${q.id}`)).orders).toHaveLength(2);
  });

  it('第二次只带出还没下单的数量,费用和折扣不重复;作废的订单不算;也可以照全部再来一份', async () => {
    const mould = { id: randomUUID(), name: '模具费', amount: '300' };
    const freight = { id: randomUUID(), name: '运费', amount: '50' };
    const q = await effective('quotations', { lines: [line('100', '2'), line('10', '5')], charges: [mould, freight], discount: '20' });
    const [a, b] = q.lines;
    const convert = async (extra: Json = {}) => sales.post(`/sales/quotations/${q.id}/order`, { id: randomUUID(), date: today, ...extra });
    const first = ok(await convert());
    expect(first).toMatchObject({ total: '580', charges: [mould, freight], discount: '20' });
    // 全部下单以后没有剩的
    expect((await convert()).body.code).toBe('quotationAllOrdered');
    // 第一张改成只订一部分,运费下次收,折扣用了 15
    ok(await sales.patch(`/sales/orders/${first.id}`, { version: 1, lines: [{ ...first.lines[0], quantity: '40' }], charges: [mould], discount: '15' }));
    expect(ok(await sales.get(`/sales/quotations/${q.id}`)).ordered).toEqual({ [a.id]: '40' });
    const second = ok(await convert());
    expect(second).toMatchObject({ charges: [freight], discount: '5', total: '215' });
    expect(second.lines.map((l: Json) => [l.sourceLineId, l.quantity])).toEqual([[a.id, '60'], [b.id, '10']]);
    ok(await act('orders', second, 'VOID'));
    // 同时转两张,只有一张拿到剩下的
    const both = await Promise.all([convert(), convert()]);
    expect(both.map((r) => r.status).sort()).toEqual([201, 422]);
    expect(ok(await convert({ mode: 'all' }))).toMatchObject({ total: '580', discount: '20' });
  });

  it('剩下的折扣比剩下的货款多时不带出折扣', async () => {
    const q = await effective('quotations', { lines: [line('100', '1')], discount: '50' });
    const convert = () => sales.post(`/sales/quotations/${q.id}/order`, { id: randomUUID(), date: today });
    const first = ok(await convert());
    ok(await sales.patch(`/sales/orders/${first.id}`, { version: 1, lines: [{ ...first.lines[0], quantity: '90' }], discount: '0' }));
    expect(ok(await convert())).toMatchObject({ discount: '0', total: '10' });
  });

  it('草稿和过期的不能转', async () => {
    const draft = await create('quotations');
    const convert = (q: Json) => sales.post(`/sales/quotations/${q.id}/order`, { id: randomUUID(), date: today });
    expect((await convert(draft)).body.code).toBe('salesStatus');
    const old = await effective('quotations', { date: '2026-01-02', validUntil: '2026-01-31' });
    expect((await convert(old)).body.code).toBe('quotationExpired');
  });
});

describe('产品图片', () => {
  const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64');
  const upload = async (client: Client, productId: string, version: number, content = PNG, id = randomUUID()) => {
    const params = new URLSearchParams({ id, productId, version: String(version), name: 'cup.png' });
    const res = await fetch(`${(client as any).base}/api/product-images?${params}`, {
      method: 'POST',
      headers: { 'content-type': 'image/png', cookie: client.cookie },
      body: new Uint8Array(content),
    });
    return { status: res.status, body: (await res.json()) as Json };
  };

  it('单据记住选产品当时的图片,换图以后旧单据、变更、复制各用各的', async () => {
    const p = await app.boss.make('products', product());
    const first = randomUUID();
    const twice = await Promise.all([upload(app.boss, p.id, 1, PNG, first), upload(app.boss, p.id, 1, PNG, first)]);
    expect(twice.map((r) => [r.status, r.body.version])).toEqual([[201, 2], [201, 2]]);
    const lines = () => [line('10', '2', { productId: p.id })];
    const q = await effective('quotations', { lines: lines() });
    expect(q.lines[0].imageId).toBe(first);

    const second = ok(await upload(app.boss, p.id, 2)).imageId;
    expect((await upload(app.boss, p.id, 2)).status).toBe(409);
    expect(ok(await sales.get(`/sales/quotations/${q.id}`)).lines[0].imageId).toBe(first);
    const changed = ok(await change('quotations', q, { lines: q.lines.map((l: Json) => ({ ...l, remark: 'x' })) }));
    expect(changed.lines[0].imageId).toBe(first);
    expect((await create('quotations', { lines: lines() })).lines[0].imageId).toBe(second);

    expect(ok(await app.boss.post('/product-images/remove', { productId: p.id, version: 3 })).imageId).toBeNull();
    expect((await create('quotations', { lines: lines() })).lines[0].imageId).toBeNull();
    const history = ok(await app.boss.get(`/master/products/${p.id}/history`));
    expect(history.slice(0, 3).map((h: Json) => h.changes.image)).toEqual([['cup.png', null], ['cup.png', 'cup.png'], [null, 'cup.png']]);
    await expect(app.db.productImage.delete({ where: { id: first } })).rejects.toThrow(/locked/);
  });

  it('只有能改产品的人能换图;不是图片的不收', async () => {
    const p = await app.boss.make('products', product());
    expect((await upload(sales, p.id, 1)).status).toBe(403);
    expect((await upload(app.boss, p.id, 1, Buffer.from('%PDF-1.7'))).body.code).toBe('fileType');
    expect((await upload(app.boss, p.id, 1, Buffer.from('<svg onload=alert(1)>'))).body.code).toBe('fileType');
    expect((await upload(app.boss, p.id, 1, Buffer.concat([PNG, Buffer.alloc(2 * 1024 * 1024)]))).body.code).toBe('tooLarge');
    expect((await upload(app.boss, randomUUID(), 1)).status).toBe(404);
    const { imageId } = ok(await upload(app.boss, p.id, 1));
    expect((await fetch(`${(app.boss as any).base}/api/product-images/${imageId}`)).status).toBe(401);
  });

  it('公司标志和印章:单据记住当时的,换了不影响旧单据;备注自动带到订单', async () => {
    const send = async (client: Client, kind: string, version: number, id = randomUUID(), content = PNG) => {
      const params = new URLSearchParams({ id, kind, version: String(version), name: 'a.png' });
      const res = await fetch(`${(client as any).base}/api/company-images?${params}`, {
        method: 'POST',
        headers: { 'content-type': 'image/png', cookie: client.cookie },
        body: new Uint8Array(content),
      });
      return { status: res.status, body: (await res.json()) as Json };
    };
    const version = async () => ok(await app.boss.get('/company')).version as number;
    const [logo, seal] = [randomUUID(), randomUUID()];
    expect((await send(sales, 'LOGO', await version())).status).toBe(403);
    expect((await send(app.boss, 'LOGO', await version(), randomUUID(), Buffer.from('<svg/>'))).body.code).toBe('fileType');
    const v = await version();
    expect((await Promise.all([send(app.boss, 'LOGO', v, logo), send(app.boss, 'LOGO', v, logo)])).map((r) => r.status)).toEqual([201, 201]);
    expect((await send(app.boss, 'SEAL', v, seal)).status).toBe(409);
    ok(await send(app.boss, 'SEAL', v + 1, seal));

    const q = await effective('quotations', { remark: 'Quote terms' });
    expect(q.seller).toMatchObject({ logoId: logo, sealId: seal });
    ok(await app.boss.post('/company-images/remove', { kind: 'SEAL', version: await version() }));
    expect(ok(await sales.get(`/sales/quotations/${q.id}`)).seller.sealId).toBe(seal);
    expect((await effective('quotations')).seller.sealId).toBe('');
    await expect(app.db.companyImage.delete({ where: { id: seal } })).rejects.toThrow(/locked/);
    const image = (who: Client) => fetch(`${(who as any).base}/api/company-images/${seal}`, { headers: { cookie: who.cookie } });
    expect([(await image(sales)).status, (await image(await app.as('WAREHOUSE'))).status]).toEqual([200, 403]);

    ok(await app.boss.patch('/company', { version: await version(), quotationRemark: 'Quote terms', orderRemark: 'Order terms' }));
    const convert = async (from: Json) => ok(await sales.post(`/sales/quotations/${from.id}/order`, { id: randomUUID(), date: today })).id as string;
    expect(ok(await sales.get(`/sales/orders/${await convert(q)}`)).remark).toBe('Order terms');
    const own = await effective('quotations', { remark: 'Special' });
    expect(ok(await sales.get(`/sales/orders/${await convert(own)}`)).remark).toBe('Special');
    ok(await app.boss.patch('/company', { version: await version(), quotationRemark: '', orderRemark: '' }));
  });
});

describe('权限', () => {
  it('业务员只看到自己客户的单据,换负责人后跟着换', async () => {
    const c = await app.boss.make('customers', customer(sales.userId));
    const o = await effective('orders', { customerId: c.id });
    const see = async (who: Client) => (await who.get(`/sales/orders/${o.id}`)).status;
    expect([await see(sales), await see(other), await see(shipping), await see(finance)]).toEqual([200, 404, 200, 200]);
    expect(ok(await other.get('/sales/orders?status=all')).total).toBe(0);
    expect(await other.get(`/sales/orders/options/customers?id=${c.id}`)).toMatchObject({ body: [] });
    expect((await act('orders', o, 'VOID', other, 'x')).status).toBe(404);
    expect(fieldCode(await other.post('/sales/orders', input({ customerId: c.id })), 'customerId')).toBe('reference');
    ok(await app.boss.patch(`/master/customers/${c.id}`, { version: 1, ownerId: other.userId }));
    expect([await see(sales), await see(other)]).toEqual([404, 200]);
  });

  it('其他角色看不到;成本只有老板和财务能看', async () => {
    const [warehouse, admin] = [await app.as('WAREHOUSE'), await app.as('ADMIN')];
    for (const path of ['/sales/orders', '/sales/quotations', '/sales-costs', '/sales-costs/setting']) {
      expect((await warehouse.get(path)).status, path).toBe(403);
    }
    expect((await shipping.get('/sales/quotations')).status).toBe(403);
    expect((await shipping.post('/sales/orders', input())).status).toBe(403);
    expect((await finance.post('/sales/orders', input())).status).toBe(403);
    expect((await sales.get('/sales-costs')).status).toBe(403);
    expect((await sales.get('/sales/other')).status).toBe(404);
    for (const entity of ['orders', 'quotations', 'product-costs', 'sales-settings']) {
      expect(ok(await admin.get(`/audit?entity=${entity}`)).total, entity).toBe(0);
      expect(ok(await finance.get(`/audit?entity=${entity}`)).total, entity).toBeGreaterThan(0);
    }
  });

  it('参考成本:两个人同时第一次填,只有一个成功', async () => {
    const p = await app.boss.make('products', product());
    const results = await Promise.all(['1', '2'].map((cost) => finance.patch(`/sales-costs/${p.id}`, { version: 0, cost })));
    expect(results.map((r) => r.status).sort()).toEqual([200, 409]);
    expect(ok(await finance.get(`/sales-costs?missing=true&q=${p.code}`)).total).toBe(0);
    await setCost(p, null);
    expect(ok(await finance.get(`/sales-costs?missing=true&q=${p.code}`)).total).toBe(1);
  });
});

describe('很久没下单的老客户', () => {
  it('90 天以上没下单的列出来,约好下次联系的和别人的不列', async () => {
    const mine = await app.as('SALES');
    const c = await app.boss.make('customers', customer(mine.userId));
    const quiet = async (today: string, client: Client = mine) => ok(await client.get(`/sales-stats/quiet?today=${today}`));
    await effective('orders', { customerId: c.id, date: '2026-01-10' }, mine);
    expect(await quiet('2026-04-10')).toEqual({ items: [], total: 0 }); // 正好 90 天
    expect(await quiet('2026-04-11')).toMatchObject({ items: [{ id: c.id, days: 91, count: 1, last: '2026-01-10' }], total: 1 });
    expect((await quiet('2026-04-11', other)).items.map((r: Json) => r.id)).not.toContain(c.id);
    ok(await mine.post('/follow-ups', { id: randomUUID(), customerId: c.id, date: '2026-04-01', kind: 'CALL', content: 'x', nextDate: '2026-04-20' }));
    expect((await quiet('2026-04-11')).total).toBe(0);
    expect((await quiet('2026-04-21')).total).toBe(1);
    // 下过 3 次的按他的习惯:平均 20 天一次,1.5 倍是 30 天;同一天的两张算一次
    const often = await app.boss.make('customers', customer(mine.userId));
    for (const date of ['2026-01-10', '2026-01-30', '2026-02-19', '2026-02-19']) await effective('orders', { customerId: often.id, date }, mine);
    const mineOnly = async (today: string) => (await quiet(today)).items.filter((r: Json) => r.id === often.id);
    expect(await mineOnly('2026-03-21')).toEqual([]);
    expect(await mineOnly('2026-03-22')).toMatchObject([{ days: 31, usual: 20, count: 4 }]);
  });
});

describe('销售目标', () => {
  it('老板设目标,业务员只看到自己的进度;同时第一次设只有一个成功', async () => {
    const mine = await app.as('SALES');
    const user = await app.db.user.update({ where: { id: mine.userId }, data: { name: `目标${mine.userId.slice(0, 8)}` } });
    const c = await app.boss.make('customers', customer(mine.userId));
    const o = await effective('orders', { customerId: c.id, date: '2026-04-02', lines: [line('100', '10')] }, mine);
    await create('orders', { customerId: c.id, date: '2026-04-03' }, mine); // 草稿不算
    const put = (client: Client, amount: string | null, version = 0, month = '2026-04') => client.patch(`/sales-targets/${month}/${mine.userId}`, { amount, version });
    const own = async (client: Client = mine) => ok(await client.get('/sales-targets?month=2026-04')).rows.find((r: Json) => r.id === mine.userId);
    expect((await put(mine, '1')).status).toBe(403);
    expect((await put(finance, '1')).status).toBe(403);
    expect(fieldCode(await put(app.boss, '0'), 'amount')).toBe('positive');
    expect((await put(app.boss, '1', 0, '2026-13')).status).toBe(422);
    const baseTotal = (await app.db.salesDocument.findUniqueOrThrow({ where: { id: o.id } })).baseTotal!;
    const target = baseTotal.times(4).toFixed();
    const both = await Promise.all([put(app.boss, target), put(app.boss, target)]);
    expect(both.map((r) => r.status).sort()).toEqual([200, 409]);
    expect(await own()).toMatchObject({ name: user.name, count: 1, done: baseTotal.toFixed(0), percent: '25', version: 1 });
    expect(ok(await mine.get('/sales-targets?month=2026-04')).rows).toHaveLength(1);
    expect(await own(other)).toBeUndefined();
    expect(await own(finance)).toMatchObject({ percent: '25' });
    ok(await put(app.boss, null, 1));
    expect(await own()).toMatchObject({ target: null, percent: null, version: 2 });
  });
});

describe('报价没成交', () => {
  it('记下原因后不再提醒、不能转订单,取消后恢复;已经转了订单的不能标', async () => {
    const c = await app.boss.make('customers', customer(sales.userId));
    const q = await effective('quotations', { customerId: c.id, validUntil: '2099-01-31' });
    const mark = (doc: Json, extra: Json = {}, client: Client = sales) => client.post(`/quotation-loss/${doc.id}`, { id: randomUUID(), reason: 'PRICE', note: '', ...extra });
    const listed = async (status: string) => ok(await sales.get(`/sales/quotations?customerId=${c.id}&status=${status}&today=2099-01-30`)).items as Json[];
    const convert = () => sales.post(`/sales/quotations/${q.id}/order`, { id: randomUUID(), date: today, mode: 'all' });

    expect((await listed('DUE')).map((d) => d.id)).toEqual([q.id]);
    expect(fieldCode(await mark(q, { reason: 'OTHER' }), 'note')).toBe('required');
    expect((await mark(q, {}, other)).status).toBe(404);
    expect((await mark(q, {}, finance)).status).toBe(403);
    const id = randomUUID();
    const twice = await Promise.all([mark(q, { id }), mark(q, { id })]);
    expect(twice.map((r) => r.status)).toEqual([200, 200]);
    expect((await mark(q)).status).toBe(409);
    expect(await listed('DUE')).toEqual([]);
    expect(await listed('LOST')).toMatchObject([{ id: q.id, lossReason: 'PRICE' }]);
    expect((await convert()).body.code).toBe('quotationLost');
    expect(ok(await sales.get(`/sales-stats?customerId=${c.id}`)).quotations).toEqual({ count: 1, ordered: 0, losses: [{ reason: 'PRICE', count: 1 }] });

    ok(await sales.post(`/quotation-loss/${q.id}/undo`));
    expect((await sales.post(`/quotation-loss/${q.id}/undo`)).status).toBe(409);
    ok(await convert());
    expect((await mark(q)).body.code).toBe('quotationHasOrders');
    expect((await mark(await create('quotations', { customerId: c.id }))).body.code).toBe('salesStatus');
    await expect(app.db.quotationLoss.delete({ where: { id } })).rejects.toThrow(/locked/);
  });
});

describe('对账单', () => {
  it('从之前的余额接着算,作废的不算,每种币种分开;看不到的客户打不开', async () => {
    const mine = await app.as('SALES');
    const c = await app.boss.make('customers', customer(mine.userId));
    const a = await effective('orders', { customerId: c.id, date: '2026-01-05', customerRef: 'PO-9', lines: [line('100', '10')] }, mine);
    const b = await effective('orders', { customerId: c.id, date: '2026-02-10', lines: [line('10', '10.5')] }, mine);
    await create('orders', { customerId: c.id, date: '2026-02-11' }, mine); // 草稿不算
    const pay = async (o: Json, date: string, amount: string) =>
      ok(await finance.post('/sales-receipts', { id: randomUUID(), documentId: o.id, date, amount, reference: 'TT' }));
    await pay(a, '2026-01-20', '300');
    const wrong = await pay(b, '2026-02-15', '5');
    ok(await finance.post(`/sales-receipts/${wrong.id}/void`, { version: 1, reason: 'x' }));
    await pay(a, '2026-02-20', '700');
    const get = (client: Client, from: string, to: string) => client.get(`/sales-receipts/statement/${c.id}?from=${from}&to=${to}`);
    const { accounts } = ok(await get(mine, '2026-02-01', '2026-02-28'));
    expect(accounts).toHaveLength(1);
    expect(accounts[0]).toMatchObject({ currencyCode: 'USD', opening: '700', ordered: '105', received: '700', closing: '105' });
    expect(accounts[0].rows.map((r: Json) => [r.date, r.code, r.debit, r.credit, r.balance])).toEqual([
      ['2026-02-10', b.code, '105', null, '805'],
      ['2026-02-20', a.code, null, '700', '105'],
    ]);
    expect(ok(await get(mine, '2025-01-01', '2025-12-31')).accounts).toEqual([]);
    expect((await get(mine, '2026-02-01', '2026-01-01')).status).toBe(422);
    expect((await get(other, '2026-02-01', '2026-02-28')).status).toBe(404);
  });
});

describe('导出', () => {
  it('只有老板给了权限的人能导出,范围和列表一样,没有成本,每次都有记录', async () => {
    const mine = await app.as('SALES');
    const c = await app.boss.make('customers', customer(mine.userId));
    const o = await effective('orders', { customerId: c.id }, mine);
    const run = (client: Client, name: string, query: Json = {}) => client.post(`/exports/${name}`, { query });
    expect((await run(mine, 'orders')).status).toBe(403);
    expect((await run(finance, 'orders')).status).toBe(403);

    const role = { id: randomUUID(), code: 'EXPORTER', nameZh: '导出', nameEn: 'Export', permissions: ['data.export'] };
    ok(await app.boss.post('/roles', role));
    await app.db.userRole.create({ data: { userId: mine.userId, roleId: role.id } });
    const out = ok(await run(mine, 'orders', { pageSize: '1', page: '3', status: 'all' }));
    expect(out.items.map((d: Json) => d.id)).toEqual([o.id]);
    expect(out.lines).toHaveLength(1);
    expect(JSON.stringify(out)).not.toMatch(/cost|margin/i);
    expect(ok(await run(mine, 'customers')).items.map((r: Json) => r.id)).toEqual([c.id]);
    expect(ok(await run(mine, 'receivables', { status: 'ALL' })).items.map((r: Json) => r.id)).toEqual([o.id]);
    const lead = { id: randomUUID(), date: '2026-01-05', replyBy: '2026-01-06', companyName: 'Export Lead', need: 'x' };
    ok(await mine.post('/inquiries', lead));
    expect(ok(await run(mine, 'inquiries', { status: 'OPEN' })).items.map((r: Json) => r.id)).toEqual([lead.id]);
    expect(ok(await run(mine, 'samples')).items).toEqual([]);
    expect((await run(mine, 'suppliers')).status).toBe(403); // 不能看就不能导出
    expect((await run(mine, 'users')).status).toBe(404);
    const log = ok(await app.boss.get('/audit?entity=orders')).items.find((e: Json) => e.action === 'EXPORT');
    expect(log.changes).toEqual({ rows: [null, 1], filters: [null, { status: 'all' }] });
  });
});
