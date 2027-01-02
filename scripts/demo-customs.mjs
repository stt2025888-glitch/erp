// 往已有模拟数据的演示系统里补上订舱、报关单、单证、进项发票和出口退税的例子。全部是虚构的,退税率也是随便填的。
// 先运行过 demo-operations.mjs 才有发货单和采购单可以用。只新增,不改已有资料;不是演示系统,或者已经有报关单或退税率,就拒绝运行。
//   node scripts/demo-customs.mjs http://127.0.0.1:3002 <演示账号共用的密码>
import { randomUUID as id } from 'node:crypto';

const [, , base, password] = process.argv;
if (!base || !password) throw new Error('用法: node scripts/demo-customs.mjs <网址> <密码>');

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

const boss = await signIn('boss');
if (!(await boss('GET', '/company')).nameZh.includes('模拟数据')) throw new Error('这个网址不是演示系统');
if ((await boss('GET', '/declarations?status=all&pageSize=1')).total > 0 || (await boss('GET', '/master/refund-rates?active=all')).total > 0) throw new Error('已经有报关单或退税率,没有做任何改动');
const [clerk, finance] = [await signIn('shipping'), await signIn('finance')];

const pages = async (path) => {
  const rows = [];
  for (let page = 1; ; page++) {
    const { items, total } = await boss('GET', `${path}${path.includes('?') ? '&' : '?'}pageSize=100&page=${page}`);
    rows.push(...items);
    if (!items.length || rows.length >= total) return rows;
  }
};
const shipments = [];
for (const s of await pages('/shipments')) if (['READY', 'SHIPPED'].includes(s.status)) shipments.push(await boss('GET', `/shipments/${s.id}`));
if (!shipments.some((s) => s.status === 'SHIPPED')) throw new Error('没有已经出货的发货单,请先运行 demo-operations.mjs');
shipments.sort((a, b) => a.date.localeCompare(b.date));
const suppliers = await pages('/master/suppliers');

// ── 退税率:只放卖过的产品,数字是虚构的 ──
const products = await pages('/master/products?active=all');
const sold = new Set(shipments.flatMap((s) => s.lines.map((l) => l.productId)));
const codes = new Map(products.filter((p) => sold.has(p.id) && p.hsCode).map((p) => [p.hsCode.slice(0, 8), p]));
for (const [hsCode, p] of codes) {
  await finance('POST', '/master/refund-rates', {
    id: id(), hsCode, nameZh: p.nameZh, vatRate: '13', refundRate: '13', effectiveFrom: '2026-01-01', unit1: '个', unit2: '千克', elements: '品牌类型；出口享惠情况；材质；用途',
    basis: '模拟数据，不是官方税率', remark: '',
  });
}

// ── 货代 ──
const forwarder = async (name, nameEn) =>
  suppliers.find((s) => s.name === name)?.id ??
  (await (async () => {
    const supplierId = id();
    await boss('POST', '/master/suppliers', { id: supplierId, name, nameEn, isMaterial: true, isSubcontract: false, country: 'CN', currencyCode: 'CNY', address: '示例市港口路 8 号', contacts: [] });
    return supplierId;
  })());
const [near, far] = [await forwarder('示例货运代理', 'Sample Freight Forwarding'), await forwarder('示例国际物流', 'Sample Global Logistics')];

// ── 订舱 ──
const act = (who, path, row, action, rest = {}) => who('POST', `${path}/${row.id}/action`, { version: row.version, action, ...rest });
async function book(s, { chosen = true, cutoffs } = {}) {
  const expenses = s.status === 'SHIPPED' ? (await boss('GET', `/finance/expenses?q=${s.code}&pageSize=20`)).items.filter((e) => e.type === 'FREIGHT') : [];
  const freight = Math.round(Number(expenses[0]?.amount ?? 2600) * 0.96);
  const quote = (supplierId, name, carrier, amount, transitDays, pickThis) => ({
    id: id(), supplierId, name, carrier, transitDays, validUntil: day(20, s.date), chosen: pickThis,
    fees: [{ id: id(), type: 'FREIGHT', name: '本地港杂和拖车', currencyCode: 'CNY', amount: String(amount) }, { id: id(), type: 'CUSTOMS', name: '报关费', currencyCode: 'CNY', amount: '180' }],
  });
  const row = await clerk('POST', '/bookings', {
    id: id(), shipmentId: s.id, mode: 'FCL', containers: [{ type: '20GP', count: 1 }], freightTerm: 'COLLECT', blType: 'TELEX', supplierId: chosen ? near : null, forwarder: s.forwarder || (chosen ? '示例货运代理' : ''),
    carrier: 'SAMPLE LINE', bookingNo: s.bookingNo, vessel: s.vessel, containerNo: s.containerNo, sealNo: s.sealNo, blNo: s.blNo, etd: s.etd, eta: s.eta, ...cutoffs,
    quotes: [quote(near, '示例货运代理', 'SAMPLE LINE', freight, 28, chosen), quote(far, '示例国际物流', 'DEMO OCEAN', Math.round(freight * 1.12), 24, false)],
  });
  return chosen ? act(clerk, '/bookings', row, 'BOOK', { on: day(-6, s.status === 'SHIPPED' ? s.date : day(4)) }) : row;
}

// ── 报关单 ──
let serial = 0;
async function declare(s, { release = true } = {}) {
  const start = await clerk('GET', `/declarations/start/${s.id}`);
  const row = await clerk('POST', '/declarations', {
    id: id(), shipmentId: s.id, broker: '示例报关行', tradeMode: start.tradeMode, tradeTerm: start.tradeTerm, exitPort: start.exitPort, packageKind: '纸箱', freight: '', insurance: '',
    lines: start.lines.map((l) => ({
      id: id(), shipmentLineId: l.shipmentLineId, hsCode: l.hsCode, nameZh: l.nameZh, elements: l.elements || '品牌类型：无品牌；出口享惠情况：不享惠；用途：日用', quantity: l.available, quantity1: l.available, unit1: '个', quantity2: l.quantity2, unit2: l.quantity2 ? '千克' : '', sourcePlace: '示例市',
    })),
  });
  if (!release) return row;
  const on = [day(1, s.shippedOn ?? s.date), today].sort()[0];
  return act(clerk, '/declarations', row, 'RELEASE', { declarationNo: `9999${on.replaceAll('-', '')}${String(++serial).padStart(6, '0')}`, declaredOn: on, exportedOn: on });
}

// ── 单证 ──
const USUAL = ['CONTRACT', 'ENTRUSTMENT', 'BL', 'INVOICE', 'PACKING', 'ORIGIN', 'CUSTOMS', 'FREIGHT_INVOICE'];
async function papers(s, done) {
  let { items } = await clerk('GET', `/trade-documents/shipments/${s.id}`);
  const missing = USUAL.filter((type) => !items.some((d) => d.type === type));
  if (missing.length) ({ items } = await clerk('POST', `/trade-documents/shipments/${s.id}`, { types: missing }));
  const sent = [day(5, s.etd ?? s.date), today].sort()[0];
  for (const d of items.filter((x) => x.status === 'TODO' && done.includes(x.type))) {
    const customer = ['BL', 'INVOICE', 'PACKING', 'ORIGIN'].includes(d.type);
    await clerk('PATCH', `/trade-documents/${d.id}`, {
      version: d.version, status: customer ? 'SENT' : 'GOT', docNo: d.type === 'BL' ? s.blNo : '', gotOn: sent, sentOn: customer ? sent : null, courier: customer ? '示例快递' : '', trackingNo: customer ? `DEMO${s.code.slice(-7).replace('-', '')}` : '',
    });
  }
}

const shipped = shipments.filter((s) => s.status === 'SHIPPED');
const released = [];
for (const [i, s] of shipped.entries()) {
  const last = shipped.length - i; // 1 是最近的一票
  await book(s);
  // 最近的一票货出了还没报关;其他都已放行
  if (last > 1) released.push(await declare(s));
  await papers(s, last > 3 ? USUAL : last === 3 ? ['CONTRACT', 'ENTRUSTMENT', 'BL', 'INVOICE', 'PACKING'] : ['CONTRACT', 'INVOICE', 'PACKING']);
}
// 还没出的货:一票订好了,快到截单;一票还在比价
const waiting = shipments.filter((s) => s.status === 'READY');
if (waiting[0]) {
  await book({ ...waiting[0], etd: day(5), eta: day(33), vessel: 'SAMPLE STAR V.031W', bookingNo: 'BKGDEMO31' }, { cutoffs: { docCutoff: `${day(1)} 12:00`, cyCutoff: `${day(2)} 18:00`, customsCutoff: `${day(3)} 10:00` } });
  await declare(waiting[0], { release: false });
}
if (waiting[1]) await book(waiting[1], { chosen: false });

// ── 进项发票:45 天以前收货的都开了票,成品的勾选为退税 ──
const invoices = [];
for (const o of await pages('/purchase/orders')) {
  if (!['EFFECTIVE', 'DONE'].includes(o.status) || o.currencyCode !== 'CNY' || o.date > day(-45)) continue;
  const lines = (await finance('GET', `/tax-invoices/options/purchase-lines?orderId=${o.id}`)).filter((l) => Number(l.left) > 0);
  if (!lines.length || (o.supplierName === '示例小家电厂' && o.date > day(-160))) continue; // 有一家拖着没开票
  const row = await finance('POST', '/tax-invoices', {
    id: id(), invoiceNo: `9926${o.date.replaceAll('-', '')}${String(invoices.length + 1).padStart(8, '0')}`, kind: 'SPECIAL', date: day(20, o.date), supplierId: o.supplierId ?? lines[0].supplierId, remark: '模拟发票',
    lines: lines.map((l) => {
      const cents = Math.round(Number(l.left) * Number(l.unitPrice) * 100);
      const net = Math.round(cents / 1.13);
      return { id: id(), purchaseLineId: l.id, productId: l.productId, nameZh: l.nameZh, quantity: l.left, amount: (net / 100).toFixed(2), taxRate: '13', tax: ((cents - net) / 100).toFixed(2) };
    }),
  });
  invoices.push({ ...row, goods: lines.every((l) => sold.has(l.productId)) });
}
const mark = (rows, usage) => rows.length && finance('POST', '/tax-invoices/usage', { items: rows.map((r) => ({ id: r.id, version: r.version })), usage, usageOn: day(-20) });
await mark(invoices.filter((i) => i.goods), 'REFUND');

// ── 退税:按出口月份,下个月申报 ──
const cny = (await pages('/master/bank-accounts')).find((b) => b.currencyCode === 'CNY' && b.active)?.id ?? null;
const months = [...new Set(released.map((d) => d.exportedOn.slice(0, 7)))].sort();
for (const month of months) {
  const next = day(32, `${month}-01`).slice(0, 7);
  const submitted = `${next}-12`;
  if (submitted > day(-30)) continue; // 最近的留着,可以自己试着申报
  const { lines } = await finance('GET', '/refund-claims/candidates');
  const mine = lines.filter((l) => l.exportedOn.startsWith(month) && l.refundRate && Number(l.missing) === 0);
  if (!mine.length) continue;
  let claim = await finance('POST', '/refund-claims', {
    id: id(), period: next, batchNo: '001', remark: '模拟申报', lines: mine.flatMap((l) => l.matches.map((m) => ({ declarationLineId: l.declarationLineId, invoiceLineId: m.invoiceLineId, quantity: m.quantity }))),
  });
  claim = await act(finance, '/refund-claims', claim, 'SUBMIT', { on: submitted });
  const [approved, paid] = [day(18, submitted), day(26, submitted)];
  if (approved < today) claim = await act(finance, '/refund-claims', claim, 'APPROVE', { on: approved });
  // 期初余额以后到账的不再记进账户,免得和导入的模拟流水对不上
  if (paid < today) claim = await act(finance, '/refund-claims', claim, 'REFUND', { on: paid, amount: claim.refund, accountId: paid < day(-40) ? cny : null });
  if (day(15, submitted) < today) await act(finance, '/refund-claims', claim, 'FILE', { on: day(10, submitted), place: '财务室文件柜（模拟）' });
}

const count = async (path) => (await boss('GET', `${path}${path.includes('?') ? '&' : '?'}pageSize=1`)).total;
const { summary } = await boss('GET', '/refund-claims/tracking?pageSize=1');
console.log('模拟数据已放入:', JSON.stringify({
  退税率: codes.size,
  订舱单: await count('/bookings?status=all'),
  报关单: await count('/declarations?status=all'),
  进项发票: await count('/tax-invoices?status=all'),
  退税申报: await count('/refund-claims?status=all'),
  还没申报完: summary.todo,
  缺发票: summary.noInvoice,
}));
