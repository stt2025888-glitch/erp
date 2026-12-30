import { Body, Controller, Get, HttpCode, Post, Req, Res } from '@nestjs/common';
import { changePasswordSchema, localeSchema, loginSchema } from '@erp/shared';
import type { Request, Response } from 'express';
import type { Actor } from '../audit.js';
import { parse } from '../errors.js';
import { AllowTemporaryPassword, CurrentActor, Public, SignedIn } from './auth.guard.js';
import { AuthService } from './auth.service.js';

@Controller('auth')
@AllowTemporaryPassword()
@SignedIn() // 都是对自己账号的操作
export class AuthController {
  constructor(private readonly auth: AuthService) {}

  @Public()
  @Post('login')
  @HttpCode(204)
  async login(@Req() req: Request, @Body() body: unknown, @Res({ passthrough: true }) res: Response) {
    const { username, password } = parse(loginSchema, body);
    await this.auth.login(username, password, req, res);
  }

  @Public()
  @Post('logout')
  @HttpCode(204)
  async logout(@Req() req: Request, @Res({ passthrough: true }) res: Response) {
    await this.auth.logout(req, res);
  }

  @Get('me')
  me(@CurrentActor() actor: Actor) {
    return this.auth.me(actor);
  }

  @Post('password')
  @HttpCode(204)
  async password(
    @CurrentActor() actor: Actor,
    @Body() body: unknown,
    @Res({ passthrough: true }) res: Response,
  ) {
    const { currentPassword, newPassword } = parse(changePasswordSchema, body);
    await this.auth.changePassword(actor, currentPassword, newPassword, res);
  }

  @Post('locale')
  @HttpCode(200)
  locale(@CurrentActor() actor: Actor, @Body() body: unknown) {
    return this.auth.setLocale(actor, parse(localeSchema, body).locale);
  }
}
