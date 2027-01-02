import { randomUUID } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { PASSWORD, useApp } from './helpers.js';

const app = useApp();
const role = async (code: string) => (await app.db.role.findUniqueOrThrow({ where: { code } })).id;

describe('首次设置', () => {
  it('只能成功一次', async () => {
    const res = await app.client().post('/setup', {
      companyNameZh: '别的公司',
      baseCurrencyCode: 'USD',
      username: 'intruder',
      name: 'x',
      password: PASSWORD,
    });
    expect(res).toMatchObject({ status: 409, body: { code: 'alreadySetUp' } });
    expect((await app.client().get('/setup')).body.needed).toBe(false);
  });
});

describe('登录', () => {
  it('没登录时所有业务接口都拒绝', async () => {
    const anonymous = app.client();
    for (const path of ['/auth/me', '/master/customers', '/lookups', '/users', '/roles', '/audit', '/company']) {
      expect((await anonymous.get(path)).status, path).toBe(401);
    }
  });

  it('密码错误和用户不存在返回同样的结果', async () => {
    const wrong = await app.client().login('boss', 'wrong');
    const missing = await app.client().login('nobody', 'wrong');
    expect(wrong).toEqual(missing);
    expect(wrong.status).toBe(401);
  });

  it('改密码时猜当前密码,连错 5 次也锁定并退出', async () => {
    const user = await app.as('SALES');
    const guess = () => user.post('/auth/password', { currentPassword: 'not-this-one', newPassword: 'another-password-9' });
    for (let i = 0; i < 4; i++) expect((await guess()).status).toBe(422);
    expect((await guess()).status).toBe(429);
    expect((await user.get('/auth/me')).status).toBe(401);
  });

  it('连续错 5 次锁定,正确密码也不能登录', async () => {
    await app.as('SALES', 'locked-user');
    for (let i = 0; i < 5; i++) expect((await app.client().login('locked-user', 'bad')).status).toBe(401);
    expect((await app.client().login('locked-user')).status).toBe(429);
    expect(await app.db.auditLog.count({ where: { label: 'locked-user', action: 'LOCKED' } })).toBe(1);
  });

  it('退出后原来的 cookie 失效', async () => {
    const user = await app.as('SALES');
    const { cookie } = user;
    await user.post('/auth/logout');
    user.cookie = cookie;
    expect((await user.get('/auth/me')).status).toBe(401);
  });

  it('临时密码登录后必须先改密码', async () => {
    await app.boss.post('/users', {
      id: randomUUID(),
      username: 'fresh',
      name: '新人',
      roleIds: [await role('SALES')],
      password: 'temporary-pass-1',
    });
    const fresh = app.client();
    expect((await fresh.login('fresh', 'temporary-pass-1')).status).toBe(204);
    expect((await fresh.get('/master/customers')).body.code).toBe('mustChangePassword');
    expect((await fresh.get('/auth/me')).body.mustChangePassword).toBe(true);
    const change = (currentPassword: string, newPassword: string) =>
      fresh.post('/auth/password', { currentPassword, newPassword });
    expect((await change('nope', PASSWORD)).status).toBe(422);
    expect((await change('temporary-pass-1', 'temporary-pass-1')).status).toBe(422);
    expect((await change('temporary-pass-1', 'short')).status).toBe(422);
    expect((await change('temporary-pass-1', PASSWORD)).status).toBe(204);
    expect((await fresh.get('/master/customers')).status).toBe(200);
  });
});

describe('用户和角色', () => {
  it('停用账号立即失效,重设密码也会', async () => {
    const user = await app.as('SALES');
    expect((await app.boss.post(`/users/${user.userId}/active`, { version: 1, active: false })).status).toBe(204);
    expect((await user.get('/auth/me')).status).toBe(401);

    const other = await app.as('SALES');
    await app.boss.post(`/users/${other.userId}/password`, { version: 1, password: 'temporary-pass-2' });
    expect((await other.get('/auth/me')).status).toBe(401);
  });

  it('管理员不能碰老板账号,也不能把自己或别人变成老板', async () => {
    const admin = await app.as('ADMIN');
    const boss = await app.db.user.findUniqueOrThrow({ where: { username: 'boss' } });
    const bossRole = await role('BOSS');
    const edit = { version: 1, username: 'boss', name: 'x', roleIds: [bossRole] };
    expect((await admin.patch(`/users/${boss.id}`, edit)).status).toBe(403);
    expect((await admin.post(`/users/${boss.id}/password`, { version: 1, password: PASSWORD })).status).toBe(403);
    expect((await admin.post(`/users/${boss.id}/active`, { version: 1, active: false })).status).toBe(403);

    const victim = await app.as('SALES');
    const promote = { version: 1, username: 'promoted', name: 'x', roleIds: [bossRole] };
    expect((await admin.patch(`/users/${victim.userId}`, promote)).status).toBe(403);
    expect((await admin.post('/users', { ...promote, id: randomUUID(), password: PASSWORD })).status).toBe(403);
    expect((await admin.patch(`/users/${admin.userId}`, promote)).body.code).toBe('ownRoles');
  });

  it('不能改自己所属的角色,老板角色谁都不能改', async () => {
    const admin = await app.as('ADMIN');
    const patch = { version: 1, permissions: ['customer.view'] };
    expect((await admin.patch(`/roles/${await role('ADMIN')}`, patch)).body.code).toBe('ownRoles');
    expect((await app.boss.patch(`/roles/${await role('BOSS')}`, patch)).body.code).toBe('bossRole');
    const wildcard = { id: randomUUID(), code: 'X', nameZh: 'x', nameEn: 'x', permissions: ['*'] };
    expect((await admin.post('/roles', wildcard)).status).toBe(422);
  });

  it('使用中的角色不能停用;角色权限改动立即生效', async () => {
    const id = randomUUID();
    await app.boss.post('/roles', { id, code: 'TEMP', nameZh: '临时', nameEn: 'Temp', permissions: ['product.view'] });
    const user = await app.as('TEMP');
    expect((await user.get('/master/products')).status).toBe(200);
    expect((await app.boss.post(`/roles/${id}/active`, { version: 1, active: false })).body.code).toBe('roleInUse');
    expect((await app.boss.patch(`/roles/${id}`, { version: 1, permissions: ['basic.view'] })).status).toBe(204);
    expect((await user.get('/master/products')).status).toBe(403);
    expect((await user.get('/master/units')).status).toBe(200);
  });

  it('两个老板同时互相停用,至少留下一个', async () => {
    const second = await app.as('BOSS');
    const first = await app.db.user.findUniqueOrThrow({ where: { username: 'boss' } });
    const results = await Promise.all([
      app.boss.post(`/users/${second.userId}/active`, { version: 1, active: false }),
      second.post(`/users/${first.id}/active`, { version: first.version, active: false }),
    ]);
    expect(results.filter((r) => r.status === 204)).toHaveLength(1);
    const active = await app.db.user.findMany({
      where: { active: true, roles: { some: { role: { code: 'BOSS' } } } },
    });
    expect(active).toHaveLength(1);
  });
});
