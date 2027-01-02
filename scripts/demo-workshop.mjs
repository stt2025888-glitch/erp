// 往已有模拟数据的演示系统里补上验货、计件工资、付款申请、报销和涨价审批的例子。全部是虚构的。
// 先运行过 demo-operations.mjs 和 demo-planning.mjs。只新增,不改已有资料;不是演示系统,或者已经有验货记录,就拒绝运行。
//   node scripts/demo-workshop.mjs http://127.0.0.1:3002 <演示账号共用的密码>
import { randomUUID as id } from 'node:crypto';

const [, , base, password] = process.argv;
if (!base || !password) throw new Error('用法: node scripts/demo-workshop.mjs <网址> <密码>');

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
if ((await boss('GET', '/inspections?status=all')).total > 0) throw new Error('已经有验货记录,没有做任何改动');
const as = {};
for (const name of ['purchase', 'finance', 'engineer', 'sales1', 'sales2', 'shipping', 'warehouse']) as[name] = await signIn(name);
const done = {};

// ── 验货:来料、生产中、出货前。出货前的都合格,免得拦住发货 ──
const CHECKS = {
  INCOMING: ['外观', '尺寸', '材质报告', '包装和标签'],
  PROCESS: ['外观', '尺寸', '功能测试'],
  FINAL: ['外观', '功能测试', '跌落测试', '唛头和数量', '条码扫描'],
};
const inspect = async (kind, source, date, defects, result, conclusion = '', notes = {}) => {
  const row = { id: id() };
  await as.engineer('POST', '/inspections', {
    id: row.id, kind, sourceId: source.sourceId, productId: source.productId, batchNo: source.batchNo, lotQuantity: source.quantity === '0' ? '1000' : source.quantity, date: day(date), inspector: '示例质检员', place: kind === 'INCOMING' ? '本厂待检区' : '',
    level: 'II', aqlMajor: '2.5', aqlMinor: '4.0', checks: CHECKS[kind].map((name) => ({ name, result: notes[name] ? 'NG' : 'OK', note: notes[name] ?? '' })), defects, remark: '模拟数据',
  });
  if (!result) return;
  const { version } = await boss('GET', `/inspections/${row.id}`);
  await (result === 'ACCEPTED' ? boss : as.engineer)('POST', `/inspections/${row.id}/finish`, { version, result, conclusion });
};
const sources = async (kind) => (await boss('GET', `/inspections/options/sources?kind=${kind}`)).slice(0, 4);
// 只验不管批次的货:验不合格会把批次标成不能用,影响已有的例子
const incoming = (await boss('GET', '/inspections/options/sources?kind=INCOMING')).filter((s) => !s.batchNo).slice(0, 4);
const plans = [
  [-20, [{ name: '划伤', severity: 'MINOR', quantity: 2, note: '' }], 'PASS'],
  [-12, [{ name: '尺寸超差', severity: 'MAJOR', quantity: 14, note: '内径偏大 0.3 mm' }, { name: '划伤', severity: 'MINOR', quantity: 5, note: '' }], 'FAIL', '退回供应商返工', { 尺寸: '内径偏大 0.3 mm' }],
  [-5, [{ name: '色差', severity: 'MINOR', quantity: 16, note: '比色板浅' }], 'ACCEPTED', '色差轻微，客户同意放行，下批改善', { 外观: '比色板浅一点' }],
  [-1, [], null],
];
for (const [i, s] of incoming.entries()) await inspect('INCOMING', s, ...plans[i]);
for (const s of (await sources('PROCESS')).slice(0, 2)) await inspect('PROCESS', s, -2, [{ name: '毛刺', severity: 'MINOR', quantity: 1, note: '' }], 'PASS');
for (const s of (await sources('FINAL')).slice(0, 2)) await inspect('FINAL', s, -1, [{ name: '彩盒压痕', severity: 'MINOR', quantity: 3, note: '' }], 'PASS');
done.验货 = (await boss('GET', '/inspections?status=all')).total;

// ── 计件工资:定通用单价,上个月的工资单确认,这个月的留草稿 ──
const PRICES = { 拉伸成型: '0.42', 抽真空: '0.28', 注塑: '0.18', 组装: '0.55', 印标: '0.12', 包装: '0.3' };
const common = (await as.finance('GET', '/wages/rates?scope=common&pageSize=100')).items.filter((r) => r.unitRate === null);
if (common.length) await as.finance('POST', '/wages/rates', { rates: common.map((r) => ({ productId: null, operation: r.operation, unitRate: PRICES[r.operation] ?? '0.25', version: 0 })) });
const first = day(0).slice(0, 7) + '-01';
const before = new Date(Date.parse(first) - 86_400_000).toISOString().slice(0, 10);
const sheet = async (from, to, adjustments, remark) => {
  const row = { id: id(), from, to, adjustments, remark };
  await as.finance('POST', '/wages', row);
  return as.finance('GET', `/wages/${row.id}`);
};
const last = await sheet(before.slice(0, 7) + '-01', before, [{ worker: '示例员工甲', amount: '200', reason: '全勤奖' }, { worker: '一组', amount: '-50', reason: '工具遗失' }], '模拟数据');
if (last.people.some((p) => p.items.length)) await as.finance('POST', `/wages/${last.id}/confirm`, { version: last.version, total: last.total });
await sheet(first, day(0), [], '模拟数据，还没到月底');
done.工资单 = (await boss('GET', '/wages')).total;

// ── 付款申请:一张等批准,一张批准了等付款,一张没批准 ──
const targets = await as.purchase('GET', '/finance/requests/targets');
const actions = [null, 'APPROVE', 'REJECT'];
for (const [i, x] of targets.filter((x) => x.supplierId).slice(0, 3).entries()) {
  const row = { id: id(), date: day(-i), payBy: day(7), remark: ['货已收齐，请本周付', '月结到期', ''][i], lines: [{ targetId: x.id, amount: x.suggested }] };
  const { version } = await as.purchase('POST', '/finance/requests', row);
  if (actions[i]) await boss('POST', `/finance/requests/${row.id}/status`, { version, action: actions[i], reason: actions[i] === 'REJECT' ? '等质检报告出来再申请' : '' });
}
done.付款申请 = (await boss('GET', '/finance/requests?status=all')).total;

// ── 报销:等批准、批准了等付款、被退回 ──
const claim = async (who, date, lines, steps, reason = '') => {
  const row = { id: id(), date: day(date), currencyCode: 'CNY', payeeAccount: '示例银行 6222 0000 0000', remark: '模拟数据', lines: lines.map(([offset, type, description, amount]) => ({ id: id(), date: day(date + offset), type, description, amount, orderId: null })) };
  let { version } = await as[who]('POST', '/finance/claims', row);
  for (const action of steps) ({ version } = await (action === 'SUBMIT' ? as[who] : boss)('POST', `/finance/claims/${row.id}/status`, { version, action, reason: action === 'REJECT' ? reason : '', date: day(0) }));
};
await claim('sales1', -1, [[-3, 'TRAVEL', '拜访客户高铁票', '553'], [-2, 'ENTERTAIN', '客户 3 人晚餐', '468'], [-2, 'TRANSPORT', '打车去工厂', '86.5']], ['SUBMIT']);
await claim('shipping', -4, [[0, 'EXPRESS', '寄正本提单', '180'], [0, 'OFFICE', '打印纸和文件夹', '96.8']], ['SUBMIT', 'APPROVE']);
await claim('sales2', -6, [[0, 'TELECOM', '出差期间国际漫游', '128']], ['SUBMIT', 'REJECT'], '请补上话费账单');
done.报销单 = (await boss('GET', '/finance/claims?status=all')).total;

// ── 比上次买价贵超过 5% 要审批。已经设过的不动 ──
const setting = await boss('GET', '/purchase/settings');
if (setting.priceRiseLimit === null) await boss('PATCH', '/purchase/settings', { ...setting, priceRiseLimit: '5' });
console.log('模拟数据已放入:', JSON.stringify(done));
