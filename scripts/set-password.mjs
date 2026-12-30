// 使用者明确要求时,直接在数据库里给一个已有账号重设密码。用于忘记密码,或接口不接受的短密码。
// 和界面上的“重设密码”一样:解除锁定、让所有设备退出、写操作记录,全部在同一个事务里。不强制登录后改密码。
//   DATABASE_URL=... node scripts/set-password.mjs <数据库名> <apps/api 目录> <用户名> <新密码>
import { createRequire } from 'node:module';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

const [, , database, api, username, password] = process.argv;
const url = process.env.DATABASE_URL ?? '';
if (!password) throw new Error('参数不全');
if (new URL(url).pathname !== `/${database}`) throw new Error('DATABASE_URL 指向的不是这个数据库');

const { Client } = createRequire(join(resolve(api), 'package.json'))('pg');
const { hashPassword } = await import(pathToFileURL(join(resolve(api), 'dist/auth/password.js')).href);
const db = new Client({ connectionString: url });
await db.connect();
try {
  await db.query('BEGIN');
  const { rows } = await db.query(
    `UPDATE "User" SET "passwordHash" = $2, "mustChangePassword" = false, "failedLogins" = 0,
       "lockedUntil" = NULL, version = version + 1, "updatedAt" = now()
     WHERE username = $1 RETURNING id`,
    [username, await hashPassword(password)],
  );
  if (rows.length !== 1) throw new Error(`没有用户名 ${username},没有做任何改动`);
  await db.query('DELETE FROM "Session" WHERE "userId" = $1', [rows[0].id]);
  await db.query(
    `INSERT INTO "AuditLog" ("userName", entity, "entityId", label, action, changes)
     VALUES ('系统维护', 'users', $1, $2, 'RESET_PASSWORD', '{}')`,
    [rows[0].id, username],
  );
  await db.query('COMMIT');
  console.log(`已重设 ${username} 的密码`);
} catch (e) {
  await db.query('ROLLBACK');
  throw e;
} finally {
  await db.end();
}
