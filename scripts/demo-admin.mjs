// 只给演示系统用:加一个用户名和密码都是 admin 的老板账号,方便试用。
// 正式系统的密码至少 10 个字符,这么短的密码接口不接受,所以账号走正式接口建立,密码直接写进演示库。
// 数据库名不是 erp_demo 就拒绝运行。在 DATABASE_URL 指向 erp_demo 的环境里:
//   node scripts/demo-admin.mjs http://127.0.0.1:3002 <boss 的密码> <apps/api 目录>
import { randomUUID } from 'node:crypto';
import { createRequire } from 'node:module';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

const [, , base, bossPassword, api] = process.argv;
const url = process.env.DATABASE_URL ?? '';
if (!api || !url || new URL(url).pathname !== '/erp_demo') throw new Error('只能用在演示数据库 erp_demo 上');

const { Client } = createRequire(join(resolve(api), 'package.json'))('pg');
const { hashPassword } = await import(pathToFileURL(join(resolve(api), 'dist/auth/password.js')).href);

const call = async (path, body, cookie) => {
  const res = await fetch(`${base}/api${path}`, {
    method: body ? 'POST' : 'GET',
    headers: { ...(cookie && { cookie }), ...(body && { 'content-type': 'application/json' }) },
    body: body && JSON.stringify(body),
  });
  if (!res.ok) throw new Error(`${path} → ${res.status} ${await res.text()}`);
  return res;
};
const login = async (username, password) =>
  (await call('/auth/login', { username, password })).headers.getSetCookie()[0].split(';')[0];

const db = new Client({ connectionString: url });
await db.connect();
try {
  const boss = await login('boss', bossPassword);
  const { nameZh } = await (await call('/company', null, boss)).json();
  if (!nameZh.includes('模拟数据')) throw new Error('这个网址不是演示系统');
  if ((await db.query(`SELECT 1 FROM "User" WHERE username = 'admin'`)).rowCount === 0) {
    const roles = await (await call('/roles', null, boss)).json();
    await call(
      '/users',
      {
        id: randomUUID(),
        username: 'admin',
        name: '演示管理员',
        roleIds: [roles.find((r) => r.code === 'BOSS').id],
        password: randomUUID(),
      },
      boss,
    );
  }
  const { rowCount } = await db.query(
    `UPDATE "User" SET "passwordHash" = $1, "mustChangePassword" = false, "updatedAt" = now()
     WHERE username = 'admin'`,
    [await hashPassword('admin')],
  );
  const me = await (await call('/auth/me', null, await login('admin', 'admin'))).json();
  console.log(`更新 ${rowCount} 个账号;admin 登录成功,老板权限: ${me.isBoss},要改密码: ${me.mustChangePassword}`);
} finally {
  await db.end();
}
