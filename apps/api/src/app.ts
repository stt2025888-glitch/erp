import { resolve } from 'node:path';
import { Module } from '@nestjs/common';
import { APP_FILTER, APP_GUARD, NestFactory } from '@nestjs/core';
import type { NestExpressApplication } from '@nestjs/platform-express';
import type { NextFunction, Request, Response } from 'express';
import helmet from 'helmet';
import { AuthController } from './auth/auth.controller.js';
import { AuthGuard } from './auth/auth.guard.js';
import { AuthService } from './auth/auth.service.js';
import { BomController, BomService } from './bom/bom.js';
import { config } from './config.js';
import { Db } from './db.js';
import { ErrorFilter } from './errors.js';
import { MasterController } from './master/master.controller.js';
import { MasterService } from './master/master.service.js';
import { CostsController, CostsService } from './sales/costs.js';
import { SalesController, SalesService } from './sales/sales.js';
import { AccessService, RolesController, UsersController } from './system/access.js';
import { CompanyController, CompanyService } from './system/company.js';
import { QueriesController } from './system/queries.js';

@Module({
  controllers: [
    AuthController,
    CompanyController,
    UsersController,
    RolesController,
    QueriesController,
    MasterController,
    BomController,
    SalesController,
    CostsController,
  ],
  providers: [
    Db,
    AuthService,
    CompanyService,
    AccessService,
    MasterService,
    BomService,
    SalesService,
    CostsService,
    { provide: APP_GUARD, useClass: AuthGuard },
    { provide: APP_FILTER, useClass: ErrorFilter },
  ],
})
export class AppModule {}

export async function createApp() {
  const app = await NestFactory.create<NestExpressApplication>(AppModule, {
    logger: ['error', 'warn', 'log'],
    abortOnError: false,
  });
  app.setGlobalPrefix('api');
  app.useBodyParser('json', { limit: '1mb' }); // 明细多的单据会超过默认的 100 KB
  app.use(
    helmet({
      contentSecurityPolicy: {
        directives: {
          'style-src': ["'self'", "'unsafe-inline'"], // Ant Design 在运行时插入样式
          'upgrade-insecure-requests': config.cookieSecure ? [] : null,
        },
      },
      strictTransportSecurity: config.cookieSecure,
    }),
  );
  app.use('/api', (_: Request, res: Response, next: NextFunction) => {
    res.setHeader('Cache-Control', 'no-store');
    next();
  });
  if (config.webDir) {
    const dir = resolve(config.webDir);
    app.useStaticAssets(dir);
    // 刷新 /customers 这类前端地址时返回首页,由前端路由处理
    app.use((req: Request, res: Response, next: NextFunction) => {
      if (req.method !== 'GET' || req.path.startsWith('/api') || req.path.includes('.')) return next();
      res.sendFile(resolve(dir, 'index.html'));
    });
  }
  app.enableShutdownHooks();
  return app;
}
