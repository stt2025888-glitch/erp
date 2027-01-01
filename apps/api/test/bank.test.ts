import { randomUUID } from 'node:crypto';
import { beforeAll, describe, expect, it } from 'vitest';
import { customer, product, supplier, useApp, type Client, type Json } from './helpers.js';

// 银行账户余额、转账和其他收支、银行流水对账
const ctx = useApp();
const ago = (days: number) => new Date(Date.now() - days * 86_400_000).toISOString().slice(0, 10);
const today = ago(0);
let finance: Client;
let meId: string;
let term: Json;
let vendor: Json;

const ok = async (sent: Promise<{ status: number; body: Json }>) => {
  const res = await sent;
  if (res.status >= 300) throw new Error(`${res.status} ${JSON.stringify(res.body)}`);
  return res.body;
};
const failed = async (sent: Promise<{ status: number; body: Json }>) => {
  const res = await sent;
  expect(res.status).toBeGreaterThanOrEqual(400);
  return res.body?.fields?.[0] ?? res.body?.code ?? res.status;
};
let n = 0;
const newAccount = (currencyCode = 'CNY') => ctx.boss.make('bank-accounts', { code: `B${++n}`, bankName: `测试银行${n}`, accountName: '公司', accountNo: String(n), currencyCode });
const entry = (data: Json, client = finance) => client.post('/finance/bank/entries', { id: randomUUID(), date: today, ...data });
const opening = (account: Json, amount: string, date = ago(30)) => ok(entry({ kind: 'OPENING', accountId: account.id, amount, date }));
const pay = (account: Json, amount: string, extra: Json = {}) =>
  ok(
    (async () => {
      const cost = await ok(finance.post('/finance/expenses', { id: randomUUID(), date: ago(20), type: 'OTHER', supplierId: vendor.id, payeeName: vendor.name, currencyCode: account.currencyCode, amount }));
      return finance.post('/finance/payments', { id: randomUUID(), date: today, supplierId: vendor.id, currencyCode: account.currencyCode, bankAccountId: account.id, lines: [{ expenseId: cost.id, amount }], ...extra });
    })(),
  );
const account = async (a: Json): Promise<Json> => (await ok(finance.get('/finance/bank/accounts'))).accounts.find((x: Json) => x.id === a.id);
const load = (a: Json, lines: Json[], extra: Json = {}) => ok(finance.post('/finance/bank/imports', { id: randomUUID(), accountId: a.id, fileName: '流水.csv', lines, ...extra }));
const lines = async (a: Json, status = 'OPEN'): Promise<Json[]> => (await ok(finance.get(`/finance/bank/lines?accountId=${a.id}&status=${status}&pageSize=100`))).items;
const post = (path: string, body: Json = {}) => finance.post(`/finance/bank/${path}`, body);

beforeAll(async () => {
  finance = await ctx.as('FINANCE');
  meId = (await ctx.boss.get('/auth/me')).body.id;
  await ctx.boss.make('exchange-rates', { currencyCode: 'USD', date: ago(60), rate: '7' });
  term = await ctx.boss.make('payment-terms', { code: 'T0', nameZh: '全款', nameEn: 'Full', depositPercent: '100', balanceTrigger: 'BEFORE_SHIPMENT', balanceDays: 0 });
  vendor = await ctx.boss.make('suppliers', supplier());
});

describe('账户余额和其他收支', () => {
  it('余额 = 期初 + 期初那天以后的进出;没有期初时不显示余额;期初只能有一个', async () => {
    const a = await newAccount();
    await pay(a, '100', { bankFee: '2', date: ago(10) });
    expect(await account(a)).toMatchObject({ balance: null, moved: '-102' });
    await opening(a, '1000', ago(10)); // 期初是那天结束时的,当天的付款已经在里面
    expect(await account(a)).toMatchObject({ balance: '1000', opening: '1000', openedOn: ago(10) });
    await pay(a, '300');
    await ok(entry({ kind: 'IN', type: 'INTEREST', accountId: a.id, amount: '1.25' }));
    expect(await account(a)).toMatchObject({ balance: '701.25', baseBalance: '701.25' });
    expect(await failed(entry({ kind: 'OPENING', accountId: a.id, amount: '5', date: ago(3) }))).toEqual({ path: 'accountId', code: 'duplicate' });
    const old = (await ok(finance.get(`/finance/bank/entries?status=OPENING&accountId=${a.id}`))).items[0];
    await ok(post(`entries/${old.id}/void`, { version: 1, reason: '录错' }));
    await opening(a, '0', ago(1));
    expect(await account(a)).toMatchObject({ balance: '-298.75' });
  });

  it('结汇:两个账户各自的币种,手续费从转出账户扣;同币种不能写两个数', async () => {
    const [usd, cny, other] = [await newAccount('USD'), await newAccount(), await newAccount()];
    await opening(usd, '20000');
    await opening(cny, '0');
    const transfer = { kind: 'TRANSFER', accountId: usd.id, toAccountId: cny.id, amount: '10000', bankFee: '12.5' };
    expect(await failed(entry(transfer))).toEqual({ path: 'toAmount', code: 'required' });
    expect(await failed(entry({ ...transfer, toAccountId: usd.id }))).toEqual({ path: 'toAccountId', code: 'bankSameAccount' });
    await ok(entry({ ...transfer, toAmount: '71200' }));
    expect(await account(usd)).toMatchObject({ balance: '9987.5', baseBalance: '69912.5' });
    expect(await account(cny)).toMatchObject({ balance: '71200' });
    expect(await failed(entry({ kind: 'TRANSFER', accountId: cny.id, toAccountId: other.id, amount: '100', toAmount: '90' }))).toEqual({ path: 'toAmount', code: 'bankSameCurrency' });
    const same = await ok(entry({ kind: 'TRANSFER', accountId: cny.id, toAccountId: other.id, amount: '200' }));
    expect(same).toMatchObject({ toAmount: '200', bankFee: '0' });
    // 资金流水两边都列
    const { items } = await ok(finance.get(`/finance/cash?q=${same.code}`));
    expect(items.map((x: Json) => [x.kind, x.amount]).sort()).toEqual([['ENTRY', '-200'], ['TRANSFER_IN', '200']]);
  });

  it('其他收支算不算利润看类型;收付款计划从现在的余额开始算', async () => {
    const a = await newAccount();
    const read = async () => {
      const { total } = await ok(finance.get('/finance/overview'));
      return [Number(total.other), Number(total.general), Number(total.profit)];
    };
    const before = await read();
    const planned = Number((await ok(finance.get('/finance/plan'))).cash);
    await opening(a, '500');
    await ok(entry({ kind: 'IN', type: 'TAX_REFUND', accountId: a.id, amount: '1300', party: '税务局' }));
    await ok(entry({ kind: 'IN', type: 'LOAN', accountId: a.id, amount: '50000', party: '银行' }));
    await ok(entry({ kind: 'OUT', type: 'FACTORY_WAGES', accountId: a.id, amount: '8000' }));
    await ok(entry({ kind: 'OUT', type: 'BANK_FEE', accountId: a.id, amount: '20' }));
    const after = await read();
    expect(after.map((v, i) => +(v - before[i]!).toFixed(2))).toEqual([1280, 0, 1280]);
    const plan = await ok(finance.get('/finance/plan'));
    expect(+(Number(plan.cash) - planned).toFixed(2)).toBe(500 + 1300 + 50000 - 8000 - 20);
    expect(Number(plan.slots[0].running)).toBeCloseTo(Number(plan.cash) + Number(plan.slots[0].net), 2);
    expect(await failed(entry({ kind: 'IN', type: 'BANK_FEE', accountId: a.id, amount: '1' }))).toEqual({ path: 'type', code: 'required' });
  });

  it('重复提交只记一次;锁账后不能录(期初可以);要有付款和全部客户的权限', async () => {
    const a = await newAccount();
    const body = { id: randomUUID(), kind: 'IN', type: 'OTHER_IN', date: today, accountId: a.id, amount: '9' };
    await Promise.all([finance.post('/finance/bank/entries', body), finance.post('/finance/bank/entries', body)]);
    expect(await account(a)).toMatchObject({ moved: '9' });
    await expect(ctx.db.bankEntry.update({ where: { id: body.id }, data: { amount: '10' } })).rejects.toThrow(/locked/);
    const { version } = (await finance.get('/finance/period')).body;
    await ok(finance.patch('/finance/period', { version, lockedThrough: ago(5) }));
    expect(await failed(entry({ kind: 'IN', type: 'OTHER_IN', accountId: a.id, amount: '9', date: ago(6) }))).toEqual({ path: 'date', code: 'periodLocked' });
    await opening(a, '1', ago(6));
    await ok(finance.patch('/finance/period', { version: version + 1, lockedThrough: null, reason: '测试' }));
    for (const role of ['PURCHASE', 'SALES']) expect((await (await ctx.as(role)).get('/finance/bank/accounts')).status).toBe(403);
  });
});

describe('银行流水对账', () => {
  it('导入时有把握的自动对上;重复导入会跳过;期初以前的不要', async () => {
    const a = await newAccount();
    await opening(a, '10000', ago(20));
    const [p1, p2] = [await pay(a, '300', { date: ago(8) }), await pay(a, '450.5', { date: ago(8) })];
    // 两笔一样的金额分不清,参考号写在流水里的那笔能对上
    const [q1, q2] = [await pay(a, '88', { date: ago(7), reference: 'INV-20881' }), await pay(a, '88', { date: ago(7) })];
    const data = [
      { date: ago(25), amount: '-1', balance: '10001' },
      { date: ago(8), amount: '-300', balance: '9700', party: '供应商甲' },
      { date: ago(8), amount: '-450.50', balance: '9249.50', party: '供应商乙' },
      { date: ago(6), amount: '-88', balance: '9161.5', remark: '货款 inv 20881' },
      { date: ago(6), amount: '-88', balance: '9073.5' },
      { date: ago(5), amount: '-300', balance: '8773.5' }, // 账里没有,但日期离得远的那笔不会被它抢走
    ];
    expect(await load(a, data)).toEqual({ added: 5, skipped: 0, early: 1, matched: 4 });
    expect(await load(a, [...data, { date: ago(4), amount: '2.5', balance: '8776' }])).toEqual({ added: 1, skipped: 5, early: 1, matched: 0 });
    const done = await lines(a, 'MATCHED');
    expect(done.map((l) => l.moves[0].code).sort()).toEqual([p1, p2, q1, q2].map((p) => p.code).sort());
    expect(done.find((l) => l.remark)!.moves[0]).toMatchObject({ code: q1.code, auto: true });
    expect(await account(a)).toMatchObject({
      balance: '9073.5', statement: { balance: '8776', balanceOn: ago(4), openLines: 2, openAmount: '-297.5', openMoves: 0, gap: '0' },
    });
    // 中间缺了流水,期初加全部流水就不等于银行余额
    await load(a, [{ date: ago(1), amount: '-10', balance: '8700' }]);
    expect((await account(a)).statement).toMatchObject({ gap: '-66' });
  });

  it('一行对几笔,要正好相等;差额可以记成手续费;作废一笔后自动变回没对上', async () => {
    const a = await newAccount();
    await opening(a, '10000');
    const [p1, p2, p3] = [await pay(a, '100', { date: ago(3) }), await pay(a, '200', { date: ago(3) }), await pay(a, '50', { date: ago(3) })];
    await load(a, [{ date: ago(2), amount: '-300', remark: '批量代付' }, { date: ago(2), amount: '-65' }]);
    const open = await lines(a);
    const [batch, single] = ['-300', '-65'].map((v) => open.find((l) => l.amount === v)!) as [Json, Json];
    const move = (p: Json) => ({ kind: 'PAYMENT', id: p.id });
    expect(await failed(post(`lines/${batch.id}/match`, { moves: [move(p1)] }))).toEqual({ path: 'moves', code: 'bankNotEqual' });
    await ok(post(`lines/${batch.id}/match`, { moves: [move(p1), move(p2)] }));
    expect(await failed(post(`lines/${single.id}/match`, { moves: [move(p1)] }))).toEqual({ path: 'moves', code: 'bankMoveTaken' });
    expect(await failed(post(`lines/${batch.id}/match`, { moves: [move(p3)] }))).toBe('bankLineDone');
    await ok(post(`lines/${single.id}/match`, { moves: [move(p3)], feeId: randomUUID() }));
    expect((await lines(a, 'MATCHED')).find((l) => l.id === single.id)!.moves.map((m: Json) => [m.type, m.amount]).sort()).toEqual([['', '-50'], ['BANK_FEE', '-15']]);
    expect(await account(a)).toMatchObject({ balance: '9635', statement: { openLines: 0, openMoves: 0 } });

    await ok(finance.post(`/finance/payments/${p2.id}/void`, { version: 1, reason: '录错' }));
    const again = (await lines(a)).find((l) => l.id === batch.id)!;
    expect(again).toMatchObject({ state: 'OPEN' });
    expect((await ok(finance.get(`/finance/bank/moves?accountId=${a.id}`))).map((m: Json) => m.code)).toEqual([p1.code]);
    const p4 = await pay(a, '200', { date: ago(3) });
    await ok(post(`lines/${batch.id}/match`, { moves: [move(p1), move(p4)] }));
    await ok(post(`lines/${batch.id}/unmatch`));
    expect((await lines(a)).map((l) => l.id)).toEqual([batch.id]);
  });

  it('从流水登记其他收支直接对上,金额要一样;不用对的写原因;整批作废后可以重新导入', async () => {
    const [a, to] = [await newAccount(), await newAccount()];
    const data = [{ date: ago(2), amount: '3.2', remark: '结息' }, { date: ago(2), amount: '-500', remark: '转账' }, { date: ago(1), amount: '-7' }];
    await load(a, data);
    const at = async (amount: string) => (await lines(a, 'all')).find((l) => l.amount === amount)!;
    const interest = { kind: 'IN', type: 'INTEREST', accountId: a.id, date: ago(2), lineId: (await at('3.2')).id };
    expect(await failed(entry({ ...interest, amount: '3' }))).toEqual({ path: 'moves', code: 'bankNotEqual' });
    await ok(entry({ ...interest, amount: '3.2' }));
    await ok(entry({ kind: 'TRANSFER', accountId: a.id, toAccountId: to.id, amount: '500', date: ago(2), lineId: (await at('-500')).id }));
    expect([(await at('3.2')).state, (await at('-500')).state]).toEqual(['MATCHED', 'MATCHED']);
    // 转账在收款账户的流水里对另一边
    expect(await load(to, [{ date: ago(1), amount: '500' }])).toMatchObject({ matched: 1 });
    const last = await at('-7');
    expect(await failed(post(`lines/${last.id}/ignore`, { reason: '' }))).toEqual({ path: 'reason', code: 'required' });
    await ok(post(`lines/${last.id}/ignore`, { reason: '冲正' }));
    expect(await at('-7')).toMatchObject({ state: 'IGNORED', ignoredReason: '冲正' });
    await ok(post(`lines/${last.id}/restore`));
    await expect(ctx.db.bankLine.update({ where: { id: last.id }, data: { amount: '-8' } })).rejects.toThrow(/locked/);

    const [batch] = (await ok(finance.get(`/finance/bank/imports?accountId=${a.id}`))) as unknown as Json[];
    await ok(post(`imports/${batch!.id}/void`));
    expect(await lines(a, 'all')).toEqual([]);
    expect(await load(a, data)).toMatchObject({ added: 3, matched: 2 }); // 利息和转账的账还在,又对上了
    expect(await load(a, [{ date: ago(1), amount: '-7' }, { date: ago(1), amount: '-7' }])).toMatchObject({ added: 1, skipped: 1 }); // 同一天真的有两笔一样的
  });

  it('客户收款按扣掉手续费以后的金额对;同时对同一笔只成功一次', async () => {
    const a = await newAccount('USD');
    const buyer = await ctx.boss.make('customers', customer(meId, { currencyCode: 'USD', tradeTerm: 'FOB', paymentTermId: term.id }));
    const p = await ctx.boss.make('products', product());
    const orderId = randomUUID();
    await ok(ctx.boss.post('/sales/orders', { id: orderId, customerId: buyer.id, date: ago(9), currencyCode: 'USD', tradeTerm: 'FOB', paymentTermId: term.id, deliveryDate: today, lines: [{ id: randomUUID(), productId: p.id, quantity: '10', unitPrice: '100' }] }));
    await ok(ctx.boss.post(`/sales/orders/${orderId}/status`, { version: 1, action: 'SUBMIT' }));
    const receipt = await ok(finance.post('/sales-receipts', { id: randomUUID(), documentId: orderId, date: ago(2), amount: '1000', bankFee: '25', bankAccountId: a.id }));
    await load(a, [{ date: ago(40), amount: '975' }, { date: ago(39), amount: '975' }]); // 日期差太远,不自动对
    const open = await lines(a);
    expect(open.map((l) => l.hints.map((h: Json) => h.kind))).toEqual([['RECEIPT'], ['RECEIPT']]);
    const results = await Promise.all(open.map((l) => post(`lines/${l.id}/match`, { moves: [{ kind: 'RECEIPT', id: receipt.id }] })));
    expect(results.map((r) => r.status).sort()).toEqual([200, 422]);
  });
});
