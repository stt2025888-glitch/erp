import { randomUUID } from 'node:crypto';
import { Reflector } from '@nestjs/core';
import { describe, expect, it } from 'vitest';
import { PERMISSIONS } from '@erp/shared';
import { customer, PASSWORD, useApp, type Client, type Json } from './helpers.js';

const app = useApp();
const role = async (code: string) => (await app.db.role.findUniqueOrThrow({ where: { code } })).id;
const user = (id: string) => app.db.user.findUniqueOrThrow({ where: { id } });

const makeRole = async (client: Client, permissions: string[]) => {
  const id = randomUUID();
  const code = `R${id.slice(0, 8).toUpperCase()}`;
  const res = await client.post('/roles', { id, code, nameZh: code, nameEn: code, permissions });
  return { id, code, status: res.status };
};
const makeDepartment = () => {
  const code = `D${randomUUID().slice(0, 8).toUpperCase()}`;
  return app.boss.make('departments', { code, nameZh: `部门${code}`, nameEn: code });
};
const newUser = (roleIds: string[], extra: Json = {}) => ({
  id: randomUUID(),
  username: `u-${randomUUID().slice(0, 8)}`,
  name: '同事',
  roleIds,
  password: 'temporary-pass-1',
  ...extra,
});
const setDepartment = async (userId: string, departmentId: string | null) =>
  expect((await app.boss.patch(`/users/${userId}`, { version: (await user(userId)).version, departmentId })).status).toBe(204);

describe('敏感权限只有老板能给', () => {
  it('管理员不能建立、分配或修改带敏感权限的角色', async () => {
    const admin = await app.as('ADMIN');
    for (const p of ['bom.cost', 'sales.margin', 'sales.approve', 'order.complete', 'customer.viewAll', 'customer.viewDept', 'customer.credit', 'user.edit', 'role.edit']) {
      expect((await makeRole(admin, [p])).status, p).toBe(403);
    }
    const plain = await makeRole(admin, ['product.view']);
    expect(plain.status).toBe(201);
    expect((await admin.patch(`/roles/${plain.id}`, { version: 1, permissions: ['bom.cost'] })).status).toBe(403);
    expect((await admin.patch(`/roles/${plain.id}`, { version: 1, permissions: ['product.edit'] })).status).toBe(204);
    // 不能把敏感角色改小,也不能停用
    const finance = await role('FINANCE');
    expect((await admin.patch(`/roles/${finance}`, { version: 1, permissions: [] })).status).toBe(403);
    expect((await admin.post('/users', newUser([finance]))).status).toBe(403);
    expect((await admin.post('/users', newUser([await role('SALES')]))).status).toBe(201);
  });

  it('管理员不能动财务的账号,否则重设密码就能登录进去看成本', async () => {
    const admin = await app.as('ADMIN');
    const finance = await app.as('FINANCE');
    const at = `/users/${finance.userId}`;
    expect((await admin.post(`${at}/password`, { version: 1, password: PASSWORD })).status).toBe(403);
    expect((await admin.patch(at, { version: 1, username: 'mine' })).status).toBe(403);
    expect((await admin.post(`${at}/active`, { version: 1, active: false })).status).toBe(403);
    expect((await admin.post(`${at}/logout`)).status).toBe(403);
    expect((await finance.get('/auth/me')).status).toBe(200);
    const other = await app.as('ADMIN');
    expect((await admin.post(`/users/${other.userId}/password`, { version: 1, password: PASSWORD })).status).toBe(403);
    const list = (await admin.get('/users')).body as unknown as Json[];
    expect(list.find((u) => u.id === finance.userId)).toMatchObject({ restricted: true });
  });

  it('可以改自己的电话,但不能改自己的角色和部门', async () => {
    const admin = await app.as('ADMIN');
    const department = await makeDepartment();
    const at = `/users/${admin.userId}`;
    expect((await admin.patch(at, { version: 1, phone: '081' })).status).toBe(204);
    expect((await admin.patch(at, { version: 2, departmentId: department.id })).body.code).toBe('ownRoles');
    expect((await admin.patch(at, { version: 2, roleIds: [await role('SALES')] })).body.code).toBe('ownRoles');
  });
});

describe('部门和数据范围', () => {
  it('业务员只看自己的,主管看本部门的,别的部门看不到', async () => {
    const lead = await makeRole(app.boss, ['customer.edit', 'customer.viewDept', 'quotation.edit', 'order.edit']);
    const [asia, europe] = [await makeDepartment(), await makeDepartment()];
    const [a, b, c, boss1, noDept] = [
      await app.as('SALES'),
      await app.as('SALES'),
      await app.as('SALES'),
      await app.as(lead.code),
      await app.as(lead.code),
    ];
    for (const id of [a.userId, b.userId, boss1.userId]) await setDepartment(id, asia.id);
    await setDepartment(c.userId, europe.id);
    const ofA = await a.make('customers', customer(a.userId));
    const ofB = await b.make('customers', customer(b.userId));
    const ofC = await c.make('customers', customer(c.userId));
    const ofNoDept = await noDept.make('customers', customer(noDept.userId));

    const seen = async (client: Client, path = '/master/customers') => {
      const { body } = await client.get(path);
      return ((Array.isArray(body) ? body : body.items) as Json[]).map((x) => x.id).sort();
    };
    expect(await seen(a)).toEqual([ofA.id]);
    expect(await seen(boss1)).toEqual([ofA.id, ofB.id].sort());
    // 没分部门的主管只看自己的,不会看到所有没分部门的人的客户
    expect(await seen(noDept)).toEqual([ofNoDept.id]);
    expect((await boss1.get(`/master/customers/${ofC.id}`)).status).toBe(404);
    expect(await seen(boss1, '/sales/quotations/options/customers')).toEqual([ofA.id, ofB.id].sort());

    // 主管可以在本部门内转移负责人,不能转到别的部门
    const move = (ownerId: string, version: number) => boss1.patch(`/master/customers/${ofA.id}`, { version, ownerId });
    expect((await move(c.userId, 1)).body.fields).toEqual([{ path: 'ownerId', code: 'departmentCustomersOnly' }]);
    expect((await move(b.userId, 1)).status).toBe(200);
    expect(await seen(a)).toEqual([]);

    // 换了部门立即生效
    await setDepartment(boss1.userId, europe.id);
    expect(await seen(boss1)).toEqual([ofC.id]);
  });

  it('部门停用后,原来在里面的停用账号要先换部门才能启用', async () => {
    const department = await makeDepartment();
    const sales = await app.as('SALES');
    await setDepartment(sales.userId, department.id);
    const setActive = async (active: boolean) =>
      app.boss.post(`/users/${sales.userId}/active`, { version: (await user(sales.userId)).version, active });
    expect((await setActive(false)).status).toBe(204);
    expect((await app.boss.post(`/master/departments/${department.id}/active`, { version: 1, active: false })).status).toBe(200);
    expect((await setActive(true)).body.code).toBe('userDepartmentInactive');
    await setDepartment(sales.userId, null);
    expect((await setActive(true)).status).toBe(204);
  });

  it('不能把客户移交给看不到客户的人', async () => {
    const [from, warehouse] = [await app.as('SALES'), await app.as('WAREHOUSE')];
    await from.make('customers', customer(from.userId));
    const res = await app.boss.post(`/users/${from.userId}/handover`, { toUserId: warehouse.userId });
    expect(res.body.fields).toEqual([{ path: 'toUserId', code: 'ownerNoAccess' }]);
    expect(await app.db.customer.count({ where: { ownerId: from.userId } })).toBe(1);
  });

  it('还有人的部门不能停用,停用的部门不能新选', async () => {
    const department = await makeDepartment();
    const sales = await app.as('SALES');
    await setDepartment(sales.userId, department.id);
    const off = () => app.boss.post(`/master/departments/${department.id}/active`, { version: 1, active: false });
    expect((await off()).body.code).toBe('departmentInUse');
    await setDepartment(sales.userId, null);
    expect((await off()).status).toBe(200);
    const res = await app.boss.post('/users', newUser([await role('SALES')], { departmentId: department.id }));
    expect(res.body.fields).toEqual([{ path: 'departmentId', code: 'referenceInactive' }]);
    expect((await sales.get('/master/departments')).status).toBe(403);
  });
});

describe('客户移交', () => {
  it('全部交给另一个人,每个客户都有记录,正在编辑的人会得到提示', async () => {
    const [from, to] = [await app.as('SALES'), await app.as('SALES')];
    const mine = [await from.make('customers', customer(from.userId)), await from.make('customers', customer(from.userId))];
    const at = `/users/${from.userId}/handover`;
    expect((await from.post(at, { toUserId: to.userId })).status).toBe(403);
    expect((await (await app.as('ADMIN')).post(at, { toUserId: to.userId })).status).toBe(403);
    expect((await app.boss.post(at, { toUserId: from.userId })).status).toBe(422);
    expect(await app.boss.post(at, { toUserId: to.userId })).toMatchObject({ status: 200, body: { moved: 2 } });
    expect((await app.boss.post(at, { toUserId: to.userId })).body.moved).toBe(0);

    expect((await from.get('/master/customers')).body.total).toBe(0);
    expect((await to.get('/master/customers')).body.total).toBe(2);
    expect((await to.patch(`/master/customers/${mine[0]!.id}`, { version: 1, website: 'x' })).status).toBe(409);
    const history = (await to.get(`/master/customers/${mine[0]!.id}/history`)).body as unknown as Json[];
    expect(history[0]).toMatchObject({ action: 'UPDATE', changes: { ownerId: [(await user(from.userId)).name, (await user(to.userId)).name] } });
    const log = (await app.boss.get(`/users/${from.userId}/history`)).body as unknown as Json[];
    expect(log[0]).toMatchObject({ action: 'HANDOVER', changes: { customerCount: [2, 0] } });
  });

  it('还没有客户的询盘也一起交,作废的不动', async () => {
    const [from, to] = [await app.as('SALES'), await app.as('SALES')];
    const inquiry = async () => {
      const id = randomUUID();
      const res = await from.post('/inquiries', { id, date: '2026-06-01', replyBy: '2026-06-02', companyName: 'New Co', need: 'cups' });
      expect(res.status).toBe(201);
      return id;
    };
    const [open, voided] = [await inquiry(), await inquiry()];
    expect((await from.post(`/inquiries/${voided}/void`, { version: 1, reason: 'x' })).status).toBe(200);
    const users = (await app.boss.get('/users')).body as unknown as Json[];
    expect(users.find((u) => u.id === from.userId)).toMatchObject({ customerCount: 0, inquiryCount: 1 });
    const res = await app.boss.post(`/users/${from.userId}/handover`, { toUserId: to.userId });
    expect(res.body).toEqual({ moved: 0, inquiries: 1 });
    expect((await from.get(`/inquiries/${open}`)).status).toBe(404);
    expect((await to.get(`/inquiries/${open}`)).body).toMatchObject({ version: 2 });
    expect((await to.get(`/inquiries/${voided}`)).status).toBe(404);
  });

  it('不能交给已停用的账号', async () => {
    const [from, to] = [await app.as('SALES'), await app.as('SALES')];
    await app.boss.post(`/users/${to.userId}/active`, { version: 1, active: false });
    const res = await app.boss.post(`/users/${from.userId}/handover`, { toUserId: to.userId });
    expect(res.body.fields).toEqual([{ path: 'toUserId', code: 'referenceInactive' }]);
  });
});

describe('账号安全', () => {
  it('登录成功和失败都有记录,不能修改', async () => {
    const sales = await app.as('SALES', 'log-user');
    await app.client().login('log-user', 'wrong');
    const { body } = await app.boss.get(`/users/${sales.userId}/logins`);
    expect(body.items.map((x: Json) => x.success)).toEqual([false, true]);
    expect(body.online).toBe(1);
    expect((await user(sales.userId)).lastLoginAt).not.toBeNull();
    expect((await sales.get(`/users/${sales.userId}/logins`)).status).toBe(403);
    await expect(app.db.loginLog.deleteMany({ where: { userId: sales.userId } })).rejects.toThrow();
  });

  it('可以解锁,也可以让一个账号在所有设备上退出', async () => {
    const sales = await app.as('SALES', 'unlock-user');
    for (let i = 0; i < 5; i++) await app.client().login('unlock-user', 'bad');
    expect((await app.client().login('unlock-user')).status).toBe(429);
    expect((await app.boss.post(`/users/${sales.userId}/unlock`)).status).toBe(204);
    const again = app.client();
    expect((await again.login('unlock-user')).status).toBe(204);

    expect((await app.boss.post(`/users/${sales.userId}/logout`)).status).toBe(204);
    expect((await sales.get('/auth/me')).status).toBe(401);
    expect((await again.get('/auth/me')).status).toBe(401);
    expect((await again.login('unlock-user')).status).toBe(204);
  });

  it('重复提交新建用户或角色只会建立一个;版本不对不能保存', async () => {
    const input = newUser([await role('SALES')]);
    const results = await Promise.all([app.boss.post('/users', input), app.boss.post('/users', input)]);
    expect(results.map((r) => r.status)).toEqual([201, 201]);
    expect(await app.db.auditLog.count({ where: { entityId: input.id } })).toBe(1);

    const body = { id: randomUUID(), code: 'TWICE', nameZh: 'x', nameEn: 'x', permissions: [] };
    expect((await app.boss.post('/roles', body)).status).toBe(201);
    expect((await app.boss.post('/roles', body)).status).toBe(201);
    expect((await app.boss.patch(`/roles/${body.id}`, { version: 9, nameZh: 'y' })).status).toBe(409);
    expect((await app.boss.patch(`/users/${input.id}`, { version: 9, name: 'y' })).status).toBe(409);
  });

  it('旧版页面只传原来的字段时,不会清掉部门和电话', async () => {
    const department = await makeDepartment();
    const input = newUser([await role('SALES')], { departmentId: department.id, phone: '0812345678' });
    await app.boss.post('/users', input);
    const { username, roleIds } = input;
    expect((await app.boss.patch(`/users/${input.id}`, { version: 1, username, name: '改名', roleIds })).status).toBe(204);
    expect(await user(input.id)).toMatchObject({ name: '改名', departmentId: department.id, phone: '0812345678' });
  });
});

describe('操作记录和接口权限', () => {
  it('只看得到自己有权限看的那些资料的记录', async () => {
    const sales = await app.as('SALES');
    await sales.make('customers', customer(sales.userId));
    const entities = async (client: Client) =>
      new Set(((await client.get('/audit?pageSize=100')).body.items as Json[]).map((e) => e.entity));
    expect(await entities(app.boss)).toContain('customers');
    const seen = await entities(await app.as('ADMIN')); // 系统管理员看不到客户
    expect(seen).toContain('users');
    expect(seen).not.toContain('customers');
    expect((await (await app.as('ADMIN')).get('/audit?entity=customers')).body.total).toBe(0);
  });

  it('数据库里预设角色的权限都在清单里', async () => {
    for (const r of await app.db.role.findMany({ where: { code: { not: 'BOSS' } } })) {
      expect(r.permissions.filter((p) => !(PERMISSIONS as readonly string[]).includes(p)), r.code).toEqual([]);
    }
  });

  it('没标明权限的接口,连老板也用不了', async () => {
    const { AuthGuard, Need, SignedIn } = await import('../src/auth/auth.guard.js');
    class Sample {
      forgotten() {}
      signedIn() {}
      both() {}
    }
    const mark = (name: 'signedIn' | 'both', decorator: MethodDecorator) =>
      decorator(Sample.prototype, name, Object.getOwnPropertyDescriptor(Sample.prototype, name)!);
    mark('signedIn', SignedIn());
    mark('both', Need('customer.view', 'customer.viewAll'));
    const call = (name: keyof Sample, permissions: string[]) =>
      new AuthGuard(new Reflector(), {
        resolve: async () => ({ actor: { permissions }, mustChangePassword: false }),
      } as never).canActivate({
        getHandler: () => Sample.prototype[name],
        getClass: () => Sample,
        switchToHttp: () => ({ getRequest: () => ({}) }),
      } as never);
    await expect(call('forgotten', ['*'])).rejects.toThrow('没有标明');
    expect(await call('signedIn', [])).toBe(true);
    await expect(call('both', ['customer.view'])).rejects.toMatchObject({ status: 403 });
    expect(await call('both', ['customer.view', 'customer.viewAll'])).toBe(true);
  });
});

describe('临时授权', () => {
  it('只有老板能给;时间到了才有、过了就没有;能提前收回;拿着敏感临时权限的账号管理员不能动', async () => {
    const admin = await app.as('ADMIN');
    const sales = await app.as('SALES');
    const made = { id: sales.userId };
    const at = (days: number) => new Date(Date.now() + days * 86_400_000).toISOString();
    const body = { id: randomUUID(), permissions: ['sales.approve'], startsAt: at(0), endsAt: at(3), note: '出差' };
    const give = (extra: Json = {}, client: Client = app.boss, to = made.id) => client.post(`/users/${to}/grants`, { ...body, ...extra });
    const now = async () => ((await sales.get('/auth/me')).body.permissions as string[]).includes('sales.approve');
    expect((await give({}, admin)).status).toBe(403);
    expect((await give({}, sales)).status).toBe(403);
    expect((await give({ permissions: ['user.edit'] })).status).toBe(422);
    expect((await give({ permissions: ['*'] })).status).toBe(422);
    expect((await give({ startsAt: at(-3), endsAt: at(-1) })).body.fields[0].code).toBe('grantOver');
    expect((await give({ endsAt: at(200) })).body.fields[0].code).toBe('range');
    // 以后才开始的:现在还没有,但账号已经只有老板能动
    const later = randomUUID();
    expect((await give({ id: later, startsAt: at(1) })).status).toBe(201);
    expect(await now()).toBe(false);
    expect((await admin.post(`/users/${made.id}/password`, { version: (await user(made.id)).version, password: 'temporary-pass-2' })).status).toBe(403);
    expect((await Promise.all([give(), give()])).map((r) => r.status)).toEqual([201, 201]);
    expect(await app.db.auditLog.count({ where: { entityId: made.id, action: 'GRANT' } })).toBe(2);
    expect(await now()).toBe(true);
    const listed = (await app.boss.get('/users')).body.find((u: Json) => u.id === made.id);
    expect(listed).toMatchObject({ restricted: true, grants: [{ id: body.id }, { id: later }] });
    const roles = (await app.boss.get('/roles')).body as Json[];
    expect(roles.find((r) => r.code === 'SALES')!.users.find((u: Json) => u.id === made.id).temporary).toContain('sales.approve');
    await expect(app.db.temporaryGrant.update({ where: { id: body.id }, data: { endsAt: new Date(at(50)) } })).rejects.toThrow(/locked/);
    expect((await admin.post(`/users/${made.id}/grants/${body.id}/stop`, {})).status).toBe(403);
    expect((await app.boss.post(`/users/${made.id}/grants/${body.id}/stop`, {})).status).toBe(204);
    expect((await app.boss.post(`/users/${made.id}/grants/${body.id}/stop`, {})).status).toBe(409);
    expect(await now()).toBe(false);
    // 过期的自动没有
    await app.db.temporaryGrant.create({ data: { id: randomUUID(), userId: made.id, permissions: ['sales.approve'], startsAt: new Date(at(-3)), endsAt: new Date(at(-1)), createdById: made.id, createdByName: 'x' } });
    expect(await now()).toBe(false);
  });
});
