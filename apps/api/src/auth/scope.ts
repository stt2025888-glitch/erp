import { can, type Permission } from '@erp/shared';
import type { Actor } from '../audit.js';

// 数据范围:有负责人的资料,每个人能看到哪些行。所有模块都用这里的函数,不要各写各的。
//
// 资料的表里要有 ownerId 字段和 owner 关系,权限清单里要有 X.viewDept 和 X.viewAll。
//   没有这两个权限   只看自己负责的
//   X.viewDept      看本部门同事负责的(没分部门的人,仍然只看自己的)
//   X.viewAll       看所有人的

type Scoped = Permission extends infer P ? (P extends `${infer S}.viewDept` ? S : never) : never;
export type OwnerScope = { ownerId?: string; owner?: { departmentId: string } };

/** 放进 Prisma 查询条件里,例如 where: { AND: [ownerScope(actor, 'customer'), 其他条件] } */
export function ownerScope(actor: Actor, subject: Scoped): OwnerScope {
  if (can(actor.permissions, `${subject}.viewAll`)) return {};
  if (actor.departmentId && can(actor.permissions, `${subject}.viewDept`)) {
    return { owner: { departmentId: actor.departmentId } };
  }
  return { ownerId: actor.id };
}
