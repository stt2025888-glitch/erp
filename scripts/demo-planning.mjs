// 往已有模拟数据的演示系统里补上排程和工时的例子:工作中心、生产日历、标准工时、几张没做完的生产单。全部是虚构的。
// 先运行过 demo-operations.mjs 才有物料清单和订单可以用。只新增,不改已有资料;不是演示系统,或者已经有工作中心,就拒绝运行。
//   node scripts/demo-planning.mjs http://127.0.0.1:3002 <演示账号共用的密码>
import { randomUUID as id } from 'node:crypto';

const [, , base, password] = process.argv;
if (!base || !password) throw new Error('用法: node scripts/demo-planning.mjs <网址> <密码>');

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
if ((await boss('GET', '/master/work-centers?pageSize=1')).total > 0) throw new Error('已经有工作中心,没有做任何改动');
const planner = await signIn('production');
const all = async (resource) => (await boss('GET', `/master/${resource}?pageSize=100`)).items;
const products = await all('products');
const P = Object.fromEntries(
  Object.entries({ tumbler: '不锈钢保温杯', body: '保温杯杯身', lid: '杯盖组件', giftset: '保温杯礼盒套装' }).map(([key, nameZh]) => {
    const found = products.find((p) => p.nameZh === nameZh);
    if (!found) throw new Error(`演示系统里找不到 ${nameZh}`);
    return [key, found];
  }),
);
const boms = {};
for (const [key, p] of Object.entries(P)) {
  const { items } = await boss('GET', `/boms?q=${encodeURIComponent(p.code)}&pageSize=20`);
  const active = items.find((b) => b.productId === p.id && b.status === 'ACTIVE');
  if (!active) throw new Error(`${p.nameZh} 没有使用中的物料清单`);
  boms[key] = await boss('GET', `/boms/${active.id}`);
}

// ── 工作中心和每小时成本 ──
const centers = {};
for (const [key, code, nameZh, nameEn, dailyHours, rest, hourlyRate, remark] of [
  ['press', 'WC-01', '拉伸成型组', 'Forming', '24', 'SUN', '42', '3 台油压机，每天一班'],
  ['vacuum', 'WC-02', '抽真空线', 'Vacuum line', '16', 'SUN', '55', '两班'],
  ['mould', 'WC-03', '注塑机', 'Injection moulding', '20', 'NONE', '38', '两班，不休息'],
  ['assembly', 'WC-04', '装配线', 'Assembly line', '32', 'SUN', '30', '4 个人'],
  ['packing', 'WC-05', '包装组', 'Packing', '24', 'WEEKEND', '28', '3 个人'],
]) {
  centers[key] = id();
  await planner('POST', '/master/work-centers', { id: centers[key], code, nameZh, nameEn, dailyHours, rest, remark });
  await boss('POST', `/production/rates/${centers[key]}`, { version: 0, hourlyRate });
}

// ── 生产日历:今年的元旦和春节(虚构的厂内安排) ──
const year = new Date().getFullYear();
for (const [date, kind, remark] of [
  [`${year}-01-01`, 'REST', '元旦'],
  ...(year === 2027 ? ['05', '06', '07', '08', '09', '10', '11'].map((d) => [`2027-02-${d}`, 'REST', '春节']) : []),
  ...(year === 2027 ? [['2027-01-31', 'WORK', '春节调休'], ['2027-02-14', 'WORK', '春节调休']] : []),
]) await planner('POST', '/master/calendar-days', { id: id(), date, kind, remark });

// ── 标准工时 ──
const MINUTES = {
  拉伸成型: ['press', '0.9', '90'], 抽真空: ['vacuum', '0.6', '30'], 注塑: ['mould', '0.45', '60'], 组装: ['assembly', '0.8', '20'], 包装: ['packing', '0.5', '10'],
};
for (const [key, bom] of Object.entries(boms)) {
  const operations = bom.operations.map((o) => {
    const [center, unitMinutes, setupMinutes] = MINUTES[o.name] ?? [];
    return { operationId: o.id, workCenterId: center ? centers[center] : null, unitMinutes: unitMinutes ?? null, setupMinutes: setupMinutes ?? '0', outsideDays: o.type === 'OUTSOURCED' ? 5 : null };
  });
  await planner('POST', `/production/times/${P[key].id}`, { version: 0, operations });
}

// ── 几张没做完的生产单 ──
async function open({ product, quantity, due, date = 0, priority = 0, draft }) {
  const plan = await planner('GET', `/production/orders/options/plan/${P[product].id}?quantity=${quantity}`);
  const mo = { id: id(), date: day(date), dueDate: day(due), productId: P[product].id, quantity: String(quantity), bomId: plan.bomId, materials: plan.materials, operations: plan.operations, salesLineId: null, remark: '做库存（模拟）' };
  let current = await planner('POST', '/production/orders', mo);
  if (priority) {
    const { version, operations } = await planner('GET', `/production/orders/${mo.id}/schedule`);
    await planner('POST', `/production/orders/${mo.id}/schedule`, { version, priority, operations });
  }
  if (!draft) current = await planner('POST', `/production/orders/${mo.id}/status`, { version: current.version, action: 'RELEASE' });
  return current;
}
const lids = await open({ product: 'lid', quantity: 5200, due: 9, date: -3 });
const bodies = await open({ product: 'body', quantity: 5200, due: 24 });
await open({ product: 'lid', quantity: 2400, due: 12, priority: 1 });
await open({ product: 'body', quantity: 2400, due: 16, priority: 1 });
await open({ product: 'tumbler', quantity: 2400, due: 26 });
await open({ product: 'giftset', quantity: 800, due: 30 });
await open({ product: 'tumbler', quantity: 5000, due: 45, draft: true });

// ── 报工:写了谁做的、用了几小时,报工汇总才看得到效率 ──
const report = (mo, operation, date, worker, quantity, scrap, hours) =>
  planner('POST', `/production/orders/${mo.id}/reports`, { id: id(), operationId: operation.id, kind: 'REPORT', date: day(date), quantity: String(quantity), scrap: String(scrap), worker, hours, remark: '' });
await report(lids, lids.operations[0], -2, '示例员工甲', 1180, 20, '9.5');
await report(lids, lids.operations[0], -1, '示例员工乙', 1060, 42, '10');
await report(lids, lids.operations[0], 0, '示例员工甲', 620, 8, '4.5');
await report(bodies, bodies.operations[0], 0, '示例员工丙', 480, 6, '8');

const plan = await planner('GET', '/production/schedule');
console.log('模拟数据已放入:', JSON.stringify({ 工作中心: plan.centers.length, 没做完的生产单: plan.orders.length, 赶不上交期: plan.orders.filter((o) => o.late > 0).length }));
