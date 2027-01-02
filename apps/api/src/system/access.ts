import { Body, Controller, Get, HttpCode, Injectable, Param, Patch, Post } from '@nestjs/common';
import {
  BOSS_ROLE,
  grantSchema,
  handoverSchema,
  id as idField,
  isSensitive,
  PERMISSIONS,
  roleSchema,
  temporaryPasswordSchema,
  userSchema,
} from '@erp/shared';
import { z } from 'zod';
import { diff, toAuditEntry, writeAudit, type Actor } from '../audit.js';
import { CurrentActor, Need } from '../auth/auth.guard.js';
import { currentGrants } from '../auth/auth.service.js';
import { hashPassword } from '../auth/password.js';
import { Db, lockAccess, type Tx } from '../db.js';
import { AppError, conflict, fieldError, forbidden, notFound, parse } from '../errors.js';
import { canOwnCustomers, ownerRoles } from '../master/registry.js';

const versionInput = z.object({ version: z.number().int().min(1) });
const activeInput = versionInput.extend({ active: z.boolean() });
const createInput = z.object({ id: idField() });

/** 还没到期、没收回的临时授权,包括以后才开始的 */
const openGrants = () =>
  ({
    where: { stoppedAt: null, endsAt: { gt: new Date() } },
    select: { id: true, permissions: true, startsAt: true, endsAt: true, note: true, createdByName: true },
    orderBy: { startsAt: 'asc' },
  }) as const;

const userView = {
  id: true,
  username: true,
  name: true,
  phone: true,
  email: true,
  departmentId: true,
  active: true,
  lockedUntil: true,
  lastLoginAt: true,
  mustChangePassword: true,
  version: true,
  createdAt: true,
  department: { select: { nameZh: true, nameEn: true } },
  roles: { select: { role: { select: { id: true, code: true, nameZh: true, nameEn: true, permissions: true } } } },
  _count: { select: { customers: true, inquiries: { where: { customerId: null, status: { not: 'VOID' } } } } },
} as const;

/** 有敏感权限的角色,以及用着这种角色的账号,只有老板能动 */
const isRestricted = (...roles: { permissions: string[] }[]) => roles.some((r) => r.permissions.some(isSensitive));

/** 操作记录里只比较多了什么、少了什么,不受排列顺序影响 */
const sortPermissions = (permissions: string[]) =>
  [...permissions].sort((a, b) => PERMISSIONS.indexOf(a as never) - PERMISSIONS.indexOf(b as never));

/**
 * 用户和角色。防止越权的规则:
 * 1. 带敏感权限的角色(包括老板)只有老板能建立、修改和分配;用着这些角色的账号,也只有老板能改、停用或重设密码。
 *    否则管理员可以重设财务的密码,登录进去看成本。
 * 2. 不能改自己的角色、不能停用自己、不能改自己所属的角色。老板角色本身谁都不能改。
 * 3. 任何时候至少保留一个启用的老板账号。
 */
@Injectable()
export class AccessService {
  constructor(private readonly db: Db) {}

  async users() {
    const rows = await this.db.user.findMany({ select: { ...userView, grants: openGrants() }, orderBy: { username: 'asc' } });
    return rows.map(({ _count, roles, ...u }) => ({
      ...u,
      roles: roles.map((r) => r.role),
      restricted: isRestricted(...roles.map((r) => r.role), ...u.grants),
      customerCount: _count.customers,
      // 还没有客户资料的询盘;有客户的跟着客户走
      inquiryCount: _count.inquiries,
    }));
  }

  async logins(id: string) {
    await this.requireUser(id);
    const [rows, online] = await Promise.all([
      this.db.loginLog.findMany({ where: { userId: id }, orderBy: { id: 'desc' }, take: 50 }),
      this.db.session.count({ where: { userId: id, expiresAt: { gt: new Date() } } }),
    ]);
    return { online, items: rows.map((r) => ({ ...r, id: String(r.id) })) };
  }

  async history(entity: 'users' | 'roles', id: string) {
    const rows = await this.db.auditLog.findMany({
      where: { entity, entityId: id },
      orderBy: { id: 'desc' },
      take: 200,
    });
    return rows.map(toAuditEntry);
  }

  async createUser(actor: Actor, body: unknown) {
    const { id } = parse(createInput, body);
    const input = parse(userSchema, body);
    const { password } = parse(temporaryPasswordSchema, body);
    const passwordHash = await hashPassword(password);
    await this.db.$transaction(async (tx) => {
      await lockAccess(tx);
      if (await this.alreadyCreated(actor, await tx.user.findUnique({ where: { id } }))) return;
      const roles = await this.loadRoles(tx, input.roleIds, []);
      if (isRestricted(...roles) && !actor.isBoss) throw forbidden();
      const department = await this.loadDepartment(tx, input.departmentId, null);
      await tx.user.create({
        data: {
          id,
          username: input.username,
          name: input.name,
          departmentId: input.departmentId,
          phone: input.phone,
          email: input.email,
          passwordHash,
          createdById: actor.id,
          roles: { create: roles.map((r) => ({ roleId: r.id })) },
        },
      });
      await writeAudit(tx, actor, {
        entity: 'users',
        entityId: id,
        label: input.username,
        action: 'CREATE',
        changes: diff(null, {
          username: input.username,
          name: input.name,
          roles: roles.map((r) => r.code),
          departmentId: department,
          phone: input.phone,
          email: input.email,
        }),
      });
    });
    return { id };
  }

  async updateUser(actor: Actor, id: string, body: unknown) {
    const { version } = parse(versionInput, body);
    await this.changeUser(actor, id, async (tx, user) => {
      if (version !== user.version) throw conflict();
      // 没传的保留原值,所以旧版页面不会清掉它不认识的新字段
      const input = parse(userSchema, { ...user, roleIds: user.roles.map((r) => r.roleId), ...(body as object) });
      const before = user.roles.map((r) => r.role.code).sort();
      const roles = await this.loadRoles(tx, input.roleIds, user.roles.map((r) => r.roleId));
      const after = roles.map((r) => r.code).sort();
      const rolesChanged = before.join() !== after.join();
      const departmentChanged = input.departmentId !== user.departmentId;
      if (rolesChanged && id === actor.id) throw new AppError(422, 'ownRoles');
      // 换部门会改变能看到的客户,所以也不能自己改
      if (departmentChanged && id === actor.id && !actor.isBoss) throw new AppError(422, 'ownRoles');
      if (rolesChanged && !actor.isBoss && isRestricted(...roles)) throw forbidden();
      const department = await this.loadDepartment(tx, input.departmentId, user.departmentId);

      const { username, name, departmentId, phone, email } = input;
      await this.saveUser(tx, id, version, { username, name, departmentId, phone, email });
      if (rolesChanged) {
        await tx.userRole.deleteMany({ where: { userId: id } });
        await tx.userRole.createMany({ data: roles.map((r) => ({ userId: id, roleId: r.id })) });
      }
      return {
        action: 'UPDATE',
        changes: diff(
          {
            username: user.username,
            name: user.name,
            roles: before,
            departmentId: user.department?.nameZh,
            phone: user.phone,
            email: user.email,
          },
          { username, name, roles: after, departmentId: department, phone, email },
        ),
      };
    });
  }

  async setUserActive(actor: Actor, id: string, body: unknown) {
    const { version, active } = parse(activeInput, body);
    if (id === actor.id) throw new AppError(422, 'ownAccount');
    await this.changeUser(actor, id, async (tx, user) => {
      // 停用的部门里不能有启用的用户
      if (active && user.department && !user.department.active) throw new AppError(422, 'userDepartmentInactive');
      await this.saveUser(tx, id, version, { active });
      if (!active) await tx.session.deleteMany({ where: { userId: id } });
      return { action: active ? 'ACTIVATE' : 'DEACTIVATE' };
    });
  }

  async resetPassword(actor: Actor, id: string, body: unknown) {
    const { version } = parse(versionInput, body);
    const passwordHash = await hashPassword(parse(temporaryPasswordSchema, body).password);
    if (id === actor.id) throw new AppError(422, 'ownAccount');
    await this.changeUser(actor, id, async (tx) => {
      await this.saveUser(tx, id, version, {
        passwordHash,
        mustChangePassword: true,
        failedLogins: 0,
        lockedUntil: null,
      });
      await tx.session.deleteMany({ where: { userId: id } });
      return { action: 'RESET_PASSWORD' };
    });
  }

  async unlock(actor: Actor, id: string) {
    await this.changeUser(actor, id, async (tx) => {
      await tx.user.update({ where: { id }, data: { failedLogins: 0, lockedUntil: null } });
      return { action: 'UNLOCK' };
    });
  }

  /** 几天内多给一个人几项权限,例如老板外出时代审批。只有老板能给,到时间自动失效 */
  async grant(actor: Actor, userId: string, body: unknown) {
    if (!actor.isBoss) throw forbidden();
    const { id, permissions, note, ...v } = parse(grantSchema, body);
    const [startsAt, endsAt] = [new Date(v.startsAt), new Date(v.endsAt)];
    if (endsAt <= new Date()) throw fieldError('endsAt', 'grantOver');
    await this.changeUser(actor, userId, async (tx, user) => {
      const same = await tx.temporaryGrant.findUnique({ where: { id } });
      if (same) {
        if (same.userId !== userId || same.createdById !== actor.id) throw conflict();
        return null;
      }
      if (!user.active) throw new AppError(422, 'grantInactive');
      if (user.roles.some((r) => r.role.code === BOSS_ROLE)) throw new AppError(422, 'bossRole');
      await tx.temporaryGrant.create({ data: { id, userId, permissions, startsAt, endsAt, note, createdById: actor.id, createdByName: actor.name } });
      return { action: 'GRANT', changes: diff(null, { permissions, startsAt: v.startsAt, endsAt: v.endsAt, note }) };
    });
    return { id };
  }

  async stopGrant(actor: Actor, userId: string, id: string) {
    if (!actor.isBoss) throw forbidden();
    await this.changeUser(actor, userId, async (tx) => {
      const row = idField().safeParse(id).success ? await tx.temporaryGrant.findFirst({ where: { id, userId } }) : null;
      if (!row) throw notFound();
      if (row.stoppedAt) throw conflict();
      await tx.temporaryGrant.update({ where: { id }, data: { stoppedAt: new Date(), stoppedByName: actor.name } });
      return { action: 'GRANT_STOP', changes: { permissions: [row.permissions, null] } };
    });
  }

  /** 让这个账号在所有设备上退出,例如电脑丢了。不改密码 */
  async forceLogout(actor: Actor, id: string) {
    if (id === actor.id) throw new AppError(422, 'ownAccount');
    await this.changeUser(actor, id, async (tx) => {
      await tx.session.deleteMany({ where: { userId: id } });
      return { action: 'FORCE_LOGOUT' };
    });
  }

  /** 把一个人负责的客户,和还没有客户资料的询盘,全部交给另一个人。客户的报价和订单跟着换人看 */
  async handover(actor: Actor, id: string, body: unknown) {
    const { toUserId } = parse(handoverSchema, body);
    if (toUserId === id) throw fieldError('toUserId', 'handoverSelf');
    const from = await this.requireUser(id);
    return this.db.$transaction(
      async (tx) => {
        await lockAccess(tx);
        const to = await tx.user.findUnique({ where: { id: toUserId }, include: ownerRoles });
        if (!to) throw fieldError('toUserId', 'reference');
        if (!to.active) throw fieldError('toUserId', 'referenceInactive');
        if (!canOwnCustomers(to)) throw fieldError('toUserId', 'ownerNoAccess');
        // 先锁住这些客户,避免同时有人在改其中一个
        await tx.$queryRaw`SELECT id FROM "Customer" WHERE "ownerId" = ${id}::uuid ORDER BY id FOR UPDATE`;
        const customers = await tx.customer.findMany({
          where: { ownerId: id },
          select: { id: true, code: true, name: true },
          orderBy: { code: 'asc' },
        });
        const inquiries = await tx.inquiry.updateManyAndReturn({
          where: { ownerId: id, customerId: null, status: { not: 'VOID' } },
          data: { ownerId: toUserId, version: { increment: 1 } },
          select: { id: true, code: true, companyName: true },
        });
        if (customers.length + inquiries.length === 0) return { moved: 0, inquiries: 0 };
        await tx.customer.updateMany({
          where: { id: { in: customers.map((c) => c.id) } },
          data: { ownerId: toUserId, version: { increment: 1 } },
        });
        await writeAudit(
          tx,
          actor,
          ...customers.map((c) => ({
            entity: 'customers' as const,
            entityId: c.id,
            label: `${c.code} ${c.name}`,
            action: 'UPDATE',
            changes: { ownerId: [from.name, to.name] as [string, string] },
          })),
          ...inquiries.map((q) => ({
            entity: 'inquiries' as const,
            entityId: q.id,
            label: `${q.code} ${q.companyName}`,
            action: 'UPDATE',
            changes: { ownerId: [from.name, to.name] as [string, string] },
          })),
          {
            entity: 'users',
            entityId: id,
            label: from.username,
            action: 'HANDOVER',
            changes: {
              ...(customers.length && { customerCount: [customers.length, 0] as [number, number] }),
              ...(inquiries.length && { inquiryCount: [inquiries.length, 0] as [number, number] }),
              toUserId: [null, to.name],
            },
          },
        );
        return { moved: customers.length, inquiries: inquiries.length };
      },
      { timeout: 30_000 },
    );
  }

  async roles() {
    const rows = await this.db.role.findMany({
      orderBy: { createdAt: 'asc' },
      include: { users: { select: { user: { select: { id: true, name: true, username: true, active: true, grants: { where: currentGrants(new Date()), select: { permissions: true } } } } } } },
    });
    return rows.map(({ users, ...role }) => ({
      ...role,
      userCount: users.length,
      users: users.map(({ user: { grants, ...u } }) => ({ ...u, temporary: [...new Set(grants.flatMap((g) => g.permissions))] })).sort((a, b) => (a.username < b.username ? -1 : 1)),
      restricted: isRestricted(role),
    }));
  }

  async createRole(actor: Actor, body: unknown) {
    const { id } = parse(createInput, body);
    const input = parse(roleSchema, body);
    if (isRestricted(input) && !actor.isBoss) throw forbidden();
    await this.db.$transaction(async (tx) => {
      await lockAccess(tx);
      if (await this.alreadyCreated(actor, await tx.role.findUnique({ where: { id } }))) return;
      await tx.role.create({ data: { ...input, id, createdById: actor.id } });
      await writeAudit(tx, actor, {
        entity: 'roles',
        entityId: id,
        label: input.code,
        action: 'CREATE',
        changes: diff(null, input),
      });
    });
    return { id };
  }

  async updateRole(actor: Actor, id: string, body: unknown) {
    const { version } = parse(versionInput, body);
    await this.changeRole(actor, id, async (tx, role) => {
      if (version !== role.version) throw conflict();
      const input = parse(roleSchema, { ...role, ...(body as object) });
      if (isRestricted(input) && !actor.isBoss) throw forbidden();
      if (input.code !== role.code) throw fieldError('code', 'immutable');
      await this.saveRole(tx, id, version, input);
      return { action: 'UPDATE', changes: diff({ ...role, permissions: sortPermissions(role.permissions) }, input) };
    });
  }

  async setRoleActive(actor: Actor, id: string, body: unknown) {
    const { version, active } = parse(activeInput, body);
    await this.changeRole(actor, id, async (tx) => {
      if (!active && (await tx.userRole.count({ where: { roleId: id } }))) throw new AppError(422, 'roleInUse');
      await this.saveRole(tx, id, version, { active });
      return { action: active ? 'ACTIVATE' : 'DEACTIVATE' };
    });
  }

  private async requireUser(id: string) {
    const user = idField().safeParse(id).success ? await this.db.user.findUnique({ where: { id } }) : null;
    if (!user) throw notFound();
    return user;
  }

  /** 重复点击或网络重试时,同一个 id 只建立一次 */
  private async alreadyCreated(actor: Actor, row: { createdById: string | null } | null) {
    if (row && row.createdById !== actor.id) throw conflict();
    return row !== null;
  }

  private async changeUser(
    actor: Actor,
    id: string,
    change: (tx: Tx, user: NonNullable<Awaited<ReturnType<typeof findUser>>>) => Promise<AuditPart | null>,
  ) {
    if (!idField().safeParse(id).success) throw notFound();
    await this.db.$transaction(async (tx) => {
      await lockAccess(tx);
      const user = await findUser(tx, id);
      if (!user) throw notFound();
      if (isRestricted(...user.roles.map((r) => r.role), ...user.grants) && !actor.isBoss && id !== actor.id) throw forbidden();
      const audit = await change(tx, user);
      if (!audit) return;
      const bosses = await tx.user.count({
        where: { active: true, roles: { some: { role: { code: BOSS_ROLE } } } },
      });
      if (bosses === 0) throw new AppError(422, 'lastBoss');
      await writeAudit(tx, actor, { entity: 'users', entityId: id, label: user.username, ...audit });
    });
  }

  private async changeRole(
    actor: Actor,
    id: string,
    change: (tx: Tx, role: NonNullable<Awaited<ReturnType<typeof findRole>>>) => Promise<AuditPart>,
  ) {
    if (!idField().safeParse(id).success) throw notFound();
    await this.db.$transaction(async (tx) => {
      await lockAccess(tx);
      const role = await findRole(tx, id);
      if (!role) throw notFound();
      if (role.code === BOSS_ROLE) throw new AppError(422, 'bossRole');
      if (!actor.isBoss && role.users.some((u) => u.userId === actor.id)) throw new AppError(422, 'ownRoles');
      if (isRestricted(role) && !actor.isBoss) throw forbidden();
      const audit = await change(tx, role);
      await writeAudit(tx, actor, { entity: 'roles', entityId: id, label: role.code, ...audit });
    });
  }

  private async loadRoles(tx: Tx, ids: string[], current: string[]) {
    const unique = [...new Set(ids)];
    const roles = await tx.role.findMany({ where: { id: { in: unique } } });
    if (roles.length !== unique.length) throw fieldError('roleIds', 'reference');
    if (roles.some((r) => !r.active && !current.includes(r.id))) throw fieldError('roleIds', 'referenceInactive');
    return roles;
  }

  /** 返回部门名称,写进操作记录 */
  private async loadDepartment(tx: Tx, id: string | null, current: string | null) {
    if (!id) return null;
    const department = await tx.department.findUnique({ where: { id } });
    if (!department) throw fieldError('departmentId', 'reference');
    if (!department.active && id !== current) throw fieldError('departmentId', 'referenceInactive');
    return department.nameZh;
  }

  private async saveUser(tx: Tx, id: string, version: number, data: object) {
    const { count } = await tx.user.updateMany({
      where: { id, version },
      data: { ...data, version: { increment: 1 } },
    });
    if (count === 0) throw conflict();
  }

  private async saveRole(tx: Tx, id: string, version: number, data: object) {
    const { count } = await tx.role.updateMany({
      where: { id, version },
      data: { ...data, version: { increment: 1 } },
    });
    if (count === 0) throw conflict();
  }
}

type AuditPart = { action: string; changes?: ReturnType<typeof diff> };

const findUser = (tx: Tx, id: string) =>
  tx.user.findUnique({ where: { id }, include: { roles: { include: { role: true } }, department: true, grants: openGrants() } });
const findRole = (tx: Tx, id: string) => tx.role.findUnique({ where: { id }, include: { users: true } });

@Controller('users')
export class UsersController {
  constructor(private readonly access: AccessService) {}

  @Need('user.view')
  @Get()
  list() {
    return this.access.users();
  }

  @Need('user.edit')
  @Post()
  create(@CurrentActor() actor: Actor, @Body() body: unknown) {
    return this.access.createUser(actor, body);
  }

  @Need('user.edit')
  @Patch(':id')
  @HttpCode(204)
  update(@CurrentActor() actor: Actor, @Param('id') id: string, @Body() body: unknown) {
    return this.access.updateUser(actor, id, body);
  }

  @Need('user.edit')
  @Post(':id/active')
  @HttpCode(204)
  setActive(@CurrentActor() actor: Actor, @Param('id') id: string, @Body() body: unknown) {
    return this.access.setUserActive(actor, id, body);
  }

  @Need('user.edit')
  @Post(':id/password')
  @HttpCode(204)
  resetPassword(@CurrentActor() actor: Actor, @Param('id') id: string, @Body() body: unknown) {
    return this.access.resetPassword(actor, id, body);
  }

  @Need('user.edit')
  @Post(':id/unlock')
  @HttpCode(204)
  unlock(@CurrentActor() actor: Actor, @Param('id') id: string) {
    return this.access.unlock(actor, id);
  }

  @Need('user.edit')
  @Post(':id/logout')
  @HttpCode(204)
  forceLogout(@CurrentActor() actor: Actor, @Param('id') id: string) {
    return this.access.forceLogout(actor, id);
  }

  @Need('user.edit')
  @Post(':id/grants')
  grant(@CurrentActor() actor: Actor, @Param('id') id: string, @Body() body: unknown) {
    return this.access.grant(actor, id, body);
  }

  @Need('user.edit')
  @Post(':id/grants/:grantId/stop')
  @HttpCode(204)
  stopGrant(@CurrentActor() actor: Actor, @Param('id') id: string, @Param('grantId') grantId: string) {
    return this.access.stopGrant(actor, id, grantId);
  }

  @Need('customer.edit', 'customer.viewAll')
  @Post(':id/handover')
  @HttpCode(200)
  handover(@CurrentActor() actor: Actor, @Param('id') id: string, @Body() body: unknown) {
    return this.access.handover(actor, id, body);
  }

  @Need('user.view')
  @Get(':id/logins')
  logins(@Param('id') id: string) {
    return this.access.logins(id);
  }

  @Need('user.view')
  @Get(':id/history')
  history(@Param('id') id: string) {
    return this.access.history('users', id);
  }
}

@Controller('roles')
export class RolesController {
  constructor(private readonly access: AccessService) {}

  @Need('role.view')
  @Get()
  list() {
    return this.access.roles();
  }

  @Need('role.view')
  @Get(':id/history')
  history(@Param('id') id: string) {
    return this.access.history('roles', id);
  }

  @Need('role.edit')
  @Post()
  create(@CurrentActor() actor: Actor, @Body() body: unknown) {
    return this.access.createRole(actor, body);
  }

  @Need('role.edit')
  @Patch(':id')
  @HttpCode(204)
  update(@CurrentActor() actor: Actor, @Param('id') id: string, @Body() body: unknown) {
    return this.access.updateRole(actor, id, body);
  }

  @Need('role.edit')
  @Post(':id/active')
  @HttpCode(204)
  setActive(@CurrentActor() actor: Actor, @Param('id') id: string, @Body() body: unknown) {
    return this.access.setRoleActive(actor, id, body);
  }
}
