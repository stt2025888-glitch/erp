/**
 * 模拟 100 人同时使用:每人各自登录,持续查列表、开资料、新建和修改,并录订单、提交,共 20 秒。
 * 会建立订单,所以会锁定本位币。
 * 只能对测试环境执行,会产生大量测试资料。
 *
 *   BASE_URL=http://localhost:3000 USERNAME_=boss PASSWORD=… npm run test:load
 */
import { randomUUID } from 'node:crypto';

const base = process.env.BASE_URL ?? 'http://localhost:3000';
const USERS = Number(process.env.USERS ?? 100);
const SECONDS = Number(process.env.SECONDS ?? 20);
const credentials = { username: process.env.USERNAME_ ?? 'boss', password: process.env.PASSWORD ?? '' };

const times: Record<string, number[]> = {};
const failures: Record<string, number> = {};
const codes: string[] = [];

async function call(kind: string, cookie: string, method: string, path: string, body?: unknown) {
  const start = performance.now();
  const res = await fetch(`${base}/api${path}`, {
    method,
    headers: { cookie, ...(body !== undefined && { 'content-type': 'application/json' }) },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await res.text();
  (times[kind] ??= []).push(performance.now() - start);
  if (!res.ok) failures[`${kind} ${res.status}`] = (failures[`${kind} ${res.status}`] ?? 0) + 1;
  return { ok: res.ok, headers: res.headers, body: text ? JSON.parse(text) : null };
}

const pause = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** 开始前准备好的 20 个客户和一个付款条件 */
let customers: { id: string }[] = [];
let paymentTermId = '';
let baseCurrency = '';
async function prepare() {
  const { headers } = await call('login', '', 'POST', '/auth/login', credentials);
  const cookie = headers.getSetCookie()[0]!.split(';')[0]!;
  const me = (await call('open', cookie, 'GET', '/auth/me')).body;
  baseCurrency = me.company.baseCurrencyCode;
  paymentTermId = (await call('open', cookie, 'GET', '/lookups')).body.paymentTerms[0].id;
  customers = await Promise.all(
    Array.from({ length: 20 }, async () => {
      const id = randomUUID();
      const input = { id, name: `Load ${id}`, country: 'US', currencyCode: baseCurrency, ownerId: me.id, creditLimit: '99999999' };
      return (await call('create', cookie, 'POST', '/master/customers', input)).body;
    }),
  );
}

async function person(end: number) {
  const { ok, headers } = await call('login', '', 'POST', '/auth/login', credentials);
  if (!ok) return;
  const cookie = headers.getSetCookie()[0]!.split(';')[0]!;
  while (Date.now() < end) {
    await call('list', cookie, 'GET', `/master/products?q=${Math.floor(Math.random() * 100)}`);
    const created = await call('create', cookie, 'POST', '/master/products', {
      id: randomUUID(),
      type: 'FINISHED',
      nameZh: '压力测试产品',
      unitCode: 'PCS',
    });
    if (created.ok) {
      codes.push(created.body.code);
      await call('open', cookie, 'GET', `/master/products/${created.body.id}`);
      await call('update', cookie, 'PATCH', `/master/products/${created.body.id}`, { version: 1, nameEn: 'Load' });
      const order = await call('order', cookie, 'POST', '/sales/orders', {
        id: randomUUID(),
        date: new Date().toISOString().slice(0, 10),
        customerId: customers[Math.floor(Math.random() * customers.length)]!.id,
        currencyCode: baseCurrency,
        tradeTerm: 'FOB',
        paymentTermId,
        deliveryDate: '2099-12-31',
        lines: Array.from({ length: 5 }, () => ({ id: randomUUID(), productId: created.body.id, quantity: '10', unitPrice: '1.25' })),
      });
      if (order.ok) {
        codes.push(order.body.code);
        await call('submit', cookie, 'POST', `/sales/orders/${order.body.id}/status`, { version: 1, action: 'SUBMIT' });
        await call('list', cookie, 'GET', '/sales/orders');
      }
    }
    await pause(300 + Math.random() * 700); // 真人操作之间会停顿,这里已经比真人快很多
  }
}

await prepare();
const end = Date.now() + SECONDS * 1000;
await Promise.all(Array.from({ length: USERS }, () => person(end)));

for (const [kind, list] of Object.entries(times)) {
  list.sort((a, b) => a - b);
  const at = (p: number) => Math.round(list[Math.min(list.length - 1, Math.floor(list.length * p))]!);
  console.log(`${kind.padEnd(7)} ${String(list.length).padStart(6)} 次  中位 ${at(0.5)} ms  95% ${at(0.95)} ms  最慢 ${at(1)} ms`);
}
const duplicates = codes.length - new Set(codes).size;
console.log(`失败: ${JSON.stringify(failures)}  新建 ${codes.length} 条,重复编号 ${duplicates}`);
process.exit(Object.keys(failures).length || duplicates ? 1 : 0);
