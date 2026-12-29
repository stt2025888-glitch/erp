import { Body, Controller, Get, HttpCode, Injectable, Param, Patch, Post } from '@nestjs/common';
import { BOSS_ROLE, id as idField, roleSchema, temporaryPasswordSchema, userSchema } from '@erp/shared';
import { z } from 'zod';
import { diff, writeAudit, type Actor } from '../audit.js';
import { CurrentActor, Need } from '../auth/auth.guard.js';
import { hashPassword } from '../auth/password.js';
import { Db, type Tx } from '../db.js';
import { AppError, conflict, fieldError, forbidden, notFound, parse } from '../errors.js';

const versionInput = z.object({ version: z.number().int().min(1) });
const activeInput = versionInput.extend({ active: z.boolean() });
const createInput = z.object({ id: idField() });

const userView = {
  id: true,
  username: true,
  name: true,
  active: true,
  lockedUntil: true,
  mustChangePassword: true,
  version: true,
  createdAt: true,
  roles: { select: { role: { select: { id: true, code: true, nameZh: true, nameEn: true } } } },
} as const;

/**
 * 用户和角色。防止越权的规则:
 * 1. 只有老板能新增、修改老板账号,或给人老板角色;老板角色本身不能改。
 * 2. 不能改自己的角色、不能停用自己、不能改自己所属的角色。
 * 3. 任何时候至少保留一个启用的老板账号。
 */
@Injectable()
export class AccessService {
  constructor(private readonly db: Db) {}

  async users() {
    const rows = await this.db.user.findMany({ select: userView, orderBy: { username: 'asc' } });
    return rows.map((u) => ({ ...u, roles: u.roles.map((r) => r.role) }));
  }

  async createUser(actor: Actor, body: unknown) {
    const { id } = parse(createInput, body);
    const input = parse(userSchema, body);
    const { password } = parse(temporaryPasswordSchema, body);
    const passwordHash = await hashPassword(password);
    await this.db.$transaction(async (tx) => {
      const roles = await this.loadRoles(tx, input.roleIds, []);
      if (roles.some((r) => r.code === BOSS_ROLE) && !actor.isBoss) throw forbidden();
      await tx.user.create({
        data: {
          id,
          username: input.username,
          name: input.name,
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
        changes: diff(null, { username: input.username, name: input.name, roles: roles.map((r) => r.code) }),
      });
    });
    return { id };
  }

  async updateUser(actor: Actor, id: string, body: unknown) {
    const { version } = parse(versionInput, body);
    const input = parse(userSchema, body);
    await this.changeUser(actor, id, async (tx, user) => {
      const before = user.roles.map((r) => r.role.code).sort();
      const roles = await this.loadRoles(tx, input.roleIds, user.roles.map((r) => r.roleId));
      const after = roles.map((r) => r.code).sort();
      const rolesChanged = before.join() !== after.join();
      if (rolesChanged && id === actor.id) throw new AppError(422, 'ownRoles');
      if (rolesChanged && !actor.isBoss && after.includes(BOSS_ROLE)) throw forbidden();

      await this.saveUser(tx, id, version, { username: input.username, name: input.name });
      if (rolesChanged) {
        await tx.userRole.deleteMany({ where: { userId: id } });
        await tx.userRole.createMany({ data: roles.map((r) => ({ userId: id, roleId: r.id })) });
      }
      return {
        action: 'UPDATE',
        changes: diff(
          { username: user.username, name: user.name, roles: before },
          { username: input.username, name: input.name, roles: after },
        ),
      };
    });
  }

  async setUserActive(actor: Actor, id: string, body: unknown) {
    const { version, active } = parse(activeInput, body);
    if (id === actor.id) throw new AppError(422, 'ownAccount');
    await this.changeUser(actor, id, async (tx) => {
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

  async roles() {
    const rows = await this.db.role.findMany({
      orderBy: { createdAt: 'asc' },
      include: { _count: { select: { users: true } } },
    });
    return rows.map(({ _count, ...role }) => ({ ...role, userCount: _count.users }));
  }

  async createRole(actor: Actor, body: unknown) {
    const { id } = parse(createInput, body);
    const input = parse(roleSchema, body);
    await this.db.$transaction(async (tx) => {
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
      const input = parse(roleSchema, { ...role, ...(body as object) });
      if (input.code !== role.code) throw fieldError('code', 'immutable');
      await this.saveRole(tx, id, version, input);
      return { action: 'UPDATE', changes: diff(role, input) };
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

  private async changeUser(
    actor: Actor,
    id: string,
    change: (tx: Tx, user: NonNullable<Awaited<ReturnType<typeof findUser>>>) => Promise<AuditPart>,
  ) {
    if (!idField().safeParse(id).success) throw notFound();
    await this.db.$transaction(async (tx) => {
      await lockAccess(tx);
      const user = await findUser(tx, id);
      if (!user) throw notFound();
      if (user.roles.some((r) => r.role.code === BOSS_ROLE) && !actor.isBoss) throw forbidden();
      const audit = await change(tx, user);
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
  tx.user.findUnique({ where: { id }, include: { roles: { include: { role: true } } } });
const findRole = (tx: Tx, id: string) => tx.role.findUnique({ where: { id }, include: { users: true } });
/** 账号和角色的改动逐个执行,否则两个老板同时互相停用会一个都不剩 */
const lockAccess = (tx: Tx) => tx.$executeRaw`SELECT pg_advisory_xact_lock(2)`;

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
}

@Controller('roles')
export class RolesController {
  constructor(private readonly access: AccessService) {}

  @Need('role.view')
  @Get()
  list() {
    return this.access.roles();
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
