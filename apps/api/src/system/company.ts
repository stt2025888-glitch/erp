import { Body, Controller, Get, HttpCode, Injectable, Patch, Post, Res } from '@nestjs/common';
import { BOSS_ROLE, companySchema, setupSchema } from '@erp/shared';
import type { Response } from 'express';
import { z } from 'zod';
import { diff, writeAudit, type Actor } from '../audit.js';
import { CurrentActor, Need, Public } from '../auth/auth.guard.js';
import { AuthService } from '../auth/auth.service.js';
import { hashPassword } from '../auth/password.js';
import { Db, type Tx } from '../db.js';
import { AppError, conflict, fieldError, parse } from '../errors.js';

const versionInput = z.object({ version: z.number().int().min(1) });

/**
 * 建立第一张业务单据时必须在同一事务里调用(第二阶段起)。
 * 之后本位币和各币种的小数位数不能再改,数据库触发器也会拦住。
 */
export async function lockBaseCurrency(tx: Tx) {
  await tx.company.updateMany({
    where: { id: 1, baseCurrencyLockedAt: null },
    data: { baseCurrencyLockedAt: new Date() },
  });
}

@Injectable()
export class CompanyService {
  constructor(private readonly db: Db) {}

  get() {
    return this.db.company.findUniqueOrThrow({ where: { id: 1 } });
  }

  async setupNeeded() {
    return (await this.db.company.count()) === 0;
  }

  /** 第一次打开系统:设定公司、本位币和老板账号。只能成功一次 */
  async setup(body: unknown) {
    const input = parse(setupSchema, body);
    if (!(await this.setupNeeded())) throw new AppError(409, 'alreadySetUp');
    const passwordHash = await hashPassword(input.password);
    return this.db.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(1)`;
      if (await tx.company.count()) throw new AppError(409, 'alreadySetUp');
      const currency = await tx.currency.findUnique({ where: { code: input.baseCurrencyCode } });
      if (!currency) throw fieldError('baseCurrencyCode', 'reference');
      const boss = await tx.role.findUniqueOrThrow({ where: { code: BOSS_ROLE } });

      await tx.company.create({
        data: { nameZh: input.companyNameZh, baseCurrencyCode: input.baseCurrencyCode },
      });
      const user = await tx.user.create({
        data: {
          id: crypto.randomUUID(),
          username: input.username,
          name: input.name,
          passwordHash,
          mustChangePassword: false,
          roles: { create: { roleId: boss.id } },
        },
      });
      await writeAudit(tx, user, {
        entity: 'company',
        entityId: '1',
        label: input.companyNameZh,
        action: 'CREATE',
        changes: diff(null, { nameZh: input.companyNameZh, baseCurrencyCode: input.baseCurrencyCode }),
      });
      return user;
    });
  }

  async update(actor: Actor, body: unknown) {
    const { version } = parse(versionInput, body);
    return this.db.$transaction(async (tx) => {
      const existing = await tx.company.findUniqueOrThrow({ where: { id: 1 } });
      if (version !== existing.version) throw conflict();
      const input = parse(companySchema, { ...existing, ...(body as object) });
      if (input.baseCurrencyCode !== existing.baseCurrencyCode) {
        if (existing.baseCurrencyLockedAt) throw fieldError('baseCurrencyCode', 'lockedByDocuments');
        const currency = await tx.currency.findUnique({ where: { code: input.baseCurrencyCode } });
        if (!currency?.active) throw fieldError('baseCurrencyCode', 'reference');
      }
      const changes = diff(existing, input);
      if (Object.keys(changes).length === 0) return existing;
      const { count } = await tx.company.updateMany({
        where: { id: 1, version, ...(changes.baseCurrencyCode && { baseCurrencyLockedAt: null }) },
        data: { ...input, version: { increment: 1 } },
      });
      if (count === 0) throw conflict();
      await writeAudit(tx, actor, {
        entity: 'company',
        entityId: '1',
        label: input.nameZh,
        action: 'UPDATE',
        changes,
      });
      return tx.company.findUniqueOrThrow({ where: { id: 1 } });
    });
  }
}

@Controller()
export class CompanyController {
  constructor(
    private readonly company: CompanyService,
    private readonly auth: AuthService,
    private readonly db: Db,
  ) {}

  @Public()
  @Get('health')
  async health() {
    await this.db.$queryRaw`SELECT 1`;
    return { ok: true };
  }

  @Public()
  @Get('setup')
  async setupState() {
    const needed = await this.company.setupNeeded();
    if (!needed) return { needed, currencies: [] };
    const currencies = await this.db.currency.findMany({
      orderBy: { code: 'asc' },
      select: { code: true, nameZh: true, nameEn: true },
    });
    return { needed, currencies };
  }

  @Public()
  @Post('setup')
  @HttpCode(204)
  async setup(@Body() body: unknown, @Res({ passthrough: true }) res: Response) {
    const user = await this.company.setup(body);
    await this.auth.startSession(user.id, res);
  }

  @Need('company.view')
  @Get('company')
  get() {
    return this.company.get();
  }

  @Need('company.edit')
  @Patch('company')
  update(@CurrentActor() actor: Actor, @Body() body: unknown) {
    return this.company.update(actor, body);
  }
}
