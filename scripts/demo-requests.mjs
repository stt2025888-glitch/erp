// 往已有模拟数据的演示系统里补上询价比价的例子。全部是虚构的。
// 只新增,不改已有资料;不是演示系统,或者已经有询价单,就拒绝运行。
//   node scripts/demo-requests.mjs http://127.0.0.1:3002 <演示账号共用的密码>
import { randomUUID as id } from 'node:crypto';

const [, , base, password] = process.argv;
if (!base || !password) throw new Error('用法: node scripts/demo-requests.mjs <网址> <密码>');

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
if ((await boss('GET', '/purchase/requests?status=all')).total > 0) throw new Error('已经有询价单,没有做任何改动');
const buyer = await signIn('purchase');
// 买过的货,和卖过这些货的供应商
const suppliers = (await boss('GET', '/master/suppliers?pageSize=100')).items.filter((s) => s.active);
const orders = (await buyer('GET', '/purchase/orders?pageSize=100')).items;
const bought = new Map();
for (const o of orders.slice(0, 30)) {
  const doc = await buyer('GET', `/purchase/orders/${o.id}`);
  for (const l of doc.lines) if (!bought.has(l.productId)) bought.set(l.productId, { ...l, currencyCode: doc.currencyCode, supplierId: doc.supplierId });
}
const goods = [...bought.values()].filter((g) => g.currencyCode === 'CNY').slice(0, 5);
if (goods.length < 3 || suppliers.length < 3) throw new Error('演示系统里的采购资料不够,先运行 demo-operations.mjs');
const times = (price, percent) => ((BigInt(Math.round(Number(price) * 10_000)) * BigInt(percent)) / 100n).toString().padStart(5, '0').replace(/(\d{4})$/, '.$1');
const others = (g) => [g.supplierId, ...suppliers.map((s) => s.id).filter((s) => s !== g.supplierId)];

const ask = async (date, neededOn, remark, lines) => {
  const input = { id: id(), date: day(date), neededOn: day(neededOn), remark, lines: lines.map((l) => ({ id: id(), ...l })) };
  await buyer('POST', '/purchase/requests', input);
  return input;
};
const quote = (r, supplierId, date, prices, extra) =>
  buyer('POST', `/purchase/requests/${r.id}/quotes`, {
    id: id(), supplierId, date: day(date), currencyCode: 'CNY', lines: prices.flatMap((p, i) => (p ? [{ lineId: r.lines[i].id, ...p }] : [])), ...extra,
  });

// 一张正在比价的:三家,各有便宜的,一家起订量太大,一家另收运费
const first = await ask(-3, 30, '单价含 13% 增值税，送到本厂仓库', [
  { productId: goods[0].productId, quantity: '2000', remark: '要有检测报告' },
  { productId: goods[1].productId, quantity: '3000' },
  { productId: goods[2].productId, quantity: '5000' },
]);
const [a, b, c] = others(goods[0]);
await quote(first, a, -2, [{ unitPrice: times(goods[0].unitPrice, 102) }, { unitPrice: times(goods[1].unitPrice, 99) }, { unitPrice: times(goods[2].unitPrice, 104) }], { leadDays: 12, validUntil: day(25), remark: '月结 30 天' });
await quote(first, b, -2, [{ unitPrice: times(goods[0].unitPrice, 96), moq: '5000' }, { unitPrice: times(goods[1].unitPrice, 103) }], { leadDays: 20, validUntil: day(10), remark: '款到发货' });
await quote(first, c, -1, [{ unitPrice: times(goods[0].unitPrice, 99) }, { unitPrice: times(goods[1].unitPrice, 101) }, { unitPrice: times(goods[2].unitPrice, 97) }], { leadDays: 15, validUntil: day(20), charges: '680', remark: '运费另收' });

// 一张刚发出去的,还没有人报
const last = goods[goods.length - 1];
await ask(0, 45, '请注明最低起订量和交期', [{ productId: last.productId, quantity: '1200' }]);
console.log('已加入 2 张询价单,其中 1 张有 3 家报价');
