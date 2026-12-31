// 往已有模拟数据的演示系统里补上过去一年的采购、库存、生产、出货、收付款和退货,全部是虚构的。
// 只新增,不改已有资料;不是演示系统,或者已经有库存单据,就拒绝运行。
//   node scripts/demo-operations.mjs http://127.0.0.1:3002 <演示账号共用的密码>
import { randomUUID as id } from 'node:crypto';

const [, , base, password] = process.argv;
if (!base || !password) throw new Error('用法: node scripts/demo-operations.mjs <网址> <密码>');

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
const times = (a, b, digits = 2) => (Number(a) * Number(b)).toFixed(digits);

const boss = await signIn('boss');
if (!(await boss('GET', '/company')).nameZh.includes('模拟数据')) throw new Error('这个网址不是演示系统');
if ((await boss('GET', '/stock/documents?pageSize=1')).total > 0) throw new Error('已经有库存单据,没有做任何改动');
const as = { boss };
for (const name of ['sales1', 'sales2', 'finance', 'shipping', 'purchase', 'production', 'warehouse']) as[name] = await signIn(name);

const all = async (resource) => (await boss('GET', `/master/${resource}?pageSize=100`)).items;
const add = async (resource, value, who) => {
  const newId = id();
  await who('POST', `/master/${resource}`, { id: newId, ...value });
  return newId;
};
const pick = (list, field, value) => {
  const found = list.find((x) => x[field] === value);
  if (!found) throw new Error(`演示系统里找不到 ${value}`);
  return found;
};
const [products, customers, suppliers, locations, warehouses, banks] = await Promise.all(
  ['products', 'customers', 'suppliers', 'locations', 'warehouses', 'bank-accounts'].map(all),
);
const { paymentTerms, ports } = await boss('GET', '/lookups');
const term = (code) => pick(paymentTerms, 'code', code).id;
const P = Object.fromEntries(
  Object.entries({
    tumbler: '不锈钢保温杯', tumblerL: '不锈钢保温壶', lunchbox: '双层保温饭盒', kettle: '电热水壶', bag: '帆布购物袋', towel: '纯棉毛巾',
    giftset: '保温杯礼盒套装', body: '保温杯杯身', lid: '杯盖组件', sheet: '304 不锈钢板', pp: 'PP 塑料粒', ring: '硅胶密封圈', carton: '五层瓦楞纸箱', box: '彩盒',
  }).map(([key, nameZh]) => [key, pick(products, 'nameZh', nameZh)]),
);
const C = Object.fromEntries(
  Object.entries({
    north: 'Northwind Demo Imports Inc.', harbor: 'Harbor Sample Goods LLC', muster: 'Muster Haushalt GmbH', voorbeeld: 'Voorbeeld Trading B.V.',
    exemple: 'Exemple Maison SARL', sampleuk: 'Sample & Sons Ltd', siam: 'Siam Demo Trading Co., Ltd.', lion: 'Lion City Sample Pte. Ltd.',
  }).map(([key, name]) => [key, pick(customers, 'name', name)]),
);
const sellerOf = (key) => as[['north', 'harbor', 'sampleuk', 'siam'].includes(key) ? 'sales1' : 'sales2'];

const S = Object.fromEntries(
  Object.entries({ steel: '示例不锈钢材料行', plastic: '示例塑胶制品厂', carton: '示例纸箱包装厂', textile: '示例纺织厂', coating: '示例喷涂加工厂', printing: '示例印刷加工厂' })
    .map(([key, name]) => [key, pick(suppliers, 'name', name).id]),
);
const shelf = (warehouse, code) => locations.find((l) => l.code === code && l.warehouseId === pick(warehouses, 'nameZh', warehouse).id).id;
const [RAW, SEMI, GOODS, GOODS2] = [shelf('原料仓', 'A-01-01'), shelf('原料仓', 'B-01-01'), shelf('成品仓', 'A-01-01'), shelf('成品仓', 'B-01-02')];

// ── 以上只查找;要用的资料有一样找不到,就什么都不会写 ──
// 常备的辅料:填了安全库存,低于这个数量就列进缺料
await add('products', { type: 'PACKAGING', nameZh: '珍珠棉护角', nameEn: 'EPE corner protector', spec: '50 × 50 × 5 mm', unitCode: 'PCS', minStock: '5000' }, boss);
await add('products', { type: 'PACKAGING', nameZh: '封箱胶带', nameEn: 'Packing tape', spec: '60 mm × 100 m', unitCode: 'PCS', minStock: '200' }, boss);
for (const [key, name, nameEn] of [['cups', '示例杯壶制造厂', 'Sample Drinkware Factory'], ['appliance', '示例小家电厂', 'Sample Appliance Factory']]) {
  S[key] = suppliers.find((x) => x.name === name)?.id ?? await add('suppliers', {
    name, nameEn, isMaterial: true, isSubcontract: false, leadTimeDays: 20, country: 'CN', currencyCode: 'CNY', address: '示例市工业区',
    contacts: [{ id: id(), name: '示例联系人', title: '销售', email: `${key}@example.com`, phone: '000-0000' }],
  }, as.purchase);
}

// ── 过去一年的汇率,每月一次 ──
const RATE = { USD: 7.08, EUR: 8.2, GBP: 9.5, THB: 0.217 };
for (const [currencyCode, middle] of Object.entries(RATE)) {
  for (let month = 12; month >= 2; month--) {
    const drift = 1 + ((month * 7) % 5 - 2) * 0.004;
    await add('exchange-rates', { currencyCode, date: day(-month * 30 - 5), rate: (middle * drift).toFixed(4), remark: '模拟汇率' }, as.finance);
  }
}

// ── 各部门的动作 ──
/** 采购并收货。inspect 时先待检,仓库再判合格 */
async function buy({ date, supplier, lines, receive = date + 12, received, pay, inspect = false, submit = true, remark = '' }) {
  const poId = id();
  const terms = pick(suppliers.concat(await all('suppliers')), 'id', S[supplier]);
  await as.purchase('POST', '/purchase/orders', {
    id: poId, date: day(date), supplierId: terms.id, currencyCode: 'CNY', contactName: '示例联系人', paymentTermId: term('OA30'), deliveryDate: day(date + 14),
    deliverTo: '示例市示例区演示路 1 号', tolerancePercent: '3', remark,
    lines: lines.map(([p, quantity, unitPrice, salesLineId]) => ({ id: id(), productId: P[p].id, quantity: String(quantity), unitPrice, salesLineId: salesLineId ?? null })),
  });
  if (!submit) return poId;
  const { lines: rows } = await as.purchase('POST', `/purchase/orders/${poId}/status`, { version: 1, action: 'SUBMIT' });
  if (receive === null) return poId;
  const lots = rows.map((l, i) => {
    const [p, quantity] = lines[i];
    const product = P[p];
    const count = Math.round(quantity * (received ?? 1));
    const goods = product.type === 'FINISHED';
    return {
      lineId: l.id, locationId: goods ? (i % 2 ? GOODS2 : GOODS) : RAW, batchNo: product.trackBatch ? lot(p, receive) : '',
      ...(product.trackSerial ? { serials: Array.from({ length: count }, (_, n) => `KT${day(receive).replaceAll('-', '').slice(2)}${String(n + 1).padStart(4, '0')}`) } : { quantity: String(count) }),
    };
  });
  await as.warehouse('POST', `/purchase/receiving/${poId}/receive`, { id: id(), date: day(receive), remark: '送货单齐全（模拟）', inspect, lines: lots });
  if (pay) {
    const total = lines.reduce((sum, [, quantity, unitPrice]) => sum + Math.round(quantity * (received ?? 1)) * Number(unitPrice), 0);
    await as.finance('POST', '/finance/payments', { id: id(), date: day(receive + pay), supplierId: S[supplier], currencyCode: 'CNY', bankFee: '10', reference: `PAY-DEMO-${day(receive + pay)}`, lines: [{ purchaseOrderId: poId, amount: total.toFixed(2) }] });
  }
  return poId;
}
const lot = (p, date) => `${P[p].code.slice(-3)}-${day(date).slice(2).replaceAll('-', '')}`;

/** 订单:超过信用额度或低于最低利润率的由老板批准 */
async function sell(key, date, lines, deliver = 40) {
  const c = C[key];
  const who = sellerOf(key);
  const orderId = id();
  const { version } = await who('POST', '/sales/orders', {
    id: orderId, customerId: c.id, currencyCode: c.currencyCode, tradeTerm: 'FOB', paymentTermId: c.paymentTermId, destinationPortId: c.destinationPortId, loadingPortId: pick(ports, 'code', 'CNNGB').id,
    contactName: 'Alex Example', date: day(date), deliveryDate: day(date + deliver), shipTo: '1 Example Street, Sample Town', leadTime: '35 days after deposit', tolerancePercent: '5',
    bankAccountId: banks.find((b) => b.currencyCode === c.currencyCode)?.id ?? null, customerRef: `PO-DEMO-${day(date).slice(2, 7).replace('-', '')}`, remark: 'SAMPLE DATA',
    lines: lines.map(([p, quantity, unitPrice]) => ({ id: id(), productId: P[p].id, quantity: String(quantity), unitPrice })),
  });
  let order = await who('POST', `/sales/orders/${orderId}/status`, { version, action: 'SUBMIT' });
  if (order.status === 'PENDING') order = await boss('POST', `/sales/orders/${orderId}/status`, { version: order.version, action: 'APPROVE' });
  return order;
}
/** 建发货单。goods: [第几行, 数量, 仓位, 批次, 序列号] */
async function prepare(order, date, goods) {
  const draft = {
    id: id(), date: day(date), customerId: order.customerId, currencyCode: order.currencyCode, tradeTerm: order.tradeTerm, shipTo: order.shipTo,
    loadingPortId: order.loadingPortId, destinationPortId: order.destinationPortId, bankAccountId: order.bankAccountId, marks: 'SAMPLE\nMADE IN CHINA\nC/NO. 1-UP',
    lines: goods.map(([i, quantity]) => ({ id: id(), salesLineId: order.lines[i].id, quantity: String(quantity) })),
  };
  const { version } = await as.shipping('POST', '/shipments', draft);
  return as.shipping('POST', `/shipments/${draft.id}/status`, { version, action: 'READY' });
}
async function ship(order, date, goods, { freight, freightPaid = true, docs = true } = {}) {
  const s = await prepare(order, date, goods);
  await as.warehouse('POST', `/deliveries/${s.id}/ship`, {
    id: id(), date: day(date), remark: '',
    lines: goods.map(([, quantity, locationId, batchNo, serials], i) => ({ lineId: s.lines[i].id, locationId, batchNo: batchNo ?? '', ...(serials ? { serials } : { quantity: String(quantity) }) })),
  });
  const { version } = await as.shipping('GET', `/shipments/${s.id}`);
  const n = s.code.slice(-7).replace('-', '');
  await as.shipping('PATCH', `/shipments/${s.id}/logistics`, {
    version, forwarder: '示例货运代理', bookingNo: `BKG${n}`, vessel: 'SAMPLE STAR V.026W', containerNo: `DEMU${n}`, sealNo: `SL${n}`, blNo: docs ? `DEMOBL${n}` : '', customsNo: '',
    etd: day(date + 2), eta: day(date + 28), docsReleasedOn: docs ? day(Math.min(date + 6, 0)) : null,
  });
  if (freight) await spend(date + 3, 'FREIGHT', '示例货运代理', freight, { shipmentId: s.id }, freightPaid ? 20 : null);
  return as.shipping('GET', `/shipments/${s.id}`);
}
async function spend(date, type, payeeName, amount, target = {}, payAfter = 0) {
  const expenseId = id();
  const when = Math.min(date, 0);
  await as.finance('POST', '/finance/expenses', { id: expenseId, date: day(when), type, payeeName, currencyCode: 'CNY', amount, dueDate: day(when + 20), reference: `INV-DEMO-${day(when)}`, ...target });
  if (payAfter !== null) await as.finance('POST', '/finance/payments', { id: id(), date: day(Math.min(when + payAfter, 0)), payeeName: target.supplierId ? '' : payeeName, supplierId: target.supplierId ?? null, currencyCode: 'CNY', lines: [{ expenseId, amount }] });
}
async function collect(order, date, share) {
  const amount = times(order.total, share);
  await as.finance('POST', '/sales-receipts', { id: id(), documentId: order.id, date: day(Math.min(date, 0)), amount, bankFee: order.currencyCode === 'THB' ? '300' : '25', reference: `TT-DEMO-${day(date)}`, bankAccountId: order.bankAccountId });
}
const complete = async (order) => {
  const { version } = await boss('GET', `/sales/orders/${order.id}`);
  await boss('POST', `/sales/orders/${order.id}/status`, { version, action: 'COMPLETE' });
};

// ── 过去一年:接单、采购、收货、出货、收款 ──
// [几天前接单, 客户, [[产品, 数量, 原币单价, 人民币进价]], 供应商]
const HISTORY = [
  [-352, 'north', [['tumbler', 2400, '4.20', '21.8']], 'cups'],
  [-338, 'siam', [['towel', 1800, '96', '15.4']], 'textile'],
  [-322, 'muster', [['lunchbox', 600, '6.80', '39.5']], 'cups'],
  [-305, 'sampleuk', [['bag', 4000, '1.02', '6.3']], 'textile'],
  [-292, 'harbor', [['tumblerL', 1200, '6.30', '34.9']], 'cups'],
  [-276, 'north', [['tumbler', 3600, '4.20', '21.6']], 'cups'],
  [-262, 'voorbeeld', [['lunchbox', 720, '6.75', '39.2']], 'cups'],
  [-248, 'lion', [['kettle', 160, '11.60', '58.5']], 'appliance'],
  [-233, 'exemple', [['lunchbox', 480, '6.95', '39.0']], 'cups'],
  [-219, 'siam', [['towel', 2600, '97', '15.6']], 'textile'],
  [-204, 'north', [['tumbler', 4800, '4.25', '21.5']], 'cups'],
  [-191, 'muster', [['lunchbox', 960, '6.90', '39.0']], 'cups'],
  [-177, 'sampleuk', [['towel', 2400, '2.62', '15.6']], 'textile'],
  [-164, 'voorbeeld', [['tumbler', 2400, '4.05', '21.4']], 'cups'],
  [-150, 'harbor', [['tumblerL', 1440, '6.35', '35.2']], 'cups'],
  [-137, 'lion', [['kettle', 240, '11.50', '58.0']], 'appliance'],
  [-124, 'north', [['tumbler', 6000, '4.28', '21.3']], 'cups'],
  [-111, 'exemple', [['lunchbox', 840, '7.00', '39.1']], 'cups'],
  [-98, 'muster', [['tumblerL', 1200, '6.15', '34.6']], 'cups'],
  [-86, 'siam', [['towel', 3200, '98', '15.7']], 'textile'],
  [-75, 'voorbeeld', [['lunchbox', 1080, '6.85', '38.8']], 'cups'],
  [-64, 'north', [['tumbler', 4800, '4.30', '21.2']], 'cups'],
];
const shipped = [];
for (const [date, key, lines, supplier] of HISTORY) {
  const order = await sell(key, date, lines);
  await collect(order, date + 4, '0.3');
  const arrive = date + 20;
  await buy({ date: date + 3, supplier, receive: arrive, pay: 25, lines: lines.map(([p, quantity, , cost], i) => [p, quantity, cost, order.lines[i].id]) });
  const goods = lines.map(([p, quantity], i) => [
    i, quantity, i % 2 ? GOODS2 : GOODS, P[p].trackBatch ? lot(p, arrive) : '',
    P[p].trackSerial ? Array.from({ length: quantity }, (_, n) => `KT${day(arrive).replaceAll('-', '').slice(2)}${String(n + 1).padStart(4, '0')}`) : undefined,
  ]);
  const freight = times(order.total, RATE[order.currencyCode] * 0.028, 0);
  const s = await ship(order, date + 30, goods, { freight });
  await collect(order, date + 58, key === 'exemple' && date > -120 ? '0.4' : '0.7'); // 有一位客户的尾款没付清
  if (date < -70 && key !== 'exemple') await complete(order);
  shipped.push({ order, shipment: s, key });
}
// 每月的公司费用
for (let month = 11; month >= 0; month--) {
  await spend(-month * 30 - 3, 'OTHER', '示例物业公司', '6500', { remark: '仓库租金（模拟）' });
  await spend(-month * 30 - 8, 'EXPRESS', '示例快递公司', String(620 + ((month * 137) % 400)), { remark: '样品快递（模拟）' });
}
await spend(-40, 'TRAVEL', '示例旅行社', '18600', { remark: '参展差旅（模拟）' });
// 备过头的货:放了很久没动
await buy({ date: -210, supplier: 'cups', receive: -195, pay: 25, lines: [['giftset', 360, '31.5']] });
await buy({ date: -170, supplier: 'textile', receive: -155, pay: 25, lines: [['bag', 1500, '6.2']] });

// ── 客户退货:一张办完,一张等审批,一张等收货 ──
async function giveBack(key, date, quantity, credit, reason, remark, extra = {}) {
  const { shipment } = shipped.findLast((x) => x.key === key);
  const draft = { id: id(), date: day(date), shipmentId: shipment.id, goodsBack: true, replace: false, reason, remark, lines: [{ id: id(), shipmentLineId: shipment.lines[0].id, quantity: String(quantity), credit }], ...extra };
  return as.shipping('POST', '/customer-returns', draft);
}
const approve = (r) => as.finance('POST', `/customer-returns/${r.id}/status`, { version: r.version, action: 'APPROVE' });
const broken = await approve(await giveBack('muster', -38, 96, '590.40', '外箱受潮,96 个退回（模拟）', '96 pcs returned, cartons damaged by water'));
await as.warehouse('POST', `/return-receiving/${broken.id}/receive`, { id: id(), date: day(-20), remark: '', lines: [{ lineId: broken.lines[0].id, locationId: GOODS2, quantity: '96', batchNo: 'RT-MUSTER-1' }] });
await approve(await giveBack('voorbeeld', -6, 60, '411', '盒盖密封不严,60 个退回（模拟）', '60 pcs returned, lid does not seal'));
await giveBack('north', -1, 120, '129', '杯身划痕,客户愿意打折收下（模拟）', '25% discount on 120 scratched pcs', { goodsBack: false });

// ── 生产:一批保温杯从原料做到成品,已经出货 ──
async function make({ date, product: p, quantity, due, order, line, outside = 0, stop, batch }) {
  const plan = await as.production('GET', `/production/orders/options/plan/${P[p].id}?quantity=${quantity}`);
  const mo = { id: id(), date: day(date), dueDate: day(due), productId: P[p].id, quantity: String(quantity), bomId: plan.bomId, materials: plan.materials, operations: plan.operations, salesLineId: order?.lines[line].id ?? null };
  const { version } = await as.production('POST', '/production/orders', mo);
  const current = await as.production('POST', `/production/orders/${mo.id}/status`, { version, action: 'RELEASE' });
  if (stop === 'released') return current;
  // 按批次从库存里领
  const lines = [];
  for (const m of current.materials) {
    let need = Number(m.required);
    const balances = (await as.warehouse('GET', `/stock/products/${m.productId}`)).balances;
    for (const b of balances) {
      const take = Math.min(need, Number(b.quantity));
      if (take <= 0) continue;
      lines.push({ materialId: m.id, locationId: b.locationId, batchNo: b.batchNo, quantity: take.toFixed(4) });
      need = Number((need - take).toFixed(4));
    }
    if (need > 0) throw new Error(`${m.productCode} 库存不够领料,差 ${need}`);
  }
  await as.warehouse('POST', `/production/orders/${mo.id}/issue`, { id: id(), date: day(date + 1), lines });
  const report = (o, kind, at, done, scrap = '0') => as.production('POST', `/production/orders/${mo.id}/reports`, { id: id(), operationId: o.id, kind, date: day(at), quantity: String(done), scrap, worker: kind === 'REPORT' ? '一组' : '' });
  let at = date + 2;
  for (const [i, o] of current.operations.entries()) {
    if (o.type === 'OUTSOURCED') {
      await report(o, 'SEND', at, quantity);
      if (stop === 'outside') { await report(o, 'RECEIVE', Math.min(at + 2, 0), Math.round(quantity * 0.6)); return current; }
      await report(o, 'RECEIVE', at + 4, quantity);
      const fee = { coating: '1.5', printing: '0.3' }[outside];
      if (fee) await spend(at + 5, 'PROCESSING', '', times(quantity, fee), { operationId: o.id, supplierId: S[outside] }, 25);
      at += 5;
    } else await report(o, 'REPORT', (at += i ? 1 : 0), quantity);
  }
  await as.warehouse('POST', `/production/orders/${mo.id}/finish`, { id: id(), date: day(at + 1), lines: [{ locationId: P[p].type === 'SEMI' ? SEMI : GOODS, quantity: String(quantity), batchNo: P[p].trackBatch ? batch : '' }] });
  const { version: last } = await as.production('GET', `/production/orders/${mo.id}`);
  return as.production('POST', `/production/orders/${mo.id}/status`, { version: last, action: 'COMPLETE' });
}
await buy({ date: -62, supplier: 'steel', receive: -52, pay: 25, lines: [['sheet', 950, '38.5']] });
await buy({ date: -62, supplier: 'plastic', receive: -51, pay: 25, lines: [['pp', 120, '9.6'], ['ring', 2600, '0.12']] });
await buy({ date: -60, supplier: 'carton', receive: -51, pay: 25, lines: [['box', 2500, '0.85'], ['carton', 105, '4.2']] });
const own = await sell('north', -58, [['tumbler', 2400, '4.30']]);
await collect(own, -54, '0.3');
await make({ date: -50, product: 'body', quantity: 2400, due: -40, outside: 'coating', batch: `BODY-${day(-40).slice(2, 7)}` });
await make({ date: -50, product: 'lid', quantity: 2400, due: -44 });
await make({ date: -39, product: 'tumbler', quantity: 2400, due: -28, order: own, line: 0, outside: 'printing', batch: `TB-${day(-28).slice(2, 7)}` });
await ship(own, -24, [[0, 2400, GOODS, `TB-${day(-28).slice(2, 7)}`]], { freight: '2100', freightPaid: false });

// ── 现在手上的单:接着已有的订单做 ──
const { items: live } = await boss('GET', '/sales/orders?pageSize=100');
const find = async (key, p) => {
  for (const o of live.filter((x) => x.customerName === C[key].name && x.status === 'EFFECTIVE')) {
    const full = await boss('GET', `/sales/orders/${o.id}`);
    const line = full.lines.findIndex((l) => l.productId === P[p].id);
    if (line >= 0 && Number((await boss('GET', `/stock/orders/${o.id}`)).lines[line].shipped) === 0) return { order: full, line };
  }
  return null;
};
const [bags, boxes, flasks, cups] = [await find('north', 'bag'), await find('muster', 'lunchbox'), await find('muster', 'tumblerL'), await find('voorbeeld', 'tumbler')];
await buy({ date: -16, supplier: 'steel', receive: -9, inspect: false, lines: [['sheet', 1400, '39']] });
await buy({ date: -15, supplier: 'plastic', receive: -8, lines: [['pp', 180, '9.7'], ['ring', 4000, '0.12']] });
await buy({ date: -4, supplier: 'carton', receive: null, lines: [['box', 4000, '0.86'], ['carton', 160, '4.2']] });
if (bags) {
  const quantity = Number(bags.order.lines[bags.line].quantity);
  await collect(bags.order, -20, '0.3');
  await buy({ date: -22, supplier: 'textile', receive: -5, received: 0.6, lines: [['bag', quantity, '6.15', bags.order.lines[bags.line].id]] });
}
if (boxes) await buy({ date: -19, supplier: 'cups', receive: null, lines: [['lunchbox', Number(boxes.order.lines[boxes.line].quantity), '38.9', boxes.order.lines[boxes.line].id]], remark: '催交（模拟）' });
if (flasks) {
  const line = flasks.order.lines[flasks.line];
  await buy({ date: -18, supplier: 'cups', receive: -3, lines: [['tumblerL', Number(line.quantity), '34.7', line.id]] });
  await prepare(flasks.order, 2, [[flasks.line, line.quantity]]);
}
if (cups) {
  const { order, line } = cups;
  const quantity = Number(order.lines[line].quantity);
  await collect(order, -8, '0.3');
  await make({ date: -7, product: 'body', quantity, due: 3, stop: 'outside' });
  await make({ date: -7, product: 'lid', quantity, due: -1 });
  await make({ date: -2, product: 'tumbler', quantity, due: 12, order, line, stop: 'released' });
}
await buy({ date: 0, supplier: 'textile', submit: false, lines: [['towel', 3000, '15.5']] });
await buy({ date: -13, supplier: 'appliance', receive: -1, inspect: true, lines: [['kettle', 120, '57.8']] });

const count = async (path) => (await boss('GET', `${path}${path.includes('?') ? '&' : '?'}pageSize=1`)).total;
console.log('模拟数据已放入:', JSON.stringify({
  销售订单: await count('/sales/orders?status=all'),
  采购单: await count('/purchase/orders?status=all'),
  库存单据: await count('/stock/documents'),
  生产单: await count('/production/orders?status=all'),
  发货单: await count('/shipments?status=all'),
  退货单: await count('/customer-returns?status=all'),
}));
