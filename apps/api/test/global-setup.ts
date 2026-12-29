import { execFileSync } from 'node:child_process';
import pg from 'pg';

// 每次测试都从空数据库跑一遍全部迁移,做成模板;每个测试文件再各自复制一份,互不影响。
export const ADMIN_URL = process.env.TEST_DATABASE_URL ?? 'postgresql://erp:erp@localhost:5432/postgres';
export const TEMPLATE = 'erp_test_template';

export async function admin(sql: string) {
  const client = new pg.Client({ connectionString: ADMIN_URL });
  await client.connect();
  try {
    await client.query(sql);
  } finally {
    await client.end();
  }
}

export const databaseUrl = (name: string) => {
  const url = new URL(ADMIN_URL);
  url.pathname = `/${name}`;
  return url.toString();
};

export default async function setup() {
  await admin(`DROP DATABASE IF EXISTS ${TEMPLATE} WITH (FORCE)`);
  await admin(`CREATE DATABASE ${TEMPLATE}`);
  execFileSync('npx', ['prisma', 'migrate', 'deploy'], {
    cwd: new URL('..', import.meta.url),
    env: { ...process.env, DATABASE_URL: databaseUrl(TEMPLATE) },
    stdio: 'pipe',
  });
}
