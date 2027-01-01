// 往已有模拟数据的演示系统里补上银行账户的例子:期初余额、结汇、其他收支、付款,再导入两份虚构的银行流水。全部是虚构的。
// 先运行过 demo-operations.mjs 才有收款和应付可以用。只新增,不改已有资料;不是演示系统,或者已经录过期初余额,就拒绝运行。
//   node scripts/demo-bank.mjs http://127.0.0.1:3002 <演示账号共用的密码>
import { randomUUID as id } from 'node:crypto';

const [, , base, password] = process.argv;
if (!base || !password) throw new Error('用法: node scripts/demo-bank.mjs <网址> <密码>');

async function request(cookie, method, path, body) {
  const res = await fetch(`${base}/api${path}`, {
    method,
    headers: { ...(cookie && { cookie }), ...(body && { 'content-type': 'application/json' }) },
    body: body && JSON.stringify(body),
  });
  const text = await res.text();
  if (!res.ok) throw new Error(`${method} ${path} → ${res.status} ${text}\n${JSON.stringify(body)?.slice(0, 600)}`);
  return { data: text ? JSON.parse(text) : null, cookie: res.headers.getSetCookie()[0]?.split(';')[0] };
}
async function signIn(username) {
  const { cookie } = await request(null, 'POST', '/auth/login', { username, password });
  return async (method, path, body) => (await request(cookie, method, path, body)).data;
}
const day = (offset) => new Date(Date.now() + offset * 86_400_000).toISOString().slice(0, 10);

const boss = await signIn('boss');
if (!(await boss('GET', '/company')).nameZh.includes('模拟数据')) throw new Error('这个网址不是演示系统');
const finance = await signIn('finance');
if ((await finance('GET', '/finance/bank/accounts')).opened) throw new Error('已经录过期初余额,没有做任何改动');

const all = async (resource) => (await boss('GET', `/master/${resource}?pageSize=100`)).items;
let accounts = await all('bank-accounts');
if (!accounts.some((a) => a.currencyCode === 'CNY'))
  await boss('POST', '/master/bank-accounts', {
    id: id(), code: 'BANK-CNY', currencyCode: 'CNY', accountName: '示例贸易有限公司（模拟数据）', accountNo: '0000-0000-CNY', bankName: '示例银行演示支行', bankAddress: '示例市演示路 2 号', swift: '', remark: '模拟数据',
  });
accounts = await all('bank-accounts');
const of = (currency) => accounts.find((a) => a.currencyCode === currency && a.active)?.id;
const [USD, EUR, CNY] = ['USD', 'EUR', 'CNY'].map(of);
if (!USD || !EUR) throw new Error('演示系统里找不到美元和欧元账户');
const rates = (await all('exchange-rates')).filter((r) => r.baseCurrencyCode === 'CNY').sort((a, b) => b.date.localeCompare(a.date));
const rate = (currency) => Number(rates.find((r) => r.currencyCode === currency)?.rate ?? (currency === 'USD' ? 7 : 7.8));

const entry = (kind, offset, accountId, amount, rest = {}) => finance('POST', '/finance/bank/entries', { id: id(), kind, date: day(offset), accountId, amount, ...rest });
// ── 期初 ──
await entry('OPENING', -40, USD, '26480.35', { remark: '按银行月结单（模拟）' });
await entry('OPENING', -40, EUR, '5120.00', { remark: '按银行月结单（模拟）' });
await entry('OPENING', -40, CNY, '385260.48', { remark: '按银行月结单（模拟）' });
// ── 结汇 ──
await entry('TRANSFER', -24, USD, '20000', { toAccountId: CNY, toAmount: (20000 * (rate('USD') - 0.02)).toFixed(2), reference: 'FX-DEMO-01' });
await entry('TRANSFER', -4, USD, '15000', { toAccountId: CNY, toAmount: (15000 * (rate('USD') - 0.03)).toFixed(2), reference: 'FX-DEMO-02' });
// ── 其他收支 ──
await entry('OUT', -26, CNY, '38600', { type: 'WAGES', party: '办公室和业务员', remark: '上个月工资（模拟）' });
await entry('OUT', -26, CNY, '52400', { type: 'FACTORY_WAGES', party: '车间工人', remark: '上个月工资（模拟）' });
await entry('IN', -18, CNY, '41250.60', { type: 'TAX_REFUND', party: '示例税务局', reference: 'TS-DEMO-11' });
await entry('IN', -11, CNY, '186.32', { type: 'INTEREST', party: '示例银行演示支行' });
await entry('IN', -9, CNY, '1260', { type: 'SCRAP', party: '示例回收站', remark: '不锈钢边角料（模拟）' });
await entry('OUT', -8, CNY, '6820.15', { type: 'TAX', party: '示例税务局' });
// ── 从人民币账户付掉几笔应付 ──
const due = (await finance('GET', '/finance/payables?pageSize=100')).items.filter((p) => p.currencyCode === 'CNY' && Number(p.owed) > 0 && p.date < day(-9)).slice(0, 4);
for (const [i, p] of due.entries())
  await finance('POST', '/finance/payments', {
    id: id(), date: day(-7 + i), supplierId: p.supplierId, payeeName: p.supplierId ? '' : p.payeeName, currencyCode: 'CNY', bankFee: '10', bankAccountId: CNY, reference: `PAY-DEMO-B${i + 1}`,
    lines: [{ [p.kind === 'PURCHASE' ? 'purchaseOrderId' : 'expenseId']: p.id, amount: p.owed }],
  });

// ── 银行流水:照着账里的记录编,再加上几笔账里还没有的 ──
const extra = {
  [USD]: [{ offset: -3, amount: '8940', party: 'DEMO HARBOUR IMPORTS', remark: 'INWARD REMITTANCE', reference: 'FT-DEMO-771' }, { offset: -2, amount: '-18.5', party: '', remark: 'TELEX CHARGE', reference: '' }],
  [CNY]: [{ offset: -5, amount: '-200', party: '', remark: '网银年费', reference: '' }, { offset: -2, amount: '-3580', party: '示例物业公司', remark: '十二月水电费', reference: 'B2C-DEMO-90' }, { offset: -1, amount: '5000', party: '示例客户（个人）', remark: '转账', reference: '' }],
};
const cents = (v) => Math.round(Number(v) * 100);
for (const accountId of [USD, CNY]) {
  const moves = (await finance('GET', `/finance/cash?pageSize=100&accountId=${accountId}&from=${day(-39)}`)).items;
  const rows = moves.map((m) => ({ date: m.date, amount: cents(m.amount), party: (m.party || '').toUpperCase(), remark: '', reference: m.reference }));
  // 有一笔收款银行多扣了 15,等着登记手续费
  const short = accountId === USD && rows.find((r) => r.amount > 500_000);
  if (short) short.amount -= 1500;
  for (const e of extra[accountId]) rows.push({ date: day(e.offset), amount: cents(e.amount), party: e.party, remark: e.remark, reference: e.reference });
  rows.sort((a, b) => a.date.localeCompare(b.date));
  let balance = cents(accountId === USD ? '26480.35' : '385260.48');
  const lines = rows.map((r) => ({ date: r.date, amount: (r.amount / 100).toFixed(2), balance: ((balance += r.amount) / 100).toFixed(2), party: r.party, remark: r.remark, reference: r.reference }));
  await finance('POST', '/finance/bank/imports', { id: id(), accountId, fileName: accountId === USD ? 'usd-statement-demo.csv' : '人民币流水-模拟.csv', lines });
}

const { accounts: now } = await finance('GET', '/finance/bank/accounts');
console.log('模拟数据已放入:', JSON.stringify(Object.fromEntries(now.map((a) => [a.code, { 余额: a.balance, 银行有账里没有: a.statement?.openLines ?? 0, 账里有银行没有: a.statement?.openMoves ?? 0 }]))));
