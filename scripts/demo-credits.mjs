// 往已有模拟数据的演示系统里补上信用证的例子和产品的外箱尺寸(装柜计算用)。全部是虚构的。
// 在 demo-customs.mjs 之后运行。只新增信用证,外箱尺寸只填空着的;不是演示系统,或者已经有信用证,就拒绝运行。
//   node scripts/demo-credits.mjs http://127.0.0.1:3002 <演示账号共用的密码>
import { randomUUID as id } from 'node:crypto';

const [, , base, password] = process.argv;
if (!base || !password) throw new Error('用法: node scripts/demo-credits.mjs <网址> <密码>');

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
const day = (offset, from = new Date().toISOString().slice(0, 10)) => new Date(Date.parse(from) + offset * 86_400_000).toISOString().slice(0, 10);
const today = day(0);
const gap = (a, b) => Math.round((Date.parse(b) - Date.parse(a)) / 86_400_000);

const boss = await signIn('boss');
if (!(await boss('GET', '/company')).nameZh.includes('模拟数据')) throw new Error('这个网址不是演示系统');
if ((await boss('GET', '/letters-of-credit?status=all&pageSize=1')).total > 0) throw new Error('已经有信用证,没有做任何改动');
const clerk = await signIn('shipping');
const pages = async (path) => {
  const rows = [];
  for (let page = 1; ; page++) {
    const { items, total } = await boss('GET', `${path}${path.includes('?') ? '&' : '?'}pageSize=100&page=${page}`);
    rows.push(...items);
    if (!items.length || rows.length >= total) return rows;
  }
};

// ── 外箱尺寸:照产品现有的每箱体积倒推,没填体积的当 0.06 立方米 ──
let sized = 0;
for (const row of await pages('/master/products')) {
  const p = await boss('GET', `/master/products/${row.id}`);
  if (!p.qtyPerCarton || p.cartonLength || p.cartonWidth || p.cartonHeight) continue;
  const cubic = (Number(p.cartonVolume) || 0.06) * 1e6;
  const width = Math.round(Math.cbrt(cubic / 1.35));
  const length = Math.round(width * 1.4);
  await boss('PATCH', `/master/products/${p.id}`, { ...p, cartonLength: String(length), cartonWidth: String(width), cartonHeight: String(Math.max(5, Math.round(cubic / width / length))) });
  sized++;
}

// ── 信用证 ──
const documents = (rows) => rows.map(([type, copies, note = '']) => ({ id: id(), type, copies, note }));
const usual = () =>
  documents([
    ['INVOICE', '正本 3 份'],
    ['PACKING', '正本 3 份'],
    ['BL', '全套 3/3 正本'],
    ['OTHER', '正本 1 份', '受益人证明：已按信用证寄出一套副本单据'],
  ]);
const act = (row, action, rest = {}) => clerk('POST', `/letters-of-credit/${row.id}/action`, { version: row.version, action, ...rest });
const presentAct = (row, p, action, rest) => clerk('POST', `/letters-of-credit/${row.id}/presentations/${p.id}/action`, { version: p.version, action, ...rest });
let number = 0;
/** 照着订单开一张信用证,rest 改其中几项 */
const open = (order, rest = {}) =>
  clerk('POST', '/letters-of-credit', {
    id: id(), customerId: order.customerId, lcNo: `DEMO-LC-${today.slice(2, 4)}${String(++number).padStart(4, '0')}`, issuingBank: 'SAMPLE COMMERCIAL BANK', advisingBank: '示例银行示例市分行',
    currencyCode: order.currencyCode, amount: String(Number(order.total)), plusPercent: '5', minusPercent: '5', issuedOn: day(4, order.date), receivedOn: day(7, order.date),
    expiryPlace: 'CHINA', presentDays: 21, tenor: 'SIGHT', partialAllowed: true, transhipAllowed: true, tradeTerm: order.tradeTerm, loadingPort: order.loadingPort, destinationPort: order.destinationPort,
    goods: order.lines.map((l) => l.productNameEn || l.nameEn || l.productName || '').filter(Boolean).join('\n'), documents: usual(), terms: '', orderIds: [order.id], remark: '', ...rest,
  });

const shipments = [];
for (const s of await pages('/shipments')) if (['READY', 'SHIPPED'].includes(s.status) && s.etd) shipments.push(await boss('GET', `/shipments/${s.id}`));
shipments.sort((a, b) => b.etd.localeCompare(a.etd));
/** 一票货只有一张订单的才用,例子好看懂 */
const orderOf = async (s) => {
  const ids = [...new Set(s.lines.map((l) => l.orderId))];
  return ids.length === 1 ? boss('GET', `/sales/orders/${ids[0]}`) : null;
};
const used = new Set();
const next = async (test) => {
  for (const s of shipments) {
    if (used.has(s.id) || !test(s)) continue;
    used.add(s.id);
    const order = await orderOf(s);
    if (order && !used.has(order.id)) return used.add(order.id) && { s, order };
  }
  return null;
};
const shippedBefore = (days) => (s) => s.status === 'SHIPPED' && gap(s.etd, today) >= days;
const amountOf = (s) => s.lines.reduce((n, l) => n + Math.round(Number(l.quantity) * Number(l.unitPrice) * 100), 0) / 100;

// 1. 已经出货,再过 4 天就是最晚交单日
const soon = await next((s) => shippedBefore(1)(s) && gap(s.etd, today) <= 60);
if (soon) {
  const presentDays = gap(soon.s.etd, today) + 4;
  await act(await open(soon.order, { latestShipment: day(5, soon.s.etd), expiresOn: day(10, today), presentDays }), 'ACCEPT');
}
// 2. 远期,已经交单,开证行承兑了,等到期
const waiting = await next(shippedBefore(8));
if (waiting) {
  const on = day(5, waiting.s.etd);
  let lc = await act(await open(waiting.order, { latestShipment: day(7, waiting.s.etd), expiresOn: day(30, waiting.s.etd), tenor: 'USANCE', usanceDays: 60 }), 'ACCEPT');
  lc = await clerk('POST', `/letters-of-credit/${lc.id}/presentations`, { id: id(), shipmentId: waiting.s.id, presentedOn: on, amount: String(amountOf(waiting.s)), courier: '示例快递', trackingNo: 'DEMO100200', discrepancy: '' });
  await presentAct(lc, lc.presentations[0], 'ACCEPT', { on: day(2, on), dueOn: day(62, on), note: '' });
}
// 3. 已经收汇,结束了
const paid = await next(shippedBefore(40));
if (paid) {
  const on = day(6, paid.s.etd);
  const amount = String(amountOf(paid.s));
  let lc = await act(await open(paid.order, { latestShipment: day(3, paid.s.etd), expiresOn: day(24, paid.s.etd) }), 'ACCEPT');
  lc = await clerk('POST', `/letters-of-credit/${lc.id}/presentations`, { id: id(), shipmentId: paid.s.id, presentedOn: on, amount, courier: '示例快递', trackingNo: 'DEMO100100', discrepancy: '装箱单漏写唛头，已改单重寄' });
  lc = await presentAct(lc, lc.presentations[0], 'PAY', { on: day(20, on), amount, note: '' });
  await act(lc, 'CLOSE');
}
// 4. 还没出货,装期快到了
const ready = await next((s) => s.status === 'READY');
if (ready) {
  const latest = [day(3, ready.s.etd), ready.order.deliveryDate ?? ''].sort().at(-1);
  await act(await open(ready.order, { latestShipment: latest, expiresOn: day(21, latest), partialAllowed: false }), 'ACCEPT');
}
// 5. 刚收到,审证发现金额少了、装期早了
const fresh = (await pages('/sales/orders?status=EFFECTIVE')).filter((o) => !used.has(o.id) && o.deliveryDate && o.deliveryDate > today).sort((a, b) => b.date.localeCompare(a.date))[0];
if (fresh) {
  const order = await boss('GET', `/sales/orders/${fresh.id}`);
  await open(order, { amount: String(Math.floor(Number(order.total) * 0.9)), plusPercent: '0', minusPercent: '0', latestShipment: day(-7, order.deliveryDate), expiresOn: order.deliveryDate, receivedOn: today, partialAllowed: false });
}

const { total } = await boss('GET', '/letters-of-credit?status=all&pageSize=1');
console.log(`补上了:信用证 ${total} 张,外箱尺寸 ${sized} 个产品`);
