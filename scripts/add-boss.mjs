// 使用者明确要求时,直接在数据库里加一个老板账号。用于接口不接受的短密码。
// 只新增:用户名已经存在就停下来,不改任何已有账号。账号和操作记录在同一个事务里写。
//   DATABASE_URL=... node scripts/add-boss.mjs <数据库名> <apps/api 目录> <用户名> <姓名> <密码>
import { randomUUID } from 'node:crypto';
import { createRequire } from 'node:module';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

const [, , database, api, username, name, password] = process.argv;
const url = process.env.DATABASE_URL ?? '';
if (!password) throw new Error('参数不全');
if (new URL(url).pathname !== `/${database}`) throw new Error('DATABASE_URL 指向的不是这个数据库');

const { Client } = createRequire(join(resolve(api), 'package.json'))('pg');
const { hashPassword } = await import(pathToFileURL(join(resolve(api), 'dist/auth/password.js')).href);
const db = new Client({ connectionString: url });
await db.connect();
try {
  await db.query('BEGIN');
  if ((await db.query('SELECT 1 FROM "User" WHERE lower(username) = $1', [username])).rowCount) {
    throw new Error(`用户名 ${username} 已经存在,没有做任何改动`);
  }
  const id = randomUUID();
  await db.query(
    `INSERT INTO "User" (id, username, name, "passwordHash", "mustChangePassword", "updatedAt")
     VALUES ($1, $2, $3, $4, false, now())`,
    [id, username, name, await hashPassword(password)],
  );
  const role = await db.query(
    `INSERT INTO "UserRole" ("userId", "roleId") SELECT $1, id FROM "Role" WHERE code = 'BOSS'`,
    [id],
  );
  if (role.rowCount !== 1) throw new Error('找不到老板角色');
  const changes = { username: [null, username], name: [null, name], roles: [null, ['BOSS']] };
  await db.query(
    `INSERT INTO "AuditLog" ("userName", entity, "entityId", label, action, changes)
     VALUES ('系统维护', 'users', $1, $2, 'CREATE', $3)`,
    [id, username, JSON.stringify(changes)],
  );
  await db.query('COMMIT');
  console.log(`已新增账号 ${username}`);
} catch (e) {
  await db.query('ROLLBACK');
  throw e;
} finally {
  await db.end();
}
