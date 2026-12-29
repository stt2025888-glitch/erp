import {
  createParamDecorator,
  Injectable,
  SetMetadata,
  type CanActivate,
  type ExecutionContext,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { can, type Permission } from '@erp/shared';
import type { Request } from 'express';
import type { Actor } from '../audit.js';
import { AppError, forbidden } from '../errors.js';
import { AuthService } from './auth.service.js';

const PUBLIC = 'public';
const NEED = 'need';
const ALLOW_TEMPORARY = 'allowTemporaryPassword';

/** 不登录也能访问 */
export const Public = () => SetMetadata(PUBLIC, true);
/** 需要某个权限。没有标注的接口默认只要求登录 */
export const Need = (permission: Permission) => SetMetadata(NEED, permission);
/** 还在使用临时密码的用户也能访问 */
export const AllowTemporaryPassword = () => SetMetadata(ALLOW_TEMPORARY, true);

export interface AuthedRequest extends Request {
  actor: Actor;
}

export const CurrentActor = createParamDecorator(
  (_: unknown, ctx: ExecutionContext) => ctx.switchToHttp().getRequest<AuthedRequest>().actor,
);

@Injectable()
export class AuthGuard implements CanActivate {
  constructor(
    private readonly reflector: Reflector,
    private readonly auth: AuthService,
  ) {}

  async canActivate(ctx: ExecutionContext) {
    const meta = <T>(key: string) =>
      this.reflector.getAllAndOverride<T | undefined>(key, [ctx.getHandler(), ctx.getClass()]);
    if (meta<boolean>(PUBLIC)) return true;

    const request = ctx.switchToHttp().getRequest<AuthedRequest>();
    const session = await this.auth.resolve(request);
    if (!session) throw new AppError(401, 'unauthenticated');
    if (session.mustChangePassword && !meta<boolean>(ALLOW_TEMPORARY)) {
      throw new AppError(403, 'mustChangePassword');
    }
    request.actor = session.actor;

    const need = meta<Permission>(NEED);
    if (need && !can(session.actor.permissions, need)) throw forbidden();
    return true;
  }
}
