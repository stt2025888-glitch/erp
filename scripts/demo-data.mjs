// 往一个全新的空系统里放一套虚构资料,供试用。全部走正式接口,所以校验、权限和操作记录都和真实操作一样。
// 只能用在还没有首次设置过的系统上;已经在用的系统会直接拒绝,不会混进真实资料。
//   node scripts/demo-data.mjs http://127.0.0.1:3002 <所有演示账号共用的密码>
import { randomUUID as id } from 'node:crypto';

const [, , base, password] = process.argv;
if (!base || !password) {
  console.error('用法: node scripts/demo-data.mjs <网址> <密码>');
  process.exit(1);
}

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
/** 用某个账号操作 */
async function signIn(username, secret = password) {
  const { cookie } = await request(null, 'POST', '/auth/login', { username, password: secret });
  return async (method, path, body) => (await request(cookie, method, path, body)).data;
}
const day = (offset) => new Date(Date.now() + offset * 86_400_000).toISOString().slice(0, 10);

const setup = (await request(null, 'GET', '/setup')).data;
if (!setup.needed) {
  console.error('这个系统已经在使用,不能放入模拟数据。');
  process.exit(1);
}
await request(null, 'POST', '/setup', {
  companyNameZh: '演示外贸公司（模拟数据）',
  baseCurrencyCode: 'CNY',
  username: 'boss',
  name: '演示老板',
  password,
});
const boss = await signIn('boss');
const company = await boss('GET', '/company');
await boss('PATCH', '/company', {
  version: company.version,
  nameZh: company.nameZh,
  nameEn: 'Demo Trading Co., Ltd. (SAMPLE DATA)',
  addressZh: '示例市示例区演示路 1 号',
  addressEn: 'No. 1 Demo Road, Sample District, Sample City, China',
  phone: '+86 000 0000 0000',
  email: 'info@example.com',
  taxNo: 'DEMO-000000',
  baseCurrencyCode: 'CNY',
});

const add = async (resource, value, as = boss) => {
  const recordId = id();
  await as('POST', `/master/${resource}`, { id: recordId, ...value });
  return recordId;
};

// ── 部门和账号 ──
const department = {};
for (const [code, nameZh, nameEn] of [
  ['SALES', '业务部', 'Sales'],
  ['SUPPLY', '采购生产部', 'Supply and production'],
  ['OFFICE', '财务单证部', 'Finance and documents'],
]) {
  department[code] = await add('departments', { code, nameZh, nameEn });
}
const roles = await boss('GET', '/roles');
const role = (code) => roles.find((r) => r.code === code);
const leaderRole = id();
await boss('POST', '/roles', {
  id: leaderRole,
  code: 'SALES-LEAD',
  nameZh: '业务主管',
  nameEn: 'Sales lead',
  description: '能看本部门同事的客户、报价和订单',
  permissions: [...role('SALES').permissions, 'customer.viewDept'],
});
const user = {};
const as = { boss };
for (const [username, name, roleId, dept] of [
  ['lead', '业务主管', leaderRole, 'SALES'],
  ['sales1', '业务员甲', role('SALES').id, 'SALES'],
  ['sales2', '业务员乙', role('SALES').id, 'SALES'],
  ['finance', '演示财务', role('FINANCE').id, 'OFFICE'],
  ['shipping', '演示单证', role('SHIPPING').id, 'OFFICE'],
  ['purchase', '演示采购', role('PURCHASE').id, 'SUPPLY'],
  ['production', '演示生产', role('PRODUCTION').id, 'SUPPLY'],
  ['warehouse', '演示仓库', role('WAREHOUSE').id, 'SUPPLY'],
]) {
  user[username] = id();
  const temporary = `temporary-${id()}`;
  await boss('POST', '/users', {
    id: user[username],
    username,
    name,
    roleIds: [roleId],
    departmentId: department[dept],
    email: `${username}@example.com`,
    password: temporary,
  });
  // 首次登录必须改密码,这里先改好,试用时直接能进
  await (await signIn(username, temporary))('POST', '/auth/password', { currentPassword: temporary, newPassword: password });
  as[username] = await signIn(username);
}

// ── 汇率(虚构)、仓库、收款账户 ──
for (const [currencyCode, ...rates] of [
  ['USD', '7.05', '7.08', '7.10'],
  ['EUR', '8.26', '8.20', '8.22'],
  ['GBP', '9.45', '9.51', '9.48'],
  ['THB', '0.2150', '0.2180', '0.2200'],
]) {
  for (const [i, rate] of rates.entries()) {
    await add('exchange-rates', { currencyCode, date: day([-60, -14, -1][i]), rate, remark: '模拟汇率' }, as.finance);
  }
}
for (const [code, nameZh, nameEn, zones] of [
  ['WH1', '原料仓', 'Material warehouse', ['A', 'B']],
  ['WH2', '成品仓', 'Finished goods warehouse', ['A', 'B', 'C']],
]) {
  const warehouseId = await add('warehouses', { code, nameZh, nameEn, address: '示例市示例区演示路 1 号' }, as.warehouse);
  for (const zone of zones) {
    for (const n of ['01', '02', '03']) await add('locations', { warehouseId, code: `${zone}-01-${n}`, zone }, as.warehouse);
  }
}
const bank = {};
for (const currencyCode of ['USD', 'EUR']) {
  bank[currencyCode] = await add('bank-accounts', {
    code: `BANK-${currencyCode}`,
    currencyCode,
    accountName: 'Demo Trading Co., Ltd. (SAMPLE DATA)',
    accountNo: `0000-0000-${currencyCode}`,
    bankName: 'Sample Bank, Demo Branch',
    bankAddress: 'No. 2 Demo Road, Sample City, China',
    swift: 'DEMOXXXX',
  });
}

// ── 供应商 ──
const supplier = {};
for (const [key, name, nameEn, isMaterial, isSubcontract, leadTimeDays] of [
  ['steel', '示例不锈钢材料行', 'Sample Steel Supply', true, false, 10],
  ['plastic', '示例塑胶制品厂', 'Sample Plastics Factory', true, false, 12],
  ['carton', '示例纸箱包装厂', 'Sample Packaging', true, false, 5],
  ['textile', '示例纺织厂', 'Sample Textile Mill', true, false, 20],
  ['coating', '示例喷涂加工厂', 'Sample Coating Works', false, true, 7],
  ['printing', '示例印刷加工厂', 'Sample Printing Works', true, true, 6],
]) {
  supplier[key] = await add(
    'suppliers',
    {
      name, nameEn, isMaterial, isSubcontract, leadTimeDays,
      country: 'CN', currencyCode: 'CNY', address: '示例市工业区',
      contacts: [{ id: id(), name: '示例联系人', title: '销售', email: `${key}@example.com`, phone: '000-0000' }],
    },
    as.purchase,
  );
}

// ── 产品:[类型, 中文名, 英文名, 规格, 英文规格, 单位, 海关编码, 每箱数量, 参考成本, 批次, 序列号] ──
const product = {};
for (const [key, type, nameZh, nameEn, spec, specEn, unitCode, hsCode, qtyPerCarton, cost, trackBatch, trackSerial] of [
  ['tumbler', 'FINISHED', '不锈钢保温杯', 'Stainless steel tumbler', '500 ml 磨砂黑', '500 ml, matte black', 'PCS', '9617001100', '24', '21.5', true, false],
  ['tumblerL', 'FINISHED', '不锈钢保温壶', 'Stainless steel vacuum flask', '1000 ml 银色', '1000 ml, silver', 'PCS', '9617001100', '12', '34.8', true, false],
  ['lunchbox', 'FINISHED', '双层保温饭盒', 'Two-tier insulated lunch box', '1.4 L 米白', '1.4 L, off-white', 'PCS', '9617001900', '12', '39', true, false],
  ['kettle', 'FINISHED', '电热水壶', 'Electric kettle', '1.7 L 220V', '1.7 L, 220V', 'PCS', '8516799000', '8', '58', true, true],
  ['bag', 'FINISHED', '帆布购物袋', 'Canvas tote bag', '38×42 cm 本白', '38×42 cm, natural', 'PCS', '4202220000', '100', '6.2', false, false],
  ['towel', 'FINISHED', '纯棉毛巾', 'Cotton towel', '70×140 cm 450 g', '70×140 cm, 450 g', 'PCS', '6302600000', '40', '15.6', false, false],
  ['giftset', 'FINISHED', '保温杯礼盒套装', 'Tumbler gift set', '1 杯 + 2 杯盖', '1 tumbler + 2 lids', 'SET', '9617001100', '12', '32', true, false],
  ['body', 'SEMI', '保温杯杯身', 'Tumbler body', '500 ml 已喷涂', '500 ml, coated', 'PCS', '', null, null, true, false],
  ['lid', 'SEMI', '杯盖组件', 'Lid assembly', '52 mm', '52 mm', 'PCS', '', null, null, false, false],
  ['sheet', 'MATERIAL', '304 不锈钢板', 'Stainless steel sheet 304', '0.5 mm', '0.5 mm', 'KG', '7219350000', null, null, true, false],
  ['pp', 'MATERIAL', 'PP 塑料粒', 'PP resin', '食品级', 'Food grade', 'KG', '3902100000', null, null, true, false],
  ['ring', 'MATERIAL', '硅胶密封圈', 'Silicone ring', '52 mm', '52 mm', 'PCS', '4016931000', null, null, false, false],
  ['canvas', 'MATERIAL', '帆布', 'Canvas fabric', '12 安 幅宽 150 cm', '12 oz, 150 cm wide', 'M', '5209110000', null, null, false, false],
  ['carton', 'PACKAGING', '五层瓦楞纸箱', '5-ply carton', '42×30×28 cm', '42×30×28 cm', 'PCS', '4819100000', null, null, false, false],
  ['box', 'PACKAGING', '彩盒', 'Colour box', '8×8×24 cm', '8×8×24 cm', 'PCS', '4819200000', null, null, false, false],
]) {
  product[key] = await add(
    'products',
    {
      type, nameZh, nameEn, spec, specEn, unitCode, hsCode, trackBatch, trackSerial, qtyPerCarton,
      ...(qtyPerCarton && { cartonGrossWeight: '10.5', cartonNetWeight: '9.2', cartonVolume: '0.0353' }),
    },
    as.purchase,
  );
  if (cost) await as.finance('PATCH', `/sales-costs/${product[key]}`, { version: 0, cost });
}
await as.finance('PATCH', '/sales-costs/setting', { version: 1, minMarginPercent: '15' });

// ── 物料清单 ──
async function bom(key, outputQty, operations, lines, { active = true, fees } = {}) {
  const bomId = id();
  const steps = operations.map(([name, by]) => ({ id: id(), name, type: by ? 'OUTSOURCED' : 'INHOUSE', supplierId: by ? supplier[by] : null }));
  await as.production('POST', '/boms', {
    id: bomId,
    productId: product[key],
    outputQty,
    operations: steps,
    lines: lines.map(([material, quantity, scrapPercent, step]) => ({
      id: id(), productId: product[material], quantity, scrapPercent, operationId: steps[step]?.id ?? null,
    })),
  });
  if (fees) {
    await boss('POST', `/boms/${bomId}/fees`, {
      version: 1,
      fees: steps.map((s, i) => ({ id: s.id, unitFee: fees[i], currencyCode: 'CNY' })),
    });
  }
  if (active) {
    const { version } = await as.production('GET', `/boms/${bomId}`);
    await as.production('POST', `/boms/${bomId}/status`, { version, action: 'ACTIVATE' });
  }
}
await bom('body', '1', [['拉伸成型'], ['抽真空'], ['喷涂', 'coating']], [['sheet', '0.35', '3', 0]], { fees: ['1.2', '0.8', '1.5'] });
await bom('lid', '1', [['注塑']], [['pp', '0.045', '2', 0], ['ring', '1', '1', 0]], { fees: ['0.6'] });
await bom('tumbler', '24', [['组装'], ['印标', 'printing'], ['包装']], [
  ['body', '24', '0', 0], ['lid', '24', '0', 0], ['box', '24', '1', 2], ['carton', '1', '0', 2],
], { fees: ['0.5', '0.3', '0.4'] });
await bom('giftset', '12', [['组装'], ['包装']], [['body', '12', '0', 0], ['lid', '24', '0', 0], ['box', '12', '2', 1], ['carton', '1', '0', 1]]);
await bom('bag', '1', [['裁剪'], ['车缝']], [['canvas', '0.45', '5', 0]], { active: false });

// ── 客户 ──
const { ports, paymentTerms } = await boss('GET', '/lookups');
const byCode = (list, code) => list.find((x) => x.code === code).id;
const customer = {};
for (const [key, name, country, currencyCode, term, port, owner, creditLimit] of [
  ['north', 'Northwind Demo Imports Inc.', 'US', 'USD', 'TT30-BL', 'USLAX', 'sales1', '60000'],
  ['harbor', 'Harbor Sample Goods LLC', 'US', 'USD', 'OA30', 'USNYC', 'sales1', '20000'],
  ['muster', 'Muster Haushalt GmbH', 'DE', 'EUR', 'OA30', 'DEHAM', 'sales2', '50000'],
  ['voorbeeld', 'Voorbeeld Trading B.V.', 'NL', 'EUR', 'TT30-BL', 'NLRTM', 'sales2', null],
  ['exemple', 'Exemple Maison SARL', 'FR', 'EUR', 'OA60', 'BEANR', 'sales2', '30000'],
  ['sampleuk', 'Sample & Sons Ltd', 'GB', 'GBP', 'TT30-SHIP', 'GBFXT', 'sales1', null],
  ['siam', 'Siam Demo Trading Co., Ltd.', 'TH', 'THB', 'TT30-SHIP', 'THLCH', 'sales1', '800000'],
  ['lion', 'Lion City Sample Pte. Ltd.', 'SG', 'USD', 'TT100', 'SGSIN', 'sales2', null],
]) {
  customer[key] = {
    owner,
    currencyCode,
    tradeTerm: 'FOB',
    paymentTermId: byCode(paymentTerms, term),
    destinationPortId: byCode(ports, port),
    contactName: 'Alex Example',
  };
  customer[key].customerId = await add('customers', {
    name, country, currencyCode, tradeTerm: 'FOB', ownerId: user[owner],
    paymentTermId: customer[key].paymentTermId,
    destinationPortId: customer[key].destinationPortId,
    contacts: [{ id: id(), name: 'Alex Example', title: 'Buyer', email: `${key}@example.com`, phone: '+00 000 0000' }],
    addresses: [{ id: id(), label: 'Main warehouse', consignee: name, address: '1 Example Street, Sample Town' }],
  }, as[owner]);
  if (creditLimit) {
    const { version, ...rest } = await as.finance('GET', `/master/customers/${customer[key].customerId}`);
    await as.finance('PATCH', `/master/customers/${customer[key].customerId}`, { ...rest, creditLimit, version });
  }
}

// ── 报价单和订单 ──
const content = (kind, key, date, lines, more) => {
  const { owner, ...terms } = customer[key];
  return {
    ...terms,
    date: day(date),
    shipTo: '1 Example Street, Sample Town',
    loadingPortId: byCode(ports, 'CNNGB'),
    leadTime: '30 days after deposit',
    remark: 'SAMPLE DATA - NOT A REAL OFFER',
    ...(kind === 'quotations'
      ? { validUntil: day(date + 45) }
      : { deliveryDate: day(date + 40), tolerancePercent: '5', bankAccountId: bank[terms.currencyCode] ?? null }),
    lines: lines.map(([p, quantity, unitPrice]) => ({ id: id(), productId: product[p], quantity, unitPrice })),
    ...more,
  };
};
const act = async (who, kind, documentId, action, note) => {
  const { version } = await who('GET', `/sales/${kind}/${documentId}`);
  return who('POST', `/sales/${kind}/${documentId}/status`, { version, action, ...(note && { note }) });
};
async function document(kind, key, date, lines, { submit = true, expect, ...more } = {}) {
  const who = as[customer[key].owner];
  const documentId = id();
  await who('POST', `/sales/${kind}`, { id: documentId, ...content(kind, key, date, lines, more) });
  if (submit) await act(who, kind, documentId, 'SUBMIT');
  const { status, code } = await who('GET', `/sales/${kind}/${documentId}`);
  const wanted = expect ?? (submit ? 'EFFECTIVE' : 'DRAFT');
  if (status !== wanted) throw new Error(`${code}: 状态是 ${status},应该是 ${wanted}`);
  return { id: documentId, who };
}
async function convert(quotation, date, deliveryDate) {
  const orderId = id();
  await quotation.who('POST', `/sales/quotations/${quotation.id}/order`, { id: orderId, date: day(date) });
  const draft = await quotation.who('GET', `/sales/orders/${orderId}`);
  await quotation.who('PATCH', `/sales/orders/${orderId}`, {
    ...draft, deliveryDate: day(deliveryDate), bankAccountId: bank[draft.currencyCode] ?? null,
  });
  await act(quotation.who, 'orders', orderId, 'SUBMIT');
  return { id: orderId, who: quotation.who };
}

const q1 = await document('quotations', 'north', -30, [['tumbler', '4800', '4.25'], ['bag', '3000', '1.35']], { customerRef: 'RFQ-DEMO-101' });
const q2 = await document('quotations', 'muster', -24, [['lunchbox', '1200', '6.9'], ['tumblerL', '960', '6.2']]);
const q3 = await document('quotations', 'siam', -18, [['towel', '2000', '98']]);
await document('quotations', 'voorbeeld', -9, [['giftset', '1500', '5.6']], { charges: [{ id: id(), name: 'Printing plate', amount: '150' }] });
await document('quotations', 'lion', -6, [['kettle', '800', '11.5']], { discount: '200' });
await document('quotations', 'sampleuk', -3, [['towel', '3000', '2.6'], ['bag', '5000', '0.95']], { submit: false });
await document('quotations', 'harbor', -2, [['tumbler', '2400', '3.2']], { expect: 'PENDING' }); // 低于最低利润率
await document('quotations', 'exemple', -1, [['lunchbox', '600', '7.1'], ['bag', '20', '0']], { expect: 'PENDING' }); // 免费样品
const rejected = await document('quotations', 'north', -4, [['tumblerL', '1000', '5']], { expect: 'PENDING' });
await act(boss, 'quotations', rejected.id, 'REJECT', '价格太低,请重新报价');

const o1 = await convert(q1, -25, 15);
await convert(q2, -20, 20);
const o3 = await convert(q3, -15, -2);
await act(o3.who, 'orders', o3.id, 'COMPLETE');
await document('orders', 'voorbeeld', -12, [['tumbler', '3600', '4.1']], { customerRef: 'PO-DEMO-2201' });
await document('orders', 'harbor', -5, [['tumblerL', '4800', '6.4']], { expect: 'PENDING' }); // 超过信用额度
const wrong = await document('orders', 'lion', -8, [['bag', '10000', '1.2']]);
await act(wrong.who, 'orders', wrong.id, 'VOID', '客户取消（模拟）');
await document('orders', 'siam', -1, [['tumbler', '1200', '135']], { submit: false });
// 一次已经生效的变更,看得到第 1 版和第 2 版
const current = await o1.who('GET', `/sales/orders/${o1.id}`);
await o1.who('POST', `/sales/orders/${o1.id}/change`, {
  ...current,
  id: id(),
  reason: '客户增加保温杯数量（模拟）',
  lines: current.lines.map((l, i) => (i === 0 ? { ...l, quantity: '6000' } : l)),
});

const summary = {};
for (const path of ['master/customers', 'master/suppliers', 'master/products', 'boms', 'sales/quotations', 'sales/orders']) {
  summary[path] = (await boss('GET', `/${path}?pageSize=1${path.startsWith('sales') ? '&status=all' : ''}`)).total;
}
console.log('模拟数据已放入:', JSON.stringify(summary));
