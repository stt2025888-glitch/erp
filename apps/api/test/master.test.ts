import { randomUUID } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { RESOURCE_KEYS } from '@erp/shared';
import { customer, product, supplier, useApp, type Client, type Json } from './helpers.js';

const app = useApp();
const bossId = async () => (await app.boss.get('/auth/me')).body.id as string;
const fieldCode = (res: { body: Json }, path: string) =>
  res.body.fields?.find((f: Json) => f.path === path)?.code;

describe('通用流程', () => {
  it('留空自动编号,并跳过已手工占用的编号', async () => {
    const first = await app.boss.make('products', product());
    expect(first.code).toMatch(/^P\d{5}$/);
    const next = `P${String(Number(first.code.slice(1)) + 1).padStart(5, '0')}`;
    await app.boss.make('products', product({ code: next.toLowerCase() }));
    const third = await app.boss.make('products', product());
    expect(Number(third.code.slice(1))).toBe(Number(first.code.slice(1)) + 2);
  });

  it('30 个人同时新建,编号不重复', async () => {
    const rows = await Promise.all(Array.from({ length: 30 }, () => app.boss.make('products', product())));
    expect(new Set(rows.map((r) => r.code)).size).toBe(30);
  });

  it('同一张表单同时提交 5 次,只建立一条', async () => {
    const input: Json = { id: randomUUID(), ...supplier({ isSubcontract: true }) };
    const results = await Promise.all(Array.from({ length: 5 }, () => app.boss.post('/master/suppliers', input)));
    expect(results.map((r) => r.status)).toEqual([201, 201, 201, 201, 201]);
    expect(new Set(results.map((r) => r.body.code)).size).toBe(1);
    expect(await app.db.supplier.count({ where: { name: input.name } })).toBe(1);
    expect(await app.db.auditLog.count({ where: { entityId: input.id } })).toBe(1);
  });

  it('两个人同时修改,后保存的被拒绝', async () => {
    const row = await app.boss.make('products', product());
    const results = await Promise.all([
      app.boss.patch(`/master/products/${row.id}`, { version: 1, nameEn: 'A' }),
      app.boss.patch(`/master/products/${row.id}`, { version: 1, nameEn: 'B' }),
    ]);
    expect(results.map((r) => r.status).sort()).toEqual([200, 409]);
    expect((await app.boss.get(`/master/products/${row.id}`)).body.version).toBe(2);
  });

  it('只传部分字段时,其他字段保持不变', async () => {
    const row = await app.boss.make('products', product({ spec: '500ml', hsCode: '7323930000', qtyPerCarton: '24' }));
    const { body } = await app.boss.patch(`/master/products/${row.id}`, { version: 1, nameEn: 'Tumbler' });
    expect(body).toMatchObject({ spec: '500ml', hsCode: '7323930000', qtyPerCarton: '24', nameEn: 'Tumbler' });
  });

  it('没有实际改动时不增加版本,也不写记录', async () => {
    const row = await app.boss.make('products', product({ qtyPerCarton: '24' }));
    const { body } = await app.boss.patch(`/master/products/${row.id}`, { version: 1, qtyPerCarton: '24.00' });
    expect(body.version).toBe(1);
    expect(await app.db.auditLog.count({ where: { entityId: row.id } })).toBe(1);
  });

  it('联系人没改过就不算改动,改了才记录', async () => {
    const contact = { id: randomUUID(), name: 'Alex', title: 'Buyer', email: 'a@example.com', phone: '1', remark: '' };
    const row = await app.boss.make('customers', customer(await bossId(), { contacts: [contact] }));
    const same = await app.boss.patch(`/master/customers/${row.id}`, { version: 1, contacts: [contact] });
    expect(same.body.version).toBe(1);
    const changed = await app.boss.patch(`/master/customers/${row.id}`, {
      version: 1,
      contacts: [{ ...contact, phone: '2' }],
    });
    expect(changed.body).toMatchObject({ version: 2, contacts: [{ phone: '2' }] });
  });

  it('编码建立后不能改,也不能重复', async () => {
    const row = await app.boss.make('products', product({ code: 'FIXED-1' }));
    const change = await app.boss.patch(`/master/products/${row.id}`, { version: 1, code: 'OTHER' });
    expect(fieldCode(change, 'code')).toBe('immutable');
    const again = await app.boss.post('/master/products', { id: randomUUID(), ...product({ code: 'fixed-1' }) });
    expect(fieldCode(again, 'code')).toBe('duplicate');
  });

  it('不能通过修改接口绕过停用、版本和建立人', async () => {
    const row = await app.boss.make('products', product());
    const { body } = await app.boss.patch(`/master/products/${row.id}`, {
      version: 1,
      active: false,
      createdById: randomUUID(),
      nameEn: 'x',
    });
    expect(body).toMatchObject({ active: true, createdById: row.createdById, version: 2 });
  });

  it('停用后默认列表不显示,但仍能查到;没有删除接口', async () => {
    const row = await app.boss.make('products', product({ code: 'GONE-1' }));
    await app.boss.post(`/master/products/${row.id}/active`, { version: 1, active: false });
    expect((await app.boss.get('/master/products?q=GONE-1')).body.total).toBe(0);
    expect((await app.boss.get('/master/products?q=gone-1&active=all')).body.total).toBe(1);
    expect((await app.boss.call('DELETE', `/master/products/${row.id}`)).status).toBe(404);
  });

  it('每次改动都有记录,引用显示名称而不是内部编号', async () => {
    const owner = await bossId();
    const terms = (await app.boss.get('/lookups')).body.paymentTerms;
    const row = await app.boss.make('customers', customer(owner, { creditLimit: '5000' }));
    await app.boss.patch(`/master/customers/${row.id}`, {
      version: 1,
      creditLimit: '8000.50',
      paymentTermId: terms.find((t: Json) => t.code === 'OA30').id,
    });
    const history = (await app.boss.get(`/master/customers/${row.id}/history`)).body as unknown as Json[];
    expect(history.map((h) => h.action)).toEqual(['UPDATE', 'CREATE']);
    expect(history[0]!.changes).toEqual({ creditLimit: ['5000', '8000.5'], paymentTermId: [null, 'OA30'] });
    expect(history[1]!.changes.ownerId).toEqual([null, '老板']);
  });

  it('不存在的资料类型、错误的 id 和查询参数不会造成服务器错误', async () => {
    expect((await app.boss.get('/master/constructor')).status).toBe(404);
    expect((await app.boss.get('/master/products/not-a-uuid')).status).toBe(404);
    expect((await app.boss.get(`/master/products/${randomUUID()}`)).status).toBe(404);
    expect((await app.boss.get('/master/products?page=0')).status).toBe(422);
    expect((await app.boss.get('/master/locations?warehouseId=x')).status).toBe(422);
    expect((await app.boss.post('/master/products', [])).status).toBe(422);
    expect((await app.boss.get('/master/products?q=%25_%27')).status).toBe(200);
    for (const key of RESOURCE_KEYS) expect((await app.boss.get(`/master/${key}?active=all&q=a`)).status, key).toBe(200);
  });
});

describe('权限', () => {
  const allowed: Record<string, string[]> = {
    SALES: ['customers', 'products', 'product-categories', 'exchange-rates', 'currencies', 'units', 'ports', 'payment-terms', 'defect-types'],
    PURCHASE: ['suppliers', 'products', 'product-categories', 'exchange-rates', 'currencies', 'units', 'ports', 'payment-terms', 'defect-types', 'work-centers', 'calendar-days'],
    PRODUCTION: ['products', 'product-categories', 'warehouses', 'locations', 'currencies', 'units', 'ports', 'payment-terms', 'defect-types', 'work-centers', 'calendar-days'],
    WAREHOUSE: ['products', 'product-categories', 'warehouses', 'locations', 'currencies', 'units', 'ports', 'payment-terms', 'defect-types', 'work-centers', 'calendar-days'],
    SHIPPING: ['customers', 'products', 'product-categories', 'currencies', 'units', 'ports', 'payment-terms', 'defect-types', 'bank-accounts', 'refund-rates'],
    FINANCE: RESOURCE_KEYS.filter((k) => k !== 'departments'),
    ADMIN: ['departments', 'warehouses', 'locations', 'currencies', 'units', 'ports', 'payment-terms', 'defect-types', 'bank-accounts'],
  };

  it.each(Object.entries(allowed))('%s 只能看到分工内的资料', async (role, visible) => {
    const user = await app.as(role);
    for (const key of RESOURCE_KEYS) {
      expect((await user.get(`/master/${key}`)).status, key).toBe(visible.includes(key) ? 200 : 403);
    }
    expect((await user.get('/users')).status).toBe(role === 'ADMIN' ? 200 : 403);
    expect((await user.get('/audit')).status).toBe(['ADMIN', 'FINANCE'].includes(role) ? 200 : 403);
  });

  it('只有查看权限时不能新增、修改或停用', async () => {
    const row = await app.boss.make('products', product());
    const sales = await app.as('SALES');
    expect((await sales.post('/master/products', { id: randomUUID(), ...product() })).status).toBe(403);
    expect((await sales.patch(`/master/products/${row.id}`, { version: 1, nameEn: 'x' })).status).toBe(403);
    expect((await sales.post(`/master/products/${row.id}/active`, { version: 1, active: false })).status).toBe(403);
  });

  it('业务员只看得到、改得了自己的客户', async () => {
    const a = await app.as('SALES');
    const b = await app.as('SALES');
    const mine = await a.make('customers', customer(a.userId));
    expect((await b.get(`/master/customers?q=${mine.code}`)).body.total).toBe(0);
    expect((await b.get(`/master/customers?ownerId=${a.userId}`)).body.total).toBe(0);
    expect((await b.get(`/master/customers/${mine.id}`)).status).toBe(404);
    expect((await b.get(`/master/customers/${mine.id}/history`)).status).toBe(404);
    expect((await b.patch(`/master/customers/${mine.id}`, { version: 1, name: 'x' })).status).toBe(404);
    expect((await b.post(`/master/customers/${mine.id}/active`, { version: 1, active: false })).status).toBe(404);
    // 不能建在别人名下,也不能转给别人
    const foreign = await b.post('/master/customers', { id: randomUUID(), ...customer(a.userId) });
    expect(fieldCode(foreign, 'ownerId')).toBe('ownCustomersOnly');
    const transfer = await a.patch(`/master/customers/${mine.id}`, { version: 1, ownerId: b.userId });
    expect(fieldCode(transfer, 'ownerId')).toBe('ownCustomersOnly');
    // 老板可以转移,转移后原业务员看不到
    expect((await app.boss.patch(`/master/customers/${mine.id}`, { version: 1, ownerId: b.userId })).status).toBe(200);
    expect((await a.get(`/master/customers/${mine.id}`)).status).toBe(404);
    expect((await b.get(`/master/customers/${mine.id}`)).status).toBe(200);
  });

  it('业务员不能自己设信用额度,但可以改其他内容', async () => {
    const sales = await app.as('SALES');
    const denied = await sales.post('/master/customers', {
      id: randomUUID(),
      ...customer(sales.userId, { creditLimit: '1' }),
    });
    expect(fieldCode(denied, 'creditLimit')).toBe('creditPermission');
    const row = await sales.make('customers', customer(sales.userId));
    const finance = await app.as('FINANCE');
    expect((await finance.patch(`/master/customers/${row.id}`, { version: 1, creditLimit: '100.00' })).status).toBe(200);
    // 业务员手上是旧内容时,提示应是“别人已修改”,而不是“没有权限”
    const stale = await sales.patch(`/master/customers/${row.id}`, { version: 1, creditLimit: null, remark: 'x' });
    expect(stale).toMatchObject({ status: 409, body: { code: 'conflict' } });
    const edit = await sales.patch(`/master/customers/${row.id}`, { version: 2, creditLimit: '100', remark: 'ok' });
    expect(edit.status).toBe(200);
    const raise = await sales.patch(`/master/customers/${row.id}`, { version: 3, creditLimit: '999' });
    expect(fieldCode(raise, 'creditLimit')).toBe('creditPermission');
  });
});

describe('各资料的规则', () => {
  it('按联系人的姓名、邮箱、电话找客户,还是只看得到自己的', async () => {
    const [mine, other] = [await app.as('SALES'), await app.as('SALES')];
    const c = await mine.make('customers', customer(mine.userId, { contacts: [{ id: randomUUID(), name: 'Zelda Finder', email: 'zelda@finder.example', phone: '+49 171-22 33 44' }] }));
    const find = async (who: typeof mine, q: string) => (await who.get(`/master/customers?q=${encodeURIComponent(q)}`)).body.items.map((r: Json) => r.id);
    for (const q of ['zelda@finder', 'Zelda F', '49 17122', '171 22 3344']) expect(await find(mine, q), q).toEqual([c.id]);
    // 不搜字段名,也不把 % 当通配符
    for (const q of ['email', '%finder%', '99999']) expect(await find(mine, q), q).toEqual([]);
    expect(await find(other, 'zelda@finder')).toEqual([]);
  });

  it('没有信用额度权限的人,不能靠改币种改变额度', async () => {
    const sales = await app.as('SALES');
    const row = await app.boss.make('customers', customer(sales.userId, { currencyCode: 'JPY', creditLimit: '1000000' }));
    const toUsd = (client: Client) => client.patch(`/master/customers/${row.id}`, { version: 1, currencyCode: 'USD' });
    expect(fieldCode(await toUsd(sales), 'currencyCode')).toBe('creditCurrency');
    expect((await toUsd(app.boss)).status).toBe(200);
    const free = await sales.make('customers', customer(sales.userId, { currencyCode: 'JPY' }));
    expect((await sales.patch(`/master/customers/${free.id}`, { version: 1, currencyCode: 'USD' })).status).toBe(200);
  });

  it('负责人必须是业务人员;原来的负责人可以保留', async () => {
    const [sales, warehouse] = [await app.as('SALES'), await app.as('WAREHOUSE')];
    const bad = await app.boss.post('/master/customers', { id: randomUUID(), ...customer(warehouse.userId) });
    expect(fieldCode(bad, 'ownerId')).toBe('ownerNoAccess');
    // 财务看得到客户,但不做报价和订单
    const finance = await app.as('FINANCE');
    expect(fieldCode(await app.boss.post('/master/customers', { id: randomUUID(), ...customer(finance.userId) }), 'ownerId')).toBe('ownerNoAccess');
    const row = await app.boss.make('customers', customer(sales.userId));
    const move = await app.boss.patch(`/master/customers/${row.id}`, { version: 1, ownerId: warehouse.userId });
    expect(fieldCode(move, 'ownerId')).toBe('ownerNoAccess');
    await app.db.customer.update({ where: { id: row.id }, data: { ownerId: warehouse.userId } });
    expect((await app.boss.patch(`/master/customers/${row.id}`, { version: 1, remark: 'x' })).status).toBe(200);
  });

  it('外加工仓位自动建立、停用和启用时也有操作记录', async () => {
    const row = await app.boss.make('suppliers', supplier({ isSubcontract: true }));
    const location = await app.db.location.findUniqueOrThrow({ where: { supplierId: row.id } });
    const save = async (version: number, isSubcontract: boolean) =>
      expect((await app.boss.patch(`/master/suppliers/${row.id}`, { version, isSubcontract })).status).toBe(200);
    await save(1, false);
    await save(2, true);
    const history = (await app.boss.get(`/master/locations/${location.id}/history`)).body as unknown as Json[];
    expect(history.map((h) => h.action)).toEqual(['ACTIVATE', 'DEACTIVATE', 'CREATE']);
  });

  it('同一国家不能有同名客户,不分大小写', async () => {
    const owner = await bossId();
    await app.boss.make('customers', customer(owner, { name: 'ACME Trading' }));
    const dup = await app.boss.post('/master/customers', {
      id: randomUUID(),
      ...customer(owner, { name: 'acme trading ' }),
    });
    expect(fieldCode(dup, 'name')).toBe('duplicate');
    await app.boss.make('customers', customer(owner, { name: 'ACME Trading', country: 'DE' }));
  });

  it('不能新选停用的资料,原来选着的可以保留', async () => {
    const unit = await app.boss.make('units', { code: 'OLD', nameZh: '旧', nameEn: 'Old', decimals: 0 });
    const row = await app.boss.make('products', product({ unitCode: 'OLD' }));
    await app.boss.post(`/master/units/${unit.id}/active`, { version: 1, active: false });
    expect((await app.boss.patch(`/master/products/${row.id}`, { version: 1, nameEn: 'x' })).status).toBe(200);
    const fresh = await app.boss.post('/master/products', { id: randomUUID(), ...product({ unitCode: 'OLD' }) });
    expect(fieldCode(fresh, 'unitCode')).toBe('referenceInactive');
    const missing = await app.boss.post('/master/products', { id: randomUUID(), ...product({ unitCode: 'NOPE' }) });
    expect(fieldCode(missing, 'unitCode')).toBe('reference');
  });

  it('按重量计的产品不能管序列号;使用中的单位不能改小数位', async () => {
    const serial = await app.boss.post('/master/products', {
      id: randomUUID(),
      ...product({ unitCode: 'KG', trackSerial: true }),
    });
    expect(fieldCode(serial, 'trackSerial')).toBe('serialNeedsWholeUnit');
    await app.boss.make('products', product({ unitCode: 'PCS' }));
    const pcs = await app.db.unit.findUniqueOrThrow({ where: { code: 'PCS' } });
    const change = await app.boss.patch(`/master/units/${pcs.id}`, { version: pcs.version, decimals: 2 });
    expect(fieldCode(change, 'decimals')).toBe('unitInUse');
  });

  it('外加工厂自动对应一个仓位,取消后停用,不能手工改', async () => {
    const row = await app.boss.make('suppliers', supplier({ isSubcontract: true }));
    const location = () => app.db.location.findUniqueOrThrow({ where: { supplierId: row.id } });
    expect(await location()).toMatchObject({ code: row.code, active: true });
    await app.boss.patch(`/master/suppliers/${row.id}`, { version: 1, isSubcontract: false });
    expect((await location()).active).toBe(false);
    await app.boss.patch(`/master/suppliers/${row.id}`, { version: 2, isSubcontract: true });
    const active = await location();
    expect(active.active).toBe(true);
    const edit = await app.boss.patch(`/master/locations/${active.id}`, { version: active.version, code: 'X' });
    expect(edit.status).toBe(422);
    const off = await app.boss.post(`/master/locations/${active.id}/active`, { version: active.version, active: false });
    expect(off.body.code).toBe('systemWarehouse');
    const none = await app.boss.post('/master/suppliers', { id: randomUUID(), ...supplier({ isMaterial: false }) });
    expect(fieldCode(none, 'isMaterial')).toBe('supplierKind');
  });

  it('不同仓库可以有相同仓位编号,同一仓库不行', async () => {
    const [a, b] = [await app.boss.make('warehouses', { code: 'W1', nameZh: '一号仓' }), await app.boss.make('warehouses', { code: 'W2', nameZh: '二号仓' })];
    const bin = await app.boss.make('locations', { warehouseId: a.id, code: 'a-01-01' });
    expect(bin.code).toBe('A-01-01');
    await app.boss.make('locations', { warehouseId: b.id, code: 'A-01-01' });
    const dup = await app.boss.post('/master/locations', { id: randomUUID(), warehouseId: a.id, code: 'A-01-01' });
    expect(fieldCode(dup, 'code')).toBe('duplicate');
    const move = await app.boss.patch(`/master/locations/${bin.id}`, { version: 1, warehouseId: b.id });
    expect(fieldCode(move, 'warehouseId')).toBe('immutable');
  });
});

describe('币种汇率和本位币', () => {
  const rate = (extra: Json) => ({ id: randomUUID(), currencyCode: 'USD', date: '2026-12-01', rate: '7.1', ...extra });

  it('同一天只能有一条有效汇率,作废后可以重录', async () => {
    const first = await app.boss.post('/master/exchange-rates', rate({ rate: '7.12345678' }));
    expect(first.body).toMatchObject({ rate: '7.12345678', date: '2026-12-01', baseCurrencyCode: 'CNY' });
    expect(fieldCode(await app.boss.post('/master/exchange-rates', rate({})), 'date')).toBe('duplicate');
    await app.boss.post(`/master/exchange-rates/${first.body.id}/active`, { version: 1, active: false });
    expect((await app.boss.post('/master/exchange-rates', rate({}))).status).toBe(201);
    const restore = await app.boss.post(`/master/exchange-rates/${first.body.id}/active`, { version: 2, active: true });
    expect(fieldCode(restore, 'date')).toBe('duplicate');
  });

  it('首页的当前汇率:每种外币最新的一条和上一条,作废的不算', async () => {
    const make = (extra: Json) => app.boss.make('exchange-rates', { currencyCode: 'EUR', date: '2026-01-01', rate: '8', ...extra });
    await make({});
    await make({ date: '2026-02-01', rate: '8.10' });
    const gone = await make({ date: '2026-03-01', rate: '80' });
    await app.boss.post(`/master/exchange-rates/${gone.id}/active`, { version: 1, active: false });
    const rows = (await app.boss.get('/current-rates')).body as unknown as Json[];
    expect(rows.filter((r) => r.currencyCode === 'EUR')).toEqual([{ currencyCode: 'EUR', date: '2026-02-01', rate: '8.1', previous: '8' }]);
    expect(rows.find((r) => r.currencyCode === 'USD')).toMatchObject({ rate: '7.1', previous: null });
    expect((await (await app.as('WAREHOUSE')).get('/current-rates')).status).toBe(403);
  });

  it('拦住本位币自己、0、未来日期、不存在的日期和过多小数', async () => {
    const post = (extra: Json) => app.boss.post('/master/exchange-rates', rate(extra));
    expect(fieldCode(await post({ currencyCode: 'CNY' }), 'currencyCode')).toBe('rateIsBase');
    expect(fieldCode(await post({ rate: '0' }), 'rate')).toBe('positive');
    expect(fieldCode(await post({ rate: '7.123456789' }), 'rate')).toBe('scale');
    expect(fieldCode(await post({ date: '2999-01-01' }), 'date')).toBe('futureDate');
    expect(fieldCode(await post({ date: '2026-02-30' }), 'date')).toBe('date');
  });

  it('录单前可以改本位币;锁定后接口和数据库都拒绝', async () => {
    const { lockBaseCurrency } = await import('../src/system/company.js');
    const before = (await app.boss.get('/company')).body;
    const changed = await app.boss.patch('/company', { version: before.version, baseCurrencyCode: 'THB' });
    expect(changed.body).toMatchObject({ baseCurrencyCode: 'THB', nameZh: '测试外贸公司' });

    // 换本位币后,旧汇率不能再改,本位币也不能停用
    const old = await app.db.exchangeRate.findFirstOrThrow({ where: { active: true } });
    const edit = await app.boss.patch(`/master/exchange-rates/${old.id}`, { version: old.version, rate: '5' });
    expect(edit.body.code).toBe('rateOldBase');
    const thb = await app.db.currency.findUniqueOrThrow({ where: { code: 'THB' } });
    const off = await app.boss.post(`/master/currencies/${thb.id}/active`, { version: 1, active: false });
    expect(off.body.code).toBe('baseCurrencyInUse');

    await app.db.$transaction((tx) => lockBaseCurrency(tx));
    const { version } = (await app.boss.get('/company')).body;
    const denied = await app.boss.patch('/company', { version, baseCurrencyCode: 'CNY' });
    expect(fieldCode(denied, 'baseCurrencyCode')).toBe('lockedByDocuments');
    expect((await app.boss.patch('/company', { version, phone: '123' })).status).toBe(200);
    await expect(app.db.company.update({ where: { id: 1 }, data: { baseCurrencyCode: 'CNY' } })).rejects.toThrow();
    const decimals = await app.boss.patch(`/master/currencies/${thb.id}`, { version: 1, decimals: 3 });
    expect(fieldCode(decimals, 'decimals')).toBe('lockedByDocuments');
  });
});

describe('操作记录', () => {
  it('数据库层面不能修改或删除', async () => {
    await expect(app.db.auditLog.updateMany({ data: { userName: 'x' } })).rejects.toThrow();
    await expect(app.db.auditLog.deleteMany()).rejects.toThrow();
  });

  it('按时间筛选使用用户所在时区', async () => {
    await app.db.auditLog.create({
      data: { at: new Date('2020-01-01T18:00:00Z'), userName: 'tz', entity: 'x', entityId: '1', label: 'tz-test', action: 'CREATE', changes: {} },
    });
    // 曼谷(UTC+7)的 1 月 2 日凌晨 1 点
    const query = (day: string) => app.boss.get(`/audit?q=tz-test&from=${day}&to=${day}&tz=-420`);
    expect((await query('2020-01-02')).body.total).toBe(1);
    expect((await query('2020-01-01')).body.total).toBe(0);
  });
});

describe('客户跟进', () => {
  it('到了约好的日期提醒负责人,写了新的就不再提醒;只能作废自己的,别的业务员看不到', async () => {
    const [mine, other] = await Promise.all([app.as('SALES'), app.as('SALES')]);
    const c = await app.boss.make('customers', customer(mine.userId));
    const add = (client: Client, extra: Json = {}) =>
      client.post('/follow-ups', { id: randomUUID(), customerId: c.id, date: '2026-03-01', kind: 'EMAIL', content: '等样品确认', nextDate: '2026-03-10', ...extra });
    const due = async (client: Client, today: string) => (await client.get(`/follow-ups/due?today=${today}`)).body.items.map((r: Json) => r.customerId);

    const id = randomUUID();
    const twice = await Promise.all([add(mine, { id }), add(mine, { id })]);
    expect(twice.map((r) => r.status)).toEqual([201, 201]);
    expect(await due(mine, '2026-03-09')).toEqual([]);
    expect(await due(mine, '2026-03-10')).toEqual([c.id]);
    expect(await due(app.boss, '2026-03-10')).toEqual([]); // 不是负责人,也没写过
    expect((await add(other)).status).toBe(404);
    expect((await other.get(`/follow-ups/customer/${c.id}`)).status).toBe(404);
    expect(fieldCode(await add(mine, { nextDate: '2026-02-01' }), 'nextDate')).toBe('beforeDate');
    expect(fieldCode(await add(mine, { content: ' ' }), 'content')).toBe('required');

    const second = await add(mine, { date: '2026-03-10', nextDate: null, content: '已下单' });
    expect(await due(mine, '2026-04-01')).toEqual([]);
    const gone = await mine.post(`/follow-ups/${second.body.id}/void`, { version: 1 });
    expect(gone.body).toMatchObject({ status: 'VOID', mine: true });
    expect((await mine.post(`/follow-ups/${second.body.id}/void`, { version: 1 })).status).toBe(409);
    expect(await due(mine, '2026-04-01')).toEqual([c.id]);
    const bossOwn = await add(app.boss, { date: '2026-03-02', nextDate: '2026-03-03' });
    expect((await mine.post(`/follow-ups/${bossOwn.body.id}/void`, { version: 1 })).status).toBe(404);
    expect((await mine.get(`/follow-ups/customer/${c.id}`)).body).toHaveLength(3);
    // 总表:作废的不列,老板看得到全部人该联系的,别的业务员看不到
    const page = async (who: Client, query = '') => (await who.get(`/follow-ups?q=${c.code}${query}`)).body as Json;
    const all = await page(app.boss, '&from=2026-03-01&to=2026-03-31');
    expect(all.items.map((f: Json) => f.createdByName).length).toBe(2);
    expect(all.people).toContainEqual({ id: mine.userId, name: expect.any(String), count: 1, customers: 1 });
    expect((await page(app.boss, `&userId=${mine.userId}`)).total).toBe(1);
    expect((await page(app.boss, '&from=2026-03-02')).total).toBe(1);
    expect((await page(app.boss, '&dueOn=2026-03-10')).items).toMatchObject([{ customerId: c.id, nextDate: '2026-03-03' }]);
    expect((await page(app.boss, '&dueOn=2026-03-02')).total).toBe(0);
    expect(await page(other)).toMatchObject({ total: 0, people: [] });
    expect((await (await app.as('PRODUCTION')).get('/follow-ups')).status).toBe(403);
    await expect(app.db.customerFollowUp.delete({ where: { id } })).rejects.toThrow(/locked/);
  });
});

describe('防止撞单', () => {
  it('名称、网站、邮箱像的提醒;看不到的客户不说是哪一家', async () => {
    const [mine, other] = [await app.as('SALES'), await app.as('SALES')];
    const contact = (email: string) => [{ id: randomUUID(), name: 'A', email }];
    const c = await mine.make('customers', customer(mine.userId, {
      name: 'Möller & Söhne Handels GmbH', website: 'https://www.moeller-shop.example/en', contacts: contact('kai@moeller.example'),
    }));
    const p = await mine.make('customers', customer(mine.userId, { contacts: contact('someone.x@gmail.com') }));
    const find = async (who: Client, q: Record<string, string>) => (await who.get(`/similar-customers?${new URLSearchParams(q)}`)).body as Json[];
    const hit = (by: string, name = c.name, id = c.id) => [{ by, active: true, owner: expect.any(String), customer: { id, name } }];
    expect(await find(mine, { name: 'MOLLER & SOHNE HANDELS LTD.' })).toEqual(hit('name'));
    expect(await find(mine, { website: 'moeller-shop.example' })).toEqual(hit('site'));
    expect(await find(mine, { emails: 'new@moeller.example' })).toEqual(hit('site'));
    expect(await find(mine, { emails: 'x@y.example,KAI@moeller.example' })).toEqual(hit('email'));
    expect(await find(mine, { emails: 'another@gmail.com' })).toEqual([]);
    expect(await find(mine, { emails: 'someone.x@gmail.com' })).toEqual(hit('email', p.name, p.id));
    expect(await find(mine, { name: c.name, id: c.id })).toEqual([]);
    expect(await find(mine, { name: 'Co., Ltd.' })).toEqual([]);
    expect(await find(other, { name: c.name })).toEqual([{ by: 'name', active: true, owner: expect.any(String), customer: null }]);
    expect((await (await app.as('WAREHOUSE')).get('/similar-customers?name=x')).status).toBe(403);
  });
});
