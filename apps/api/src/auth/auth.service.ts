import { createHash, randomBytes } from 'node:crypto';
import { Injectable } from '@nestjs/common';
import { BOSS_ROLE, type Me } from '@erp/shared';
import type { Request, Response } from 'express';
import { writeAudit, type Actor } from '../audit.js';
import { config } from '../config.js';
import { Db } from '../db.js';
import { AppError, fieldError } from '../errors.js';
import type { Prisma } from '../generated/prisma/client.js';
import { DUMMY_HASH, hashPassword, verifyPassword } from './password.js';

const COOKIE = 'erp_session';
const MAX_FAILURES = 5;
const LOCK_MINUTES = 15;
const SESSION_MS = config.sessionHours * 3600_000;

const sessionId = (token: string) => createHash('sha256').update(token).digest('hex');

const readToken = (request: Request) =>
  request.headers.cookie
    ?.split(';')
    .map((c) => c.trim())
    .find((c) => c.startsWith(`${COOKIE}=`))
    ?.slice(COOKIE.length + 1);

const cookieOptions = {
  httpOnly: true,
  sameSite: 'strict',
  secure: config.cookieSecure,
  path: '/',
} as const;

const withRoles = { roles: { include: { role: true }, where: { role: { active: true } } } } as const;
/** 现在有效的临时授权 */
export const currentGrants = (now: Date) => ({ stoppedAt: null, startsAt: { lte: now }, endsAt: { gt: now } });

@Injectable()
export class AuthService {
  constructor(private readonly db: Db) {}

  /** 每次请求都从数据库读取权限,所以停用账号或调整角色立即生效 */
  async resolve(request: Request) {
    const token = readToken(request);
    if (!token) return null;
    const session = await this.db.session.findUnique({
      where: { id: sessionId(token) },
      include: { user: { include: { ...withRoles, grants: { where: currentGrants(new Date()), select: { permissions: true } } } } },
    });
    if (!session || session.expiresAt <= new Date() || !session.user.active) return null;

    // 一直在用就自动续期,最多每小时写一次
    if (session.expiresAt.getTime() - Date.now() < SESSION_MS - 3600_000) {
      await this.db.session.updateMany({
        where: { id: session.id },
        data: { expiresAt: new Date(Date.now() + SESSION_MS) },
      });
    }

    const { user } = session;
    const actor: Actor = {
      id: user.id,
      name: user.name,
      permissions: [...new Set([...user.roles.flatMap((r) => r.role.permissions), ...user.grants.flatMap((g) => g.permissions)])],
      isBoss: user.roles.some((r) => r.role.code === BOSS_ROLE),
      departmentId: user.departmentId,
    };
    return { actor, mustChangePassword: user.mustChangePassword };
  }

  async login(username: string, password: string, request: Request, response: Response) {
    const user = await this.db.user.findUnique({ where: { username } });
    const valid = await verifyPassword(password, user?.passwordHash ?? DUMMY_HASH);
    if (!user || !user.active) throw new AppError(401, 'badCredentials');
    if (user.lockedUntil && user.lockedUntil > new Date()) throw new AppError(429, 'locked');

    const attempt = { ip: request.ip ?? '', userAgent: (request.headers['user-agent'] ?? '').slice(0, 300) };
    if (!valid) {
      await this.countFailure(user, { logins: { create: { ...attempt, success: false } } });
      throw new AppError(401, 'badCredentials');
    }

    await this.db.user.update({
      where: { id: user.id },
      data: {
        failedLogins: 0,
        lockedUntil: null,
        lastLoginAt: new Date(),
        logins: { create: { ...attempt, success: true } },
      },
    });
    await this.startSession(user.id, response);
  }

  /** 记一次密码错误,连错太多次就锁住。返回有没有锁 */
  private async countFailure(user: { id: string; name: string; username: string }, more: Prisma.UserUpdateInput = {}) {
    const { failedLogins } = await this.db.user.update({ where: { id: user.id }, data: { failedLogins: { increment: 1 }, ...more } });
    if (failedLogins < MAX_FAILURES) return false;
    await this.db.$transaction(async (tx) => {
      await tx.user.update({
        where: { id: user.id },
        data: { failedLogins: 0, lockedUntil: new Date(Date.now() + LOCK_MINUTES * 60_000) },
      });
      await writeAudit(tx, user, { entity: 'users', entityId: user.id, label: user.username, action: 'LOCKED' });
    });
    return true;
  }

  async startSession(userId: string, response: Response) {
    const token = randomBytes(32).toString('base64url');
    await this.db.session.deleteMany({ where: { userId, expiresAt: { lte: new Date() } } });
    await this.db.session.create({
      data: { id: sessionId(token), userId, expiresAt: new Date(Date.now() + SESSION_MS) },
    });
    // 不设过期时间:关闭浏览器即失效,服务器端另有 12 小时期限
    response.cookie(COOKIE, token, cookieOptions);
  }

  async logout(request: Request, response: Response) {
    const token = readToken(request);
    if (token) await this.db.session.deleteMany({ where: { id: sessionId(token) } });
    response.clearCookie(COOKIE, cookieOptions);
  }

  async changePassword(actor: Actor, current: string, next: string, response: Response) {
    const user = await this.db.user.findUniqueOrThrow({ where: { id: actor.id } });
    if (!(await verifyPassword(current, user.passwordHash))) {
      // 有人用没锁屏的电脑来猜密码时,和登录一样会锁,并且马上退出
      if (await this.countFailure(user)) {
        await this.db.session.deleteMany({ where: { userId: user.id } });
        throw new AppError(429, 'locked');
      }
      throw fieldError('currentPassword', 'wrongPassword');
    }
    if (current === next) throw fieldError('newPassword', 'samePassword');
    const passwordHash = await hashPassword(next);
    await this.db.$transaction(async (tx) => {
      await tx.user.update({ where: { id: user.id }, data: { passwordHash, mustChangePassword: false, failedLogins: 0 } });
      await tx.session.deleteMany({ where: { userId: user.id } }); // 其他设备上的登录一并失效
      await writeAudit(tx, actor, {
        entity: 'users',
        entityId: user.id,
        label: user.username,
        action: 'CHANGE_PASSWORD',
      });
    });
    await this.startSession(user.id, response);
  }

  async me(actor: Actor): Promise<Me> {
    const [user, company] = await Promise.all([
      this.db.user.findUniqueOrThrow({ where: { id: actor.id } }),
      this.db.company.findUniqueOrThrow({ where: { id: 1 } }),
    ]);
    return {
      id: user.id,
      username: user.username,
      name: user.name,
      locale: user.locale === 'en' ? 'en' : 'zh',
      mustChangePassword: user.mustChangePassword,
      permissions: actor.permissions,
      isBoss: actor.isBoss,
      departmentId: actor.departmentId,
      company: {
        nameZh: company.nameZh,
        nameEn: company.nameEn,
        baseCurrencyCode: company.baseCurrencyCode,
        quotationRemark: company.quotationRemark,
        orderRemark: company.orderRemark,
      },
    };
  }

  setLocale(actor: Actor, locale: string) {
    return this.db.user.update({ where: { id: actor.id }, data: { locale }, select: { locale: true } });
  }
}
