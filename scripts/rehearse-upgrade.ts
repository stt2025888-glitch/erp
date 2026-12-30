/**
 * 升级演练:把数据库复制一份,在副本上执行全部待上线的迁移,
 * 然后逐表核对升级前就有的字段,内容必须一字不差、行数只能不变。正式库只读不写。
 * 只有三处允许不同:迁移可以给角色增加权限(不能减少)、新增预设角色,并为此新增操作记录(旧记录不能变)。
 *
 *   DATABASE_URL=postgresql://…/erp npm run rehearse
 *
 * 需要 pg_dump、psql,以及建立数据库的权限。
 */
import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import pg from 'pg';

const source = process.env.DATABASE_URL;
if (!source) throw new Error('DATABASE_URL is required');
const copyName = `erp_rehearsal_${Date.now()}`;
const copyUrl = new URL(source);
copyUrl.pathname = `/${copyName}`;
const copy = copyUrl.toString();

type Shape = Map<string, string[]>;

async function withClient<T>(url: string, run: (c: pg.Client) => Promise<T>) {
  const client = new pg.Client({ connectionString: url });
  await client.connect();
  try {
    return await run(client);
  } finally {
    await client.end();
  }
}

const readShape = (c: pg.Client) =>
  c
    .query<{ table: string; columns: string[] }>(
      `SELECT c.table_name AS table, array_agg(c.column_name::text ORDER BY c.column_name) AS columns
       FROM information_schema.columns c JOIN information_schema.tables t USING (table_schema, table_name)
       WHERE c.table_schema = 'public' AND t.table_type = 'BASE TABLE' AND c.table_name <> '_prisma_migrations'
       GROUP BY 1`,
    )
    .then((r): Shape => new Map(r.rows.map((x) => [x.table, x.columns])));

/** 增加权限时会跟着变的字段,另外用 readPermissions 核对 */
const ROLE_GRANT_COLUMNS = ['permissions', 'version', 'updatedAt'];
const readPermissions = (c: pg.Client) =>
  c
    .query<{ code: string; permissions: string[] }>('SELECT code, permissions FROM "Role"')
    .then((r) => new Map(r.rows.map((x) => [x.code, x.permissions])));

/** 每张表的行数和内容指纹,只看 shape 里列出的字段 */
async function fingerprint(c: pg.Client, shape: Shape, lastAuditId: string, roles: string[]) {
  const result = new Map<string, string>();
  for (const [table, columns] of shape) {
    const compared = table === 'Role' ? columns.filter((x) => !ROLE_GRANT_COLUMNS.includes(x)) : columns;
    const where =
      table === 'AuditLog' ? `WHERE id <= ${lastAuditId}` : table === 'Role' ? 'WHERE code = ANY($1)' : '';
    const fields = compared.map((x) => `"${x}"::text`).join(', ');
    try {
      const { rows } = await c.query(
        `SELECT count(*) || ' rows ' || coalesce(sum(hashtextextended(ROW(${fields})::text, 0)::numeric), 0) AS f FROM "${table}" ${where}`,
        table === 'Role' ? [roles] : [],
      );
      result.set(table, rows[0].f);
    } catch (e) {
      result.set(table, `unreadable: ${(e as Error).message}`); // 表或字段被删掉了
    }
  }
  return result;
}

const work = mkdtempSync(join(tmpdir(), 'erp-rehearsal-'));
let failed = false;
try {
  const dump = join(work, 'dump.sql');
  execFileSync('pg_dump', ['--no-owner', '--no-privileges', '-f', dump, source]);
  await withClient(source, (c) => c.query(`CREATE DATABASE ${copyName}`));
  execFileSync('psql', ['-q', '-v', 'ON_ERROR_STOP=1', '-f', dump, copy], { stdio: ['ignore', 'ignore', 'inherit'] });

  const shape = await withClient(copy, readShape);
  const lastAuditId = await withClient(copy, (c) =>
    c.query<{ id: string }>('SELECT coalesce(max(id), 0)::text AS id FROM "AuditLog"').then((r) => r.rows[0]!.id),
  );
  const oldPermissions = await withClient(copy, readPermissions);
  const oldRoles = [...oldPermissions.keys()];
  const before = await withClient(copy, (c) => fingerprint(c, shape, lastAuditId, oldRoles));
  execFileSync('npm', ['run', 'db:migrate'], {
    env: { ...process.env, DATABASE_URL: copy },
    stdio: 'inherit',
    shell: process.platform === 'win32', // Windows 上的 npm 是 .cmd 文件,必须经过命令行
  });
  const after = await withClient(copy, (c) => fingerprint(c, shape, lastAuditId, oldRoles));
  const newPermissions = await withClient(copy, readPermissions);

  for (const [table, value] of before) {
    const same = after.get(table) === value;
    if (!same) failed = true;
    console.log(`${same ? 'OK  ' : 'DIFF'} ${table}: ${value}${same ? '' : ` -> ${after.get(table)}`}`);
  }
  for (const [code, old] of oldPermissions) {
    const now = newPermissions.get(code) ?? [];
    const lost = old.filter((p) => !now.includes(p));
    if (lost.length) failed = true;
    const added = now.filter((p) => !old.includes(p));
    if (lost.length || added.length) {
      console.log(`${lost.length ? 'DIFF' : 'OK  '} 角色 ${code}: 新增权限 [${added}] 减少权限 [${lost}]`);
    }
  }
  const created = [...newPermissions.keys()].filter((code) => !oldPermissions.has(code));
  if (created.length) console.log(`OK   新增角色 [${created}]`);
} finally {
  await withClient(source, (c) => c.query(`DROP DATABASE IF EXISTS ${copyName} WITH (FORCE)`));
  rmSync(work, { recursive: true, force: true });
}
console.log(failed ? '\n旧数据有变化,不能上线。' : '\n旧数据完全一致,可以上线。');
process.exit(failed ? 1 : 0);
