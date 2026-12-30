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
const SIGNED_IN = 'signedIn';
const ALLOW_TEMPORARY = 'allowTemporaryPassword';

/** 不登录也能访问 */
export const Public = () => SetMetadata(PUBLIC, true);
/** 需要的权限。写了几个就要全部都有 */
export const Need = (...permissions: [Permission, ...Permission[]]) => SetMetadata(NEED, permissions);
/** 登录就能用,或者在服务里再检查权限。用的时候在旁边写明原因 */
export const SignedIn = () => SetMetadata(SIGNED_IN, true);
/** 还在使用临时密码的用户也能访问 */
export const AllowTemporaryPassword = () => SetMetadata(ALLOW_TEMPORARY, true);

export interface AuthedRequest extends Request {
  actor: Actor;
}

export const CurrentActor = createParamDecorator(
  (_: unknown, ctx: ExecutionContext) => ctx.switchToHttp().getRequest<AuthedRequest>().actor,
);

/** 每个接口都必须标明 @Public、@Need 或 @SignedIn。忘了标就谁都用不了,不会不小心对所有人开放 */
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

    const need = meta<Permission[]>(NEED);
    if (need) {
      if (!need.every((p) => can(session.actor.permissions, p))) throw forbidden();
    } else if (!meta<boolean>(SIGNED_IN)) {
      throw new Error(`${ctx.getClass().name}.${ctx.getHandler().name} 没有标明需要什么权限`);
    }
    return true;
  }
}
