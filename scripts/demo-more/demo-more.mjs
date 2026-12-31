// 往已有模拟数据的演示系统里补上新功能的资料:询盘、样品、收款、跟进、目标、标准售价、图片、来源。
// 全部是虚构的,走正式接口。只新增;不是演示系统,或者已经有询盘,就拒绝运行。
//   node demo-more.mjs http://127.0.0.1:3002 <演示账号共用的密码>
import { randomUUID as id } from 'node:crypto';
import { readFileSync } from 'node:fs';

const [, , base, password] = process.argv;
if (!base || !password) throw new Error('用法: node demo-more.mjs <网址> <密码>');

async function request(cookie, method, path, body, type) {
  const raw = Buffer.isBuffer(body);
  const res = await fetch(`${base}/api${path}`, {
    method,
    headers: { ...(cookie && { cookie }), ...(body && { 'content-type': type ?? 'application/json' }) },
    body: raw ? body : body && JSON.stringify(body),
  });
  const text = await res.text();
  if (!res.ok) throw new Error(`${method} ${path} → ${res.status} ${text}`);
  return { data: text ? JSON.parse(text) : null, cookie: res.headers.getSetCookie()[0]?.split(';')[0] };
}
async function signIn(username) {
  const { cookie } = await request(null, 'POST', '/auth/login', { username, password });
  return async (method, path, body, type) => (await request(cookie, method, path, body, type)).data;
}
const day = (offset) => new Date(Date.now() + offset * 86_400_000).toISOString().slice(0, 10);

const boss = await signIn('boss');
const company = await boss('GET', '/company');
if (!company.nameZh.includes('模拟数据') && !company.nameEn.includes('SAMPLE DATA')) throw new Error('这不是演示系统,不能放入模拟数据。');
if ((await boss('GET', '/inquiries?status=ALL')).total) throw new Error('已经放过了。');
const [sales1, sales2, finance] = [await signIn('sales1'), await signIn('sales2'), await signIn('finance')];

// ── 产品图片和标准售价 ──
const products = (await boss('GET', '/master/products?pageSize=100')).items;
const find = (nameEn) => products.find((p) => p.nameEn === nameEn);
const goods = {
  tumbler: ['Stainless steel tumbler', [['500', '4.6'], ['3000', '4.25'], ['10000', '3.95']]],
  tumblerL: ['Stainless steel vacuum flask', [['500', '7.2'], ['3000', '6.7']]],
  lunchbox: ['Two-tier insulated lunch box', [['500', '7.9'], ['2000', '7.4']]],
  kettle: ['Electric kettle', [['300', '12.5'], ['1000', '11.5']]],
  bag: ['Canvas tote bag', [['1000', '1.45'], ['5000', '1.28']]],
  towel: ['Cotton towel', [['1000', '3.1'], ['5000', '2.85']]],
  giftset: ['Tumbler gift set', [['300', '6.6'], ['1500', '6.1']]],
};
const product = {};
for (const [key, [nameEn, tiers]] of Object.entries(goods)) {
  const p = (product[key] = find(nameEn));
  if (!p) continue;
  if (!p.imageId) {
    await boss('POST', `/product-images?${new URLSearchParams({ id: id(), name: `${key}.png`, productId: p.id, version: p.version })}`, readFileSync(new URL(`images/${key}.png`, import.meta.url)), 'image/png');
  }
  await boss('PATCH', `/product-prices/${p.id}`, { currencyCode: 'USD', version: 0, tiers: tiers.map(([minQuantity, unitPrice]) => ({ minQuantity, unitPrice })) });
}

// ── 客户来源和等级 ──
const customers = (await boss('GET', '/master/customers?pageSize=100')).items;
const customer = (name) => customers.find((c) => c.name.startsWith(name));
for (const [name, source, level] of [
  ['Northwind', 'FAIR', 'A'], ['Harbor', 'PLATFORM', 'B'], ['Muster', 'FAIR', 'A'], ['Voorbeeld', 'REFERRAL', 'B'],
  ['Exemple', 'WEBSITE', 'C'], ['Sample & Sons', 'OUTREACH', 'B'], ['Siam', 'REFERRAL', 'A'], ['Lion City', 'PLATFORM', 'C'],
]) {
  const c = customer(name);
  if (c) await boss('PATCH', `/master/customers/${c.id}`, { version: c.version, source, level });
}

// ── 跟进记录 ──
for (const [who, name, date, kind, content, nextDate] of [
  [sales1, 'Northwind', -3, 'EMAIL', '客户说保温杯卖得不错，下个月可能补货，想看新颜色。', 0],
  [sales1, 'Sample & Sons', -6, 'CALL', '毛巾报价还在比较，下周一再问。', 2],
  [sales2, 'Muster', -8, 'VISIT', '来厂看过样品间，对礼盒套装有兴趣。', null],
  [sales2, 'Lion City', -20, 'CHAT', '上一张取消后还没有新计划，过一阵再联系。', -1],
]) {
  await who('POST', '/follow-ups', { id: id(), customerId: customer(name).id, date: day(date), kind, content, nextDate: nextDate === null ? null : day(nextDate) });
}

// ── 询盘 ──
const inquiry = async (who, input) => {
  const inquiryId = id();
  await who('POST', '/inquiries', { id: inquiryId, ...input });
  return inquiryId;
};
await inquiry(sales1, { date: day(-1), replyBy: day(0), source: 'PLATFORM', companyName: 'Prairie Example Outdoors', contactName: 'Sam Example', contact: 'sam@example.com', need: '500 ml 保温杯 2,000 个，要 4 种颜色，激光刻标志。问 FOB 宁波价格和交期。' });
await inquiry(sales1, { date: day(-4), replyBy: day(-2), source: 'WEBSITE', companyName: 'Fjord Prøve AS', contactName: 'Kari Example', contact: 'kari@example.com', need: '帆布袋 10,000 个，有机棉，需要证书。' });
await inquiry(sales2, { date: day(0), replyBy: day(1), source: 'FAIR', customerId: customer('Muster').id, contactName: 'Alex Example', need: '圣诞礼盒套装 1,500 套，彩盒重新设计，十月底前到汉堡。', reference: 'RFQ-DEMO-310' });
const quoted = await inquiry(sales2, { date: day(-7), replyBy: day(-6), source: 'REFERRAL', customerId: customer('Voorbeeld').id, contactName: 'Alex Example', need: '保温饭盒 800 个，两种颜色各半。' });
await sales2('POST', `/inquiries/${quoted}/quote`, { version: 1, quotationId: id(), date: day(-6) });
const small = await inquiry(sales1, { date: day(-12), replyBy: day(-11), source: 'PLATFORM', companyName: 'Tiny Sample Shop', contact: 'shop@example.com', need: '保温杯 20 个，分 5 种颜色。' });
await sales1('POST', `/inquiries/${small}/close`, { version: 1, closeReason: 'TOO_SMALL', note: '已推荐现货供应商' });

// ── 样品 ──
const sample = async (who, name, date, items) => {
  const sampleId = id();
  const c = customer(name);
  await who('POST', '/samples', { id: sampleId, date: day(date), customerId: c.id, contactName: 'Alex Example', address: '1 Example Street, Sample Town', samplePayer: 'SELLER', freightPayer: 'BUYER', items });
  return sampleId;
};
const row = (key, quantity, remark = '') => ({ id: id(), productId: product[key].id, quantity, unitCode: product[key].unitCode, remark });
const waiting = await sample(sales1, 'Sample & Sons', -22, [row('towel', '2', '白色和灰色各一条')]);
await sales1('POST', `/samples/${waiting}/send`, { version: 1, sentDate: day(-20), courier: 'DHL', trackingNo: 'DEMO0000001' });
const answered = await sample(sales2, 'Muster', -30, [row('giftset', '1'), { id: id(), productId: null, name: '新款磁吸杯盖', quantity: '2', unitCode: 'PCS', remark: '手板' }]);
await sales2('POST', `/samples/${answered}/send`, { version: 1, sentDate: day(-28), courier: 'FedEx', trackingNo: 'DEMO0000002' });
await sales2('POST', `/samples/${answered}/feedback`, { version: 2, feedbackDate: day(-15), result: 'CHANGE', feedback: '杯盖磁力太弱，请加强后再寄一次。' });
await sample(sales1, 'Northwind', -1, [row('tumbler', '3', '新颜色：雾蓝、米白、墨绿')]);

// ── 收款:一张收齐定金,一张全部收齐,其余没到 ──
const orders = (await finance('GET', '/sales/orders?status=CONFIRMED&pageSize=100')).items;
const pay = async (name, date, share, reference) => {
  const order = orders.find((o) => o.customerName.startsWith(name));
  if (!order) return;
  const { total } = await finance('GET', `/sales-receipts/order/${order.id}`);
  const cents = (BigInt(Math.round(Number(total) * 100)) * BigInt(share)) / 100n; // 虚构的演示金额
  const amount = `${cents / 100n}.${String(cents % 100n).padStart(2, '0')}`;
  await finance('POST', '/sales-receipts', { id: id(), documentId: order.id, date: day(date), amount, bankFee: '15', reference });
};
await pay('Northwind', -20, 30, 'DEMO-TT-001');
await pay('Siam', -4, 100, 'DEMO-TT-002');

// ── 本月目标 ──
const month = day(0).slice(0, 7);
for (const r of (await boss('GET', `/sales-targets?month=${month}`)).rows) {
  if (['业务员甲', '业务员乙'].includes(r.name) && !r.target) await boss('PATCH', `/sales-targets/${month}/${r.id}`, { version: r.version ?? 0, amount: r.name === '业务员甲' ? '300000' : '200000' });
}
console.log('新功能的模拟数据已放入');
