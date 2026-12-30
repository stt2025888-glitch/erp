import { randomUUID } from 'node:crypto';
import { beforeAll, describe, expect, it } from 'vitest';
import { customer, product, useApp, type Client, type Json } from './helpers.js';

const app = useApp();
const fieldCode = (res: { body: Json }, path: string) => res.body.fields?.find((f: Json) => f.path === path)?.code;
const today = new Date().toISOString().slice(0, 10);
const ok = (res: { status: number; body: Json }) => {
  if (res.status >= 300) throw new Error(`${res.status} ${JSON.stringify(res.body)}`);
  return res.body;
};

type User = Client & { userId: string };
let sales: User;
let other: User;
let engineer: User;
let engineer2: User;
let shipping: User;
let buyer: Json;
let cup: Json;
let lid: Json;
let order: Json;
let types: Record<string, string>;

const input = (extra: Json = {}): Json => ({
  id: randomUUID(),
  date: today,
  customerId: buyer.id,
  defectTypeId: types.FUNCTION,
  severity: 'MAJOR',
  title: '杯盖漏水',
  description: '倒置 5 分钟后漏水',
  ...extra,
});
const solution = { rootCause: '密封圈偏小', causeType: 'MATERIAL', corrective: '更换密封圈并补发' };
const create = async (extra: Json = {}, client: Client = sales) => ok(await client.post('/quality/cases', input(extra)));
const act = (c: Json, action: string, client: Client, extra: Json = {}) =>
  client.post(`/quality/cases/${c.id}/status`, { version: c.version, action, ...extra });
const solve = async (extra: Json = {}, answer: Json = solution) => {
  let c = await create({ assigneeId: engineer.userId, ...extra });
  c = ok(await engineer.patch(`/quality/cases/${c.id}/solution`, { version: c.version, ...answer }));
  return ok(await act(c, 'SUBMIT', engineer));
};
const close = async (extra: Json = {}, answer: Json = solution) => ok(await act(await solve(extra, answer), 'CLOSE', sales));

const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64');
const upload = async (client: Client, c: Json, content: Buffer, query: Json = {}, type = 'image/png') => {
  const params = new URLSearchParams({ id: randomUUID(), name: '漏水 1.png', stage: 'FEEDBACK', ...query });
  const res = await fetch(`${(client as any).base}/api/quality/cases/${c.id}/files?${params}`, {
    method: 'POST',
    headers: { 'content-type': type, cookie: client.cookie },
    body: new Uint8Array(content),
  });
  return { status: res.status, body: (await res.json()) as Json };
};

beforeAll(async () => {
  [sales, other, engineer, engineer2, shipping] = await Promise.all([
    app.as('SALES'),
    app.as('SALES'),
    app.as('ENGINEER'),
    app.as('ENGINEER'),
    app.as('SHIPPING'),
  ]);
  types = Object.fromEntries((await app.db.defectType.findMany()).map((t) => [t.code, t.id]));
  await app.boss.make('exchange-rates', { currencyCode: 'USD', date: '2026-01-01', rate: '7.1' });
  buyer = await app.boss.make('customers', customer(sales.userId, { contacts: [{ id: randomUUID(), name: 'John Smith' }] }));
  cup = await app.boss.make('products', product({ nameEn: 'Steel cup', spec: '500ml' }));
  lid = await app.boss.make('products', product({ nameZh: '杯盖' }));
  const term = await app.db.paymentTerm.findFirstOrThrow({ where: { code: 'TT30-BL' } });
  order = ok(
    await sales.post('/sales/orders', {
      id: randomUUID(), date: today, customerId: buyer.id, currencyCode: 'USD', tradeTerm: 'FOB', paymentTermId: term.id,
      validUntil: '2099-01-31', deliveryDate: '2099-01-31',
      lines: [{ id: randomUUID(), productId: cup.id, quantity: '100', unitPrice: '2.5' }],
    }),
  );
});

describe('登记', () => {
  it('抄下客户、产品和问题类型当时的名称,编号按月排', async () => {
    const c = await create({ productId: cup.id, quantity: '12.5', batchNo: 'B01' });
    expect(c).toMatchObject({
      status: 'OPEN', customerName: buyer.name, productNameZh: '不锈钢水杯', productSpec: '500ml', unitCode: 'PCS',
      quantity: '12.5', defectTypeZh: '功能和性能', ownerName: expect.any(String), assigneeName: null, version: 1,
    });
    expect(c.code).toMatch(new RegExp(`^QF${today.slice(0, 7).replace('-', '')}-\\d{3}$`));
    ok(await app.boss.patch(`/master/products/${cup.id}`, { version: cup.version, nameZh: '改名后的水杯' }));
    const edited = ok(await sales.patch(`/quality/cases/${c.id}`, { version: 1, title: '新标题' }));
    expect(edited).toMatchObject({ title: '新标题', productNameZh: '不锈钢水杯', quantity: '12.5', version: 2 });
    const [entry] = (await sales.get(`/quality/cases/${c.id}/history`)).body as unknown as Json[];
    expect(entry!.changes).toEqual({ caseTitle: ['杯盖漏水', '新标题'] });
  });

  it('重复提交只建立一条,同时登记的编号不重复', async () => {
    const body = input();
    const results = await Promise.all([1, 2, 3].map(() => sales.post('/quality/cases', body)));
    expect(new Set(results.map((r) => ok(r).code)).size).toBe(1);
    expect((await other.post('/quality/cases', body)).status).toBe(409);
    const many = await Promise.all(Array.from({ length: 5 }, () => create()));
    expect(new Set(many.map((c) => c.code)).size).toBe(5);
    expect(await app.db.auditLog.count({ where: { entityId: body.id, action: 'CREATE' } })).toBe(1);
  });

  it('订单要是这个客户已生效的,产品要在订单里', async () => {
    const draft = await sales.post('/quality/cases', input({ orderId: order.id }));
    expect(fieldCode(draft, 'orderId')).toBe('orderNotEffective');
    order = ok(await sales.post(`/sales/orders/${order.id}/status`, { version: order.version, action: 'SUBMIT' }));
    expect(order.status).toBe('EFFECTIVE');
    const wrong = await sales.post('/quality/cases', input({ orderId: order.id, productId: lid.id }));
    expect(fieldCode(wrong, 'productId')).toBe('productNotInOrder');
    const another = await app.boss.make('customers', customer(sales.userId));
    const mismatch = await sales.post('/quality/cases', input({ customerId: another.id, orderId: order.id }));
    expect(fieldCode(mismatch, 'orderId')).toBe('orderOfOtherCustomer');
    expect(await create({ orderId: order.id, productId: cup.id })).toMatchObject({ orderCode: order.code });
  });

  it('日期不能在将来,停用的类型不能新选但旧单可以保留', async () => {
    expect(fieldCode(await sales.post('/quality/cases', input({ date: '2099-01-01' })), 'date')).toBe('futureDate');
    const type = await app.boss.make('defect-types', { code: 'NOISE', nameZh: '异响', nameEn: 'Noise' });
    const c = await create({ defectTypeId: type.id });
    ok(await app.boss.post(`/master/defect-types/${type.id}/active`, { version: type.version, active: false }));
    expect(fieldCode(await sales.post('/quality/cases', input({ defectTypeId: type.id })), 'defectTypeId')).toBe('referenceInactive');
    ok(await sales.patch(`/quality/cases/${c.id}`, { version: c.version, title: '还能改' }));
  });

  it('填单选项不返回价格,也不列出别人的客户和订单', async () => {
    const [found] = ok(await sales.get(`/quality/options/orders?q=${order.code}`)) as unknown as Json[];
    expect(found).toMatchObject({ code: order.code, productIds: [cup.id] });
    expect(JSON.stringify(found)).not.toMatch(/price|amount|total/i);
    expect(ok(await other.get(`/quality/options/orders?q=${order.code}`))).toEqual([]);
    expect(ok(await other.get(`/quality/options/customers?q=${buyer.code}`))).toEqual([]);
    expect(ok(await sales.get(`/quality/options/customers?q=${buyer.code}`))[0]).toMatchObject({ contacts: ['John Smith'] });
    expect(ok(await sales.get(`/quality/options/products?orderId=${order.id}`))).toHaveLength(1);
    const solvers = (ok(await sales.get('/quality/options/solvers')) as unknown as Json[]).map((u) => u.id);
    expect(solvers).toContain(engineer.userId);
    expect(solvers).not.toContain(sales.userId);
  });
});

describe('处理流程', () => {
  it('从登记到结案,每一步都留下跟进和操作记录', async () => {
    let c = await create();
    expect(fieldCode(await act(c, 'ASSIGN', sales, { assigneeId: other.userId }), 'assigneeId')).toBe('notSolver');
    c = ok(await act(c, 'ASSIGN', sales, { assigneeId: engineer.userId, dueDate: '2099-01-05' }));
    expect(c).toMatchObject({ status: 'PROCESSING', dueDate: '2099-01-05' });
    const missing = await act(c, 'SUBMIT', engineer);
    expect(missing.status).toBe(422);
    expect(missing.body.fields.map((f: Json) => f.path)).toEqual(['rootCause', 'causeType', 'corrective']);
    c = ok(await engineer.patch(`/quality/cases/${c.id}/solution`, { version: c.version, ...solution }));
    c = ok(await act(c, 'SUBMIT', engineer));
    expect((await engineer.patch(`/quality/cases/${c.id}/solution`, { version: c.version, rootCause: 'x' })).body.code).toBe('qualityStatus');
    expect(fieldCode(await act(c, 'REJECT', sales), 'note')).toBe('required');
    c = ok(await act(c, 'REJECT', sales, { note: '客户要求先补发' }));
    expect(c).toMatchObject({ status: 'PROCESSING', statusNote: '客户要求先补发' });
    c = ok(await act(c, 'SUBMIT', engineer));
    c = ok(await sales.patch(`/quality/cases/${c.id}/reply`, { version: c.version, customerReply: 'We will resend.' }));
    c = ok(await act(c, 'CLOSE', sales));
    expect(c.status).toBe('CLOSED');
    expect(c.closedAt).not.toBeNull();
    expect((await sales.patch(`/quality/cases/${c.id}`, { version: c.version, title: 'x' })).body.code).toBe('qualityStatus');
    c = ok(await act(c, 'REOPEN', sales, { note: '又发生了' }));
    expect(c).toMatchObject({ status: 'PROCESSING', closedAt: null, corrective: solution.corrective });
    expect(c.notes.map((n: Json) => n.action)).toEqual(['REOPEN', 'CLOSE', 'SUBMIT', 'REJECT', 'SUBMIT', 'ASSIGN']);
    const history = (await sales.get(`/quality/cases/${c.id}/history`)).body as unknown as Json[];
    expect(history).toHaveLength(10 - 1);
  });

  it('没有改动就不增加版本和记录', async () => {
    const c = await create();
    expect(ok(await sales.patch(`/quality/cases/${c.id}`, { version: 1, title: c.title })).version).toBe(1);
    expect(await app.db.auditLog.count({ where: { entityId: c.id } })).toBe(1);
  });

  it('同时修改时只有一个成功', async () => {
    const c = await create({ assigneeId: engineer.userId });
    const save = (rootCause: string) => engineer.patch(`/quality/cases/${c.id}/solution`, { version: c.version, rootCause });
    const results = await Promise.all([save('甲'), save('乙')]);
    expect(results.map((r) => r.status).sort()).toEqual([200, 409]);
    expect((await act(c, 'VOID', sales, { note: 'x' })).body.code).toBe('conflict');
  });

  it('作废后不能再动', async () => {
    let c = await create();
    c = ok(await act(c, 'VOID', sales, { note: '重复登记' }));
    expect((await act(c, 'ASSIGN', sales, { assigneeId: engineer.userId })).body.code).toBe('qualityStatus');
    expect((await sales.post(`/quality/cases/${c.id}/notes`, { id: randomUUID(), text: 'x' })).body.code).toBe('qualityStatus');
    await expect(app.db.qualityCase.update({ where: { id: c.id }, data: { title: 'x' } })).rejects.toThrow();
  });

  it('数据库也不让删除,不让改结案的内容和跟进记录', async () => {
    const c = await close();
    await expect(app.db.qualityCase.update({ where: { id: c.id }, data: { rootCause: 'x' } })).rejects.toThrow();
    await expect(app.db.qualityCase.delete({ where: { id: c.id } })).rejects.toThrow();
    await expect(app.db.qualityNote.updateMany({ where: { caseId: c.id }, data: { text: 'x' } })).rejects.toThrow();
  });
});

describe('权限', () => {
  it('业务员只看自己客户的,技术看全部,出货看不到', async () => {
    const c = await create();
    expect((await other.get(`/quality/cases/${c.id}`)).status).toBe(404);
    expect(ok(await other.get(`/quality/cases?q=${c.code}`)).total).toBe(0);
    expect(ok(await other.get('/quality/stats')).total).toBe(0);
    expect(ok(await engineer.get(`/quality/cases?q=${c.code}`)).total).toBe(1);
    expect((await shipping.get('/quality/cases')).status).toBe(403);
    expect((await other.post('/quality/cases', input())).body.fields[0]).toMatchObject({ path: 'customerId', code: 'reference' });
  });

  it('业务员不能写方案,技术不能登记和结案,但可以自己接单', async () => {
    let c = await create();
    expect((await engineer.post('/quality/cases', input())).status).toBe(403);
    c = ok(await act(c, 'ASSIGN', engineer2, { assigneeId: engineer2.userId }));
    expect((await sales.patch(`/quality/cases/${c.id}/solution`, { version: c.version, rootCause: 'x' })).status).toBe(403);
    expect((await act(c, 'SUBMIT', sales)).status).toBe(403);
    const done = await solve();
    expect((await act(done, 'CLOSE', engineer)).status).toBe(403);
  });

  it('待办按各自的角色列出', async () => {
    const mine = await create({ assigneeId: engineer.userId, title: '待办甲' });
    const review = await solve({ title: '待办乙' });
    const codes = async (client: Client) =>
      ok(await client.get('/quality/cases?status=TODO&pageSize=100&q=待办')).items.map((x: Json) => x.code);
    expect(await codes(engineer)).toEqual([mine.code]);
    expect(await codes(engineer2)).toEqual([]);
    expect(await codes(sales)).toEqual([review.code]);
  });
});

describe('跟进和照片', () => {
  it('跟进重复提交只记一条', async () => {
    const c = await create();
    const body = { id: randomUUID(), text: '已联系客户寄回样品' };
    await Promise.all([1, 2].map(() => engineer.post(`/quality/cases/${c.id}/notes`, body)));
    expect(ok(await sales.get(`/quality/cases/${c.id}`)).notes).toHaveLength(1);
  });

  it('照片上传后内容不变,移除后看不到但仍保留', async () => {
    const c = await create();
    const id = randomUUID();
    const [a, b] = await Promise.all([upload(sales, c, PNG, { id }), upload(sales, c, PNG, { id })]);
    expect([ok(a).files.length, ok(b).files.length]).toEqual([1, 1]);
    const path = `/quality/cases/${c.id}/files/${id}`;
    const read = (client: Client) => fetch(`${(client as any).base}/api${path}`, { headers: { cookie: client.cookie } });
    const res = await read(sales);
    expect(res.headers.get('content-type')).toBe('image/png');
    expect(res.headers.get('x-content-type-options')).toBe('nosniff');
    expect(Buffer.from(await res.arrayBuffer()).equals(PNG)).toBe(true);
    expect((await read(other)).status).toBe(404);
    expect((await engineer.post(`${path}/remove`)).status).toBe(403);
    expect(ok(await sales.post(`${path}/remove`)).files).toEqual([]);
    expect((await read(sales)).status).toBe(404);
    expect(await app.db.qualityFile.count({ where: { id } })).toBe(1);
    await expect(app.db.qualityFile.delete({ where: { id } })).rejects.toThrow();
  });

  it('只看文件内容判断格式,网页不能冒充图片', async () => {
    const c = await create();
    expect((await upload(sales, c, Buffer.from('<html><script>1</script>'))).body.code).toBe('fileType');
    expect((await upload(sales, c, PNG, {}, 'text/html')).body.code).toBe('fileType');
    expect((await upload(sales, c, Buffer.concat([PNG, Buffer.alloc(10 * 1024 * 1024)]))).status).toBe(413);
  });

  it('最多 30 个,同时上传也不会超过;结案后不能再加', async () => {
    const c = await create();
    const results = await Promise.all(Array.from({ length: 33 }, () => upload(sales, c, PNG)));
    expect(results.filter((r) => r.status === 201)).toHaveLength(30);
    expect(results.find((r) => r.status !== 201)!.body.code).toBe('tooManyFiles');
    expect((await upload(engineer, await close(), PNG, { stage: 'SOLUTION' })).body.code).toBe('qualityStatus');
  });
});

describe('查询和汇总', () => {
  it('同类问题先列同一个产品的', async () => {
    const [a, b] = await Promise.all([1, 2].map(() => app.boss.make('products', product())));
    const type = await app.boss.make('defect-types', { code: 'RUST', nameZh: '生锈', nameEn: 'Rust' });
    const same = { productId: a!.id, defectTypeId: type.id };
    const typeOnly = await close({ ...same, productId: b!.id });
    const both = await close(same);
    const productOnly = await close({ productId: a!.id });
    await solve(same); // 没结案的不列
    const c = await create(same);
    const found = ok(await sales.get(`/quality/cases/${c.id}/similar`)) as unknown as Json[];
    expect(found.map((x) => x.code)).toEqual([both.code, productOnly.code, typeOnly.code]);
    expect(found[0]).toMatchObject({ corrective: solution.corrective });
  });

  it('按日期、类型和原因汇总,作废的不算', async () => {
    const mine = await app.boss.make('customers', customer(other.userId));
    const make = async (extra: Json) => ok(await other.post('/quality/cases', input({ customerId: mine.id, ...extra })));
    await make({ date: '2026-01-10', severity: 'CRITICAL', productId: lid.id });
    await make({ date: '2026-02-10', assigneeId: engineer.userId, dueDate: '2026-02-12' });
    await make({ date: '2026-02-11', defectTypeId: types.PACKING });
    const gone = await make({ date: '2026-02-11' });
    ok(await act(gone, 'VOID', other, { note: '重复' }));
    const all = ok(await other.get(`/quality/stats?today=${today}`));
    expect(all).toMatchObject({ total: 3, closed: 0, unfinished: 3, overdue: 1, averageDays: null });
    expect(all.months).toEqual([{ month: '2026-01', count: 1 }, { month: '2026-02', count: 2 }]);
    expect(all.defectTypes.map((t: Json) => [t.nameZh, t.count])).toEqual([['功能和性能', 2], ['包装和标签', 1]]);
    expect(all.customers).toEqual([{ id: mine.id, nameZh: mine.name, nameEn: mine.name, count: 3 }]);
    expect(ok(await other.get('/quality/stats?from=2026-02-01&to=2026-02-28')).total).toBe(2);
    expect(ok(await other.get(`/quality/cases?status=OVERDUE&today=${today}`)).total).toBe(1);
    expect(ok(await other.get('/quality/cases')).total).toBe(3);
    expect(ok(await other.get('/quality/cases?status=all')).total).toBe(4);
  });
});
