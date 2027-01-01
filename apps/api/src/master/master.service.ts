import { Injectable } from '@nestjs/common';
import { can, id as idField, RESOURCES, type Permission, type ResourceKey } from '@erp/shared';
import { z } from 'zod';
import { diff, toAuditEntry, writeAudit, type Actor } from '../audit.js';
import { Db, type Tx } from '../db.js';
import { AppError, conflict, fieldError, forbidden, isUniqueViolation, notFound, parse } from '../errors.js';
import { Prisma } from '../generated/prisma/client.js';
import { RULES, type Row } from './registry.js';

const listQuery = z.object({
  page: z.coerce.number().int().min(1).max(1_000_000).default(1),
  pageSize: z.coerce.number().int().min(1).max(100).default(20),
  q: z.string().trim().max(100).default(''),
  active: z.enum(['true', 'false', 'all']).default('true'),
});
const versionInput = z.object({ version: z.number().int().min(1) });
const createInput = z.object({ id: idField() });
const activeInput = versionInput.extend({ active: z.boolean() });

type Action = 'view' | 'edit';

/** 只有日期、没有时间的字段 */
const DAYS = new Set(['date', 'effectiveFrom']);

/** 数据库类型转成接口格式:Decimal → 字符串,日期 → YYYY-MM-DD */
const serialize = (row: Row): Row =>
  Object.fromEntries(
    Object.entries(row).map(([key, value]) => {
      if (value instanceof Prisma.Decimal) return [key, value.toFixed()];
      if (value instanceof Date) return [key, DAYS.has(key) ? value.toISOString().slice(0, 10) : value.toISOString()];
      return [key, value];
    }),
  );

const toDatabase = (input: Row): Row =>
  Object.fromEntries(Object.entries(input).map(([key, value]) => [key, DAYS.has(key) ? new Date(`${value}T00:00:00Z`) : value]));

/** 所有基础资料共用的读写流程。各资料的特殊规则写在 registry.ts */
@Injectable()
export class MasterService {
  constructor(private readonly db: Db) {}

  /** take 给导出用:不分页,从头取这么多条 */
  async list(resource: ResourceKey, actor: Actor, query: Row, take?: number) {
    const rules = this.authorize(resource, actor, 'view');
    const { page, pageSize, q, active } = parse(listQuery, query);

    const where: Row = { AND: [rules.scope?.(actor) ?? {}] };
    if (active !== 'all') where.active = active === 'true';
    if (q) where.OR = rules.search.map((field): Row => ({ [field]: { contains: q, mode: 'insensitive' } }));
    if (q && rules.contactsIn) where.OR.push({ id: { in: await this.byContact(rules.contactsIn, q) } });
    for (const field of rules.filters ?? []) {
      const value = query[field];
      if (typeof value !== 'string' || value === '') continue;
      if (field.endsWith('Id') && !idField().safeParse(value).success) throw fieldError(field, 'invalid');
      where.AND.push({ [field]: value === 'true' ? true : value === 'false' ? false : value });
    }

    const model = this.model(this.db, resource);
    const [items, total] = await Promise.all([
      model.findMany({
        where,
        include: rules.include,
        orderBy: [...rules.orderBy, { id: 'asc' }],
        skip: take ? 0 : (page - 1) * pageSize,
        take: take ?? pageSize,
      }),
      model.count({ where }),
    ]);
    return { items: items.map(serialize), total };
  }

  async get(resource: ResourceKey, actor: Actor, id: string, client: Db | Tx = this.db) {
    this.authorize(resource, actor, 'view');
    return this.find(client, resource, actor, id);
  }

  async history(resource: ResourceKey, actor: Actor, id: string) {
    await this.get(resource, actor, id);
    const rows = await this.db.auditLog.findMany({
      where: { entity: resource, entityId: id },
      orderBy: { id: 'desc' },
      take: 200,
    });
    return rows.map(toAuditEntry);
  }

  /** id 由前端在打开表单时生成,所以重复点击或网络重试只会建立一条 */
  async create(resource: ResourceKey, actor: Actor, body: unknown) {
    const rules = this.authorize(resource, actor, 'edit');
    const { id } = parse(createInput, body);
    const input = this.validate(resource, body);

    const alreadyCreated = async () => {
      const row = await this.model(this.db, resource).findUnique({ where: { id } });
      if (!row) return null;
      if (row.createdById !== actor.id) throw conflict();
      return this.find(this.db, resource, actor, id);
    };

    const existing = await alreadyCreated();
    if (existing) return existing;
    try {
      return await this.db.$transaction(async (tx) => {
        const labels = await this.checkReferences(tx, resource, input, null);
        const extra = await rules.beforeSave?.({ tx, actor, input, existing: null });
        const prefix = RESOURCES[resource].codePrefix;
        if (prefix && !input.code) input.code = await this.nextCode(tx, resource, prefix);

        await this.model(tx, resource).create({
          data: { ...toDatabase(input), ...extra, id, createdById: actor.id },
        });
        const row = await this.find(tx, resource, actor, id);
        await rules.afterChange?.({ tx, actor, row });
        await writeAudit(tx, actor, {
          entity: resource,
          entityId: id,
          label: rules.label(row),
          action: 'CREATE',
          changes: diff(null, { ...input, ...labels.after }),
        });
        return row;
      });
    } catch (e) {
      // 同一个请求同时到达两次:后到的返回先建好的那条
      const created = isUniqueViolation(e) ? await alreadyCreated() : null;
      if (created) return created;
      throw e;
    }
  }

  /** 只传要改的字段;没传的保留原值,所以旧版页面不会清掉它不认识的新字段 */
  async update(resource: ResourceKey, actor: Actor, id: string, body: unknown) {
    const rules = this.authorize(resource, actor, 'edit');
    const { version } = parse(versionInput, body);

    return this.db.$transaction(async (tx) => {
      const existing = await this.find(tx, resource, actor, id);
      // 先比对版本:拿旧内容去做其他检查,只会得到让人误解的提示
      if (version !== existing.version) throw conflict();
      const input = this.validate(resource, { ...existing, ...(body as Row) });
      for (const field of ['code', ...(rules.immutable ?? [])]) {
        if (field === 'code' && !input.code && existing.code) input.code = existing.code;
        if (field in input && input[field] !== existing[field]) throw fieldError(field, 'immutable');
      }
      const labels = await this.checkReferences(tx, resource, input, existing);
      const extra = await rules.beforeSave?.({ tx, actor, input, existing });

      const before = Object.fromEntries(Object.keys(input).map((k) => [k, existing[k]]));
      const changes = diff({ ...before, ...labels.before }, { ...input, ...labels.after });
      if (Object.keys(changes).length === 0) return existing;

      await this.save(tx, resource, id, version, { ...toDatabase(input), ...extra });
      const row = await this.find(tx, resource, actor, id);
      await rules.afterChange?.({ tx, actor, row });
      await writeAudit(tx, actor, {
        entity: resource,
        entityId: id,
        label: rules.label(row),
        action: 'UPDATE',
        changes,
      });
      return row;
    });
  }

  async setActive(resource: ResourceKey, actor: Actor, id: string, body: unknown) {
    const rules = this.authorize(resource, actor, 'edit');
    const { version, active } = parse(activeInput, body);

    return this.db.$transaction(async (tx) => {
      const existing = await this.find(tx, resource, actor, id);
      if (version !== existing.version) throw conflict();
      if (existing.active === active) return existing;
      await rules.beforeSetActive?.({ tx, existing, active });
      await this.save(tx, resource, id, version, { active });
      const row = await this.find(tx, resource, actor, id);
      await rules.afterChange?.({ tx, actor, row });
      await writeAudit(tx, actor, {
        entity: resource,
        entityId: id,
        label: rules.label(row),
        action: active ? 'ACTIVATE' : 'DEACTIVATE',
      });
      return row;
    });
  }

  /** 收到邮件或电话时,按联系人找是哪家。电话只比数字,空格和横线不一样也找得到 */
  private async byContact(table: 'Customer' | 'Supplier', q: string) {
    const like = `%${q.replace(/[\\%_]/g, '\\$&')}%`;
    const digits = /^[\d\s()+./-]+$/.test(q) ? q.replace(/\D/g, '') : '';
    const rows = await this.db.$queryRaw<{ id: string }[]>`
      SELECT id FROM ${Prisma.raw(`"${table}"`)} WHERE EXISTS (
        SELECT 1 FROM jsonb_array_elements(contacts) c
        WHERE c->>'name' ILIKE ${like} OR c->>'email' ILIKE ${like}
           OR (${digits.length >= 5} AND regexp_replace(c->>'phone', '\\D', '', 'g') LIKE ${`%${digits}%`}))
      LIMIT 1000`;
    return rows.map((r) => r.id);
  }

  private authorize(resource: ResourceKey, actor: Actor, action: Action) {
    const permission = `${RESOURCES[resource].permission}.${action}` as Permission;
    if (!can(actor.permissions, permission)) throw forbidden();
    return RULES[resource];
  }

  private model(client: Db | Tx, resource: ResourceKey): any {
    return client[RULES[resource].model as 'customer'];
  }

  private validate(resource: ResourceKey, body: unknown): Row {
    return parse(RESOURCES[resource].schema as z.ZodType<Row>, body);
  }

  private async find(client: Db | Tx, resource: ResourceKey, actor: Actor, id: string): Promise<Row> {
    if (!idField().safeParse(id).success) throw notFound();
    const rules = RULES[resource];
    const row = await this.model(client, resource).findFirst({
      where: { AND: [{ id }, rules.scope?.(actor) ?? {}] },
      include: rules.include,
    });
    if (!row) throw notFound();
    return serialize(row);
  }

  /** 版本号对上才写入;两个人同时保存时,后保存的会被拒绝而不是覆盖 */
  private async save(tx: Tx, resource: ResourceKey, id: string, version: number, data: Row) {
    const { count } = await this.model(tx, resource).updateMany({
      where: { id, version },
      data: { ...data, version: { increment: 1 } },
    });
    if (count === 0) throw conflict();
  }

  /** 引用的资料必须存在;新选的必须是启用状态,原来就选着的可以保留 */
  private async checkReferences(tx: Tx, resource: ResourceKey, input: Row, existing: Row | null) {
    const before: Row = {};
    const after: Row = {};
    for (const [field, ref] of Object.entries(RULES[resource].references ?? {})) {
      const find = (value: unknown): Promise<Row | null> =>
        value ? (tx[ref.model as 'user'] as any).findUnique({ where: { [ref.key]: value } }) : Promise.resolve(null);
      const target = await find(input[field]);
      if (input[field]) {
        if (!target) throw fieldError(field, 'reference');
        if (!target.active && existing?.[field] !== input[field]) throw fieldError(field, 'referenceInactive');
      }
      after[field] = target?.[ref.label] ?? null;
      if (existing) {
        before[field] =
          existing[field] === input[field] ? after[field] : ((await find(existing[field]))?.[ref.label] ?? null);
      }
    }
    return { before, after };
  }

  private async nextCode(tx: Tx, resource: ResourceKey, prefix: string) {
    for (;;) {
      const [row] = await tx.$queryRaw<{ last: number }[]>`
        INSERT INTO "NumberSequence" (key, last) VALUES (${resource}, 1)
        ON CONFLICT (key) DO UPDATE SET last = "NumberSequence".last + 1
        RETURNING last`;
      if (!row) throw new AppError(500, 'server');
      const code = `${prefix}${String(row.last).padStart(5, '0')}`;
      // 跳过已被手工占用的编号
      if (!(await this.model(tx, resource).findUnique({ where: { code } }))) return code;
    }
  }
}
