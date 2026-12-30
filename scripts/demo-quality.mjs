// 往已有模拟数据的演示系统里补上质量反馈:一个技术工程账号和 8 张虚构的反馈。只新增,不改已有资料。
// 不是演示系统,或者已经有质量反馈,就拒绝运行。
//   node scripts/demo-quality.mjs http://127.0.0.1:3002 <演示账号共用的密码>
import { randomUUID as id } from 'node:crypto';

const [, , base, password] = process.argv;
if (!base || !password) throw new Error('用法: node scripts/demo-quality.mjs <网址> <密码>');

async function request(cookie, method, path, body) {
  const res = await fetch(`${base}/api${path}`, {
    method,
    headers: { ...(cookie && { cookie }), ...(body && { 'content-type': 'application/json' }) },
    body: body && JSON.stringify(body),
  });
  const text = await res.text();
  if (!res.ok) throw new Error(`${method} ${path} → ${res.status} ${text}`);
  return { data: text ? JSON.parse(text) : null, cookie: res.headers.getSetCookie()[0]?.split(';')[0] };
}
async function signIn(username, secret = password) {
  const { cookie } = await request(null, 'POST', '/auth/login', { username, password: secret });
  return async (method, path, body) => (await request(cookie, method, path, body)).data;
}
const day = (offset) => new Date(Date.now() + offset * 86_400_000).toISOString().slice(0, 10);

const boss = await signIn('boss');
const sales = { sales1: await signIn('sales1'), sales2: await signIn('sales2') };
if (!(await boss('GET', '/company')).nameZh.includes('模拟数据')) throw new Error('这个网址不是演示系统');
if ((await boss('GET', '/quality/cases?pageSize=1&status=all')).total > 0) throw new Error('已经有质量反馈,没有做任何改动');

// 技术工程账号。上次中断过的话已经有了,直接用
const found = (await boss('GET', '/users')).find((u) => u.username === 'engineer');
const engineerId = found?.id ?? id();
if (!found) {
  const temporary = `temporary-${id()}`;
  const role = (await boss('GET', '/roles')).find((r) => r.code === 'ENGINEER');
  await boss('POST', '/users', {
    id: engineerId, username: 'engineer', name: '演示技术', roleIds: [role.id], email: 'engineer@example.com', password: temporary,
  });
  await (await signIn('engineer', temporary))('POST', '/auth/password', { currentPassword: temporary, newPassword: password });
}
const engineer = await signIn('engineer');

const { defectTypes } = await boss('GET', '/lookups');
const { items: customers } = await boss('GET', '/master/customers?pageSize=100');
const { items: products } = await boss('GET', '/master/products?pageSize=100');
const { items: orders } = await boss('GET', '/sales/orders?pageSize=100');

/** 按状态走到底。steps 里依次是 SUBMIT、REJECT、CLOSE */
async function feedback({ owner, date, customer, product, order, type, severity, title, description, request: wish, quantity, assign, due, solution, steps = [], note }) {
  const who = sales[owner];
  const customerId = customers.find((c) => c.name.startsWith(customer)).id;
  const orderId = order && orders.find((o) => o.customerName.startsWith(customer) && ['EFFECTIVE', 'DONE'].includes(o.status))?.id;
  if (order && !orderId) throw new Error(`找不到 ${customer} 的订单`);
  const created = await who('POST', '/quality/cases', {
    id: id(), date: day(date), customerId, contactName: 'Alex Example', orderId: orderId ?? null,
    productId: products.find((p) => p.nameZh === product).id, quantity, severity, title, description, customerRequest: wish,
    defectTypeId: defectTypes.find((t) => t.code === type).id,
    ...(assign && { assigneeId: engineerId, dueDate: day(due) }),
  });
  let { version } = created;
  if (solution) {
    const [causeType, rootCause, corrective, preventive] = solution;
    ({ version } = await engineer('PATCH', `/quality/cases/${created.id}/solution`, { version, causeType, rootCause, corrective, preventive }));
  }
  for (const action of steps) {
    ({ version } = await (action === 'SUBMIT' ? engineer : who)('POST', `/quality/cases/${created.id}/status`, {
      version, action, ...(action === 'REJECT' && { note }),
    }));
  }
}

const closed = ['SUBMIT', 'CLOSE'];
await feedback({ owner: 'sales2', date: -75, customer: 'Muster', product: '双层保温饭盒', type: 'DAMAGE', severity: 'MAJOR', title: '饭盒到货外壳破裂', description: '到货抽查 100 个，8 个外壳有裂纹。', quantity: '8', wish: '补发破损数量', assign: true, due: -68, steps: closed,
  solution: ['PACKING', '外箱内没有隔板，运输时互相碰撞', '每箱加纸隔板，破损的随下一批补发', '新包装先做跌落测试'] });
await feedback({ owner: 'sales1', date: -52, customer: 'Northwind', product: '不锈钢保温杯', type: 'FUNCTION', severity: 'CRITICAL', title: '保温杯倒置漏水', description: '倒置 5 分钟后，部分杯子从杯盖渗水。', quantity: '120', wish: '说明原因并换货', assign: true, due: -45, steps: closed,
  solution: ['MATERIAL', '密封圈硬度不够，压不紧', '换成硬度合格的密封圈并补发', '密封圈来料每批抽检 20 个'] });
await feedback({ owner: 'sales1', date: -33, customer: 'Siam', product: '纯棉毛巾', type: 'SHORTAGE', severity: 'MINOR', title: '毛巾少发 2 箱', description: '客户收货时少 2 箱，共 80 条。', quantity: '80', wish: '下一批补齐', assign: true, due: -26, steps: closed,
  solution: ['TRANSPORT', '装柜时漏装 2 箱', '下一批免费补发 80 条', '装柜清点后由两人签字'] });
await feedback({ owner: 'sales2', date: -12, customer: 'Voorbeeld', product: '不锈钢保温杯', order: true, type: 'APPEARANCE', severity: 'MINOR', title: '杯身喷涂有色差', description: '同一箱内深浅不一，客户附了对比说明。', quantity: '60', wish: '给出处理方案', assign: true, due: -5, steps: ['SUBMIT'],
  solution: ['SUBCONTRACT', '外加工喷涂换了批次，没有对色板', '色差品折价处理，后续重新喷涂', '每批先封样再量产'] });
await feedback({ owner: 'sales1', date: -10, customer: 'Northwind', product: '不锈钢保温杯', order: true, type: 'FUNCTION', severity: 'MAJOR', title: '保温时间达不到要求', description: '客户测试 6 小时后水温低于约定。', quantity: '30', wish: '重新测试并提供报告', assign: true, due: -3, steps: ['SUBMIT', 'REJECT'], note: '客户要求附上测试数据',
  solution: ['PRODUCTION', '抽真空时间不足', '不良品更换', '每班抽测保温性能'] });
await feedback({ owner: 'sales2', date: -4, customer: 'Muster', product: '不锈钢保温壶', order: true, type: 'DIMENSION', severity: 'MINOR', title: '壶盖旋合偏紧', description: '客户反映约一成壶盖较难旋开。', quantity: '96', wish: '确认是否正常', assign: true, due: 3 });
await feedback({ owner: 'sales1', date: -1, customer: 'Harbor', product: '不锈钢保温壶', type: 'PACKING', severity: 'MAJOR', title: '外箱条码扫不出来', description: '客户仓库扫描外箱条码失败，无法入库。', quantity: '40', wish: '尽快提供新标签文件' });
await feedback({ owner: 'sales2', date: 0, customer: 'Lion', product: '电热水壶', type: 'FUNCTION', severity: 'CRITICAL', title: '水壶烧开后不断电', description: '客户试用样品时发现 1 个不会自动断电。', quantity: '1', wish: '先暂停发货并查明原因' });

console.log('质量反馈已放入:', (await boss('GET', '/quality/cases?pageSize=1&status=all')).total);
