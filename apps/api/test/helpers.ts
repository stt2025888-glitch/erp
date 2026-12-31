import 'reflect-metadata';
import { randomUUID } from 'node:crypto';
import type { AddressInfo } from 'node:net';
import { afterAll, beforeAll } from 'vitest';
import type { Db } from '../src/db.js';
import { admin, databaseUrl, TEMPLATE } from './global-setup.js';

export const PASSWORD = 'correct-horse-1';
export type Json = Record<string, any>;

export class Client {
  cookie = '';
  constructor(private readonly base: string) {}

  async call(method: string, path: string, body?: unknown) {
    const res = await fetch(`${this.base}/api${path}`, {
      method,
      headers: { ...(body !== undefined && { 'content-type': 'application/json' }), cookie: this.cookie },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const set = res.headers.getSetCookie()[0];
    if (set) this.cookie = set.split(';')[0] ?? '';
    const text = await res.text();
    return { status: res.status, body: (text && res.headers.get('content-type')?.includes('json') ? JSON.parse(text) : null) as Json };
  }
  /** 直接上传一个文件 */
  async raw(path: string, content: Buffer, type = 'application/pdf') {
    const res = await fetch(`${this.base}/api${path}`, { method: 'POST', headers: { 'content-type': type, cookie: this.cookie }, body: new Uint8Array(content) });
    return { status: res.status, body: (await res.json()) as Json };
  }
  get = (path: string) => this.call('GET', path);
  post = (path: string, body: unknown = {}) => this.call('POST', path, body);
  patch = (path: string, body: unknown) => this.call('PATCH', path, body);
  login = (username: string, password = PASSWORD) => this.post('/auth/login', { username, password });

  /** 建立一条基础资料,不成功就让测试失败 */
  async make(resource: string, input: Json): Promise<Json> {
    const res = await this.post(`/master/${resource}`, { id: randomUUID(), ...input });
    if (res.status !== 201) throw new Error(`${resource}: ${res.status} ${JSON.stringify(res.body)}`);
    return res.body;
  }
}

/** 启动真实的后端和一个独立数据库,通过 HTTP 测试 */
export function useApp() {
  const name = `erp_test_${randomUUID().replaceAll('-', '')}`;
  const ctx = {} as {
    db: Db;
    client: () => Client;
    boss: Client;
    /** 新建用户并以其身份登录(已改过临时密码) */
    as: (role: string, username?: string) => Promise<Client & { userId: string }>;
  };
  let close: () => Promise<void> = async () => {};

  beforeAll(async () => {
    await admin(`CREATE DATABASE ${name} TEMPLATE ${TEMPLATE}`);
    process.env.DATABASE_URL = databaseUrl(name);
    const { createApp } = await import('../src/app.js');
    const { Db } = await import('../src/db.js');
    const app = await createApp();
    await app.listen(0);
    close = () => app.close();
    const base = `http://127.0.0.1:${(app.getHttpServer().address() as AddressInfo).port}`;
    ctx.db = app.get(Db);
    ctx.client = () => new Client(base);
    ctx.boss = ctx.client();
    const setup = await ctx.boss.post('/setup', {
      companyNameZh: '测试外贸公司',
      baseCurrencyCode: 'CNY',
      username: 'boss',
      name: '老板',
      password: PASSWORD,
    });
    if (setup.status !== 204) throw new Error(JSON.stringify(setup.body));

    ctx.as = async (role, username = `${role.toLowerCase()}-${randomUUID().slice(0, 8)}`) => {
      const { id: roleId } = await ctx.db.role.findUniqueOrThrow({ where: { code: role } });
      const userId = randomUUID();
      const temporary = 'temporary-pass-1';
      const res = await ctx.boss.post('/users', {
        id: userId,
        username,
        name: username,
        roleIds: [roleId],
        password: temporary,
      });
      if (res.status !== 201) throw new Error(JSON.stringify(res.body));
      const client = ctx.client();
      await client.login(username, temporary);
      await client.post('/auth/password', { currentPassword: temporary, newPassword: PASSWORD });
      return Object.assign(client, { userId });
    };
  });

  afterAll(async () => {
    await close();
    await admin(`DROP DATABASE IF EXISTS ${name} WITH (FORCE)`);
  });
  return ctx;
}

export const customer = (ownerId: string, extra: Json = {}): Json => ({
  name: `Customer ${randomUUID()}`,
  country: 'US',
  currencyCode: 'USD',
  ownerId,
  ...extra,
});
export const supplier = (extra: Json = {}): Json => ({
  name: `供应商 ${randomUUID()}`,
  country: 'CN',
  currencyCode: 'CNY',
  ...extra,
});
export const product = (extra: Json = {}): Json => ({
  type: 'FINISHED',
  nameZh: '不锈钢水杯',
  unitCode: 'PCS',
  ...extra,
});
