import { randomUUID } from 'node:crypto';
import { beforeAll, describe, expect, it } from 'vitest';
import { chineseAmount } from '@erp/shared';
import { customer, product, useApp, type Client, type Json } from './helpers.js';

const ctx = useApp();
const today = new Date().toISOString().slice(0, 10);
let sales: Client;
let keeper: Client;
let finance: Client;
let salesId: string;
let term: string;

const ok = async (sent: Promise<{ status: number; body: Json }>) => {
  const res = await sent;
  if (res.status >= 300) throw new Error(`${res.status} ${JSON.stringify(res.body)}`);
  return res.body;
};
const failed = async (sent: Promise<{ status: number; body: Json }>) => {
  const res = await sent;
  return res.body?.fields?.[0] ?? res.body?.code ?? res.status;
};
const line = (amount: string, extra: Json = {}) => ({ id: randomUUID(), date: today, type: 'TRAVEL', description: '打车去展馆', amount, orderId: null, ...extra });
const claim = (lines: Json[], extra: Json = {}): Json => ({ id: randomUUID(), date: today, currencyCode: 'CNY', lines, ...extra });
const act = (client: Client, c: Json, action: string, extra: Json = {}) => client.post(`/finance/claims/${c.id}/status`, { version: c.version, action, ...extra });
const orderOf = async (ownerId: string) => {
  const p = await ctx.boss.make('products', product());
  const c = await ctx.boss.make('customers', customer(ownerId, { currencyCode: 'CNY', tradeTerm: 'FOB', paymentTermId: term }));
  const id = randomUUID();
  await ok(ctx.boss.post('/sales/orders', { id, customerId: c.id, date: today, currencyCode: 'CNY', tradeTerm: 'FOB', paymentTermId: term, deliveryDate: today, lines: [{ id: randomUUID(), productId: p.id, quantity: '10', unitPrice: '10' }] }));
  return ok(ctx.boss.post(`/sales/orders/${id}/status`, { version: 1, action: 'SUBMIT' }));
};

beforeAll(async () => {
  [sales, keeper, finance] = [await ctx.as('SALES'), await ctx.as('WAREHOUSE'), await ctx.as('FINANCE')];
  salesId = (await sales.get('/auth/me')).body.id;
  term = (await ctx.boss.get('/lookups')).body.paymentTerms[0].id;
});

describe('报销', () => {
  it('自己填、退回改好再交、老板批准后生成费用、财务付款;费用只能从报销单作废', async () => {
    const order = await orderOf(salesId);
    const body = claim([line('0.1'), line('88.2', { orderId: order.id, description: '寄样品' })], { payeeAccount: '示例银行 6222' });
    const same = await Promise.all([1, 2, 3].map(() => sales.post('/finance/claims', body)));
    expect(new Set(same.map((r) => r.body.code)).size).toBe(1);
    let c = same[0]!.body;
    expect([c.amount, c.status, c.lines[1].orderCode]).toEqual(['88.3', 'DRAFT', order.code]);
    c = await ok(act(sales, c, 'SUBMIT'));
    expect(await failed(act(sales, c, 'APPROVE', { date: today }))).toBe('forbidden');
    expect(await failed(act(finance, c, 'APPROVE', { date: today }))).toBe('forbidden');
    expect(await failed(act(ctx.boss, c, 'REJECT'))).toMatchObject({ path: 'reason' });
    c = await ok(act(ctx.boss, c, 'REJECT', { reason: '少了发票' }));
    expect([c.status, c.reason]).toEqual(['DRAFT', '少了发票']);
    expect((await sales.get('/finance/claims?status=RETURNED&mine=true')).body.total).toBe(1);
    c = await ok(sales.patch(`/finance/claims/${c.id}`, { ...c, lines: [line('10'), { ...c.lines[1], amount: '90.5' }] }));
    expect(await failed(sales.patch(`/finance/claims/${c.id}`, { ...c, version: 1 }))).toBe('conflict');
    c = await ok(act(sales, c, 'SUBMIT'));
    expect(await failed(sales.patch(`/finance/claims/${c.id}`, c))).toBe('salesStatus');
    // 两个人同时批准,只生成一次费用
    const both = await Promise.all([1, 2].map(() => act(ctx.boss, c, 'APPROVE', { date: today })));
    expect(both.map((r) => r.status).sort()).toEqual([200, 409]);
    c = (await finance.get(`/finance/claims/${c.id}`)).body;
    const expenses = (await finance.get(`/finance/expenses?q=${c.code}`)).body.items as Json[];
    expect(expenses.map((e) => [e.amount, e.targetCode]).sort()).toEqual([['10', ''], ['90.5', order.code]]);
    expect(new Set(expenses.map((e) => e.payeeName))).toEqual(new Set([c.personName]));
    const first = expenses[0]!;
    expect(await failed(finance.post(`/finance/expenses/${first.id}/void`, { version: first.version, reason: '错' }))).toBe('expenseFromClaim');
    // 一次付清两笔
    const paid = await ok(finance.post('/finance/payments', { id: randomUUID(), date: today, payeeName: c.personName, currencyCode: 'CNY', lines: expenses.map((e) => ({ expenseId: e.id, amount: e.amount })) }));
    expect((await sales.get(`/finance/claims/${c.id}`)).body.paid).toBe('100.5');
    expect(await failed(act(ctx.boss, c, 'VOID', { reason: '重复了' }))).toBe('expensePaid');
    await ok(finance.post(`/finance/payments/${paid.id}/void`, { version: paid.version, reason: '付错' }));
    c = await ok(act(ctx.boss, c, 'VOID', { reason: '重复了' }));
    expect(c.lines.map((l: Json) => l.expense.status)).toEqual(['VOID', 'VOID']);
    await expect(ctx.db.expenseClaimLine.update({ where: { id: c.lines[0].id }, data: { amount: 1 } })).rejects.toThrow();
  });

  it('只看得到自己的;别人的订单不能选;不能批准自己的;票据批准以后不能动', async () => {
    const other = await orderOf((await ctx.boss.get('/auth/me')).body.id);
    expect(await failed(sales.post('/finance/claims', claim([line('5', { orderId: other.id })])))).toMatchObject({ path: 'lines.0.orderId', code: 'reference' });
    expect(await failed(sales.post('/finance/claims', claim([line('5.123')])))).toMatchObject({ path: 'lines.0.amount', code: 'scale' });
    expect(await failed(sales.post('/finance/claims', claim([line('5', { date: '2999-01-01' })])))).toMatchObject({ path: 'lines.0.date', code: 'claimDate' });
    expect((await keeper.get(`/finance/claims/options/orders?q=${other.code}`)).body).toEqual([]);
    expect((await sales.get(`/finance/claims/options/orders?q=${other.code}`)).body).toEqual([]);
    let c = await ok(finance.post('/finance/claims', claim([line('66')])));
    const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64');
    const file = (client: Client) => client.raw(`/sales-files/expense-claims/${c.id}?id=${randomUUID()}&name=a.png`, png, 'image/png');
    expect((await file(finance)).status).toBe(201);
    expect((await file(ctx.boss)).status).toBe(403);
    expect((await file(keeper)).status).toBe(404);
    expect((await keeper.get(`/finance/claims/${c.id}`)).status).toBe(404);
    expect((await keeper.get('/finance/claims?status=all')).body.total).toBe(0);
    c = await ok(act(finance, c, 'SUBMIT'));
    const role = await ctx.db.role.findUniqueOrThrow({ where: { code: 'FINANCE' } });
    await ctx.db.role.update({ where: { code: 'FINANCE' }, data: { permissions: [...role.permissions, 'claim.approve'] } });
    expect(await failed(act(finance, c, 'APPROVE', { date: today }))).toBe('claimSelf');
    await ctx.db.role.update({ where: { code: 'FINANCE' }, data: { permissions: role.permissions } });
    await ok(act(ctx.boss, c, 'APPROVE', { date: today }));
    expect((await file(finance)).status).toBe(422);
  });

  it('人民币大写', () => {
    const cases = { '0': '零元整', '0.05': '伍分', '1050.3': '壹仟零伍拾元叁角整', '107000.53': '壹拾万零柒仟元伍角叁分', '100000000': '壹亿元整', '20000.08': '贰万元零捌分', '10010001': '壹仟零壹万零壹元整', '300000005000': '叁仟亿零伍仟元整' };
    for (const [amount, words] of Object.entries(cases)) expect(chineseAmount(amount)).toBe(words);
  });
});
