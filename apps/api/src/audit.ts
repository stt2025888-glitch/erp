import type { AuditEntity, AuditEntry } from '@erp/shared';
import type { Tx } from './db.js';
import type { AuditLog } from './generated/prisma/client.js';

export interface Actor {
  id: string;
  name: string;
  permissions: string[];
  isBoss: boolean;
  departmentId: string | null;
}

export type Changes = Record<string, [unknown, unknown]>;

const isEmpty = (v: unknown) =>
  v === null || v === undefined || v === '' || (Array.isArray(v) && v.length === 0);

/** 数据库的 jsonb 会重排字段顺序,所以比较前先按名称排序,否则没改过的联系人也会被当成有改动 */
const canonical = (value: unknown) =>
  JSON.stringify(value, (_, v: unknown) =>
    v && typeof v === 'object' && !Array.isArray(v)
      ? Object.fromEntries(Object.entries(v).sort(([a], [b]) => (a < b ? -1 : 1)))
      : v,
  );

/** 逐字段比较;新建时 before 传 null,只记录填了值的字段 */
export function diff(before: Record<string, unknown> | null, after: Record<string, unknown>): Changes {
  const changes: Changes = {};
  for (const key of Object.keys(after)) {
    const from = before ? (before[key] ?? null) : null;
    const to = after[key] ?? null;
    if (canonical(from) === canonical(to)) continue;
    if (!before && isEmpty(to)) continue;
    changes[key] = [from, to];
  }
  return changes;
}

/**
 * 必须和业务数据在同一个事务里写入,保证“改了就一定有记录”。
 * entity 要先在 shared/audit.ts 登记谁能看它的记录。
 */
export async function writeAudit(
  tx: Tx,
  actor: Pick<Actor, 'id' | 'name'>,
  ...entries: { entity: AuditEntity; entityId: string; label: string; action: string; changes?: Changes }[]
) {
  await tx.auditLog.createMany({
    data: entries.map((entry) => ({
      userId: actor.id,
      userName: actor.name,
      entity: entry.entity,
      entityId: entry.entityId,
      label: entry.label,
      action: entry.action,
      changes: (entry.changes ?? {}) as object,
    })),
  });
}

export const toAuditEntry = (row: AuditLog): AuditEntry => ({
  id: String(row.id),
  at: row.at.toISOString(),
  userName: row.userName,
  entity: row.entity,
  entityId: row.entityId,
  label: row.label,
  action: row.action,
  changes: row.changes as unknown as Changes,
});
