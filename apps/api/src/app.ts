import { resolve } from 'node:path';
import { Module } from '@nestjs/common';
import { APP_FILTER, APP_GUARD, NestFactory } from '@nestjs/core';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { QUALITY_FILE_MAX, QUALITY_FILE_TYPES } from '@erp/shared';
import type { NextFunction, Request, Response } from 'express';
import helmet from 'helmet';
import { AuthController } from './auth/auth.controller.js';
import { AuthGuard } from './auth/auth.guard.js';
import { AuthService } from './auth/auth.service.js';
import { BomController, BomService } from './bom/bom.js';
import { config } from './config.js';
import { Db } from './db.js';
import { ErrorFilter } from './errors.js';
import { ExpensesController, ExpensesService } from './finance/expenses.js';
import { PaymentsController, PaymentsService } from './finance/payments.js';
import { ProfitController, ProfitService } from './finance/profit.js';
import { MasterController } from './master/master.controller.js';
import { MasterService } from './master/master.service.js';
import { FloorController, FloorService } from './production/floor.js';
import { ProductionController, ProductionNeedsController, ProductionService } from './production/orders.js';
import { TraceController, TraceService } from './production/trace.js';
import { NeedsService } from './purchase/needs.js';
import { PurchaseController, PurchaseService } from './purchase/purchase.js';
import { ReceivingController, ReceivingService } from './purchase/receiving.js';
import { QualityController, QualityService } from './quality/quality.js';
import { CostsController, CostsService } from './sales/costs.js';
import { SalesController, SalesService } from './sales/sales.js';
import { DeliveryController, DeliveryService } from './shipping/delivery.js';
import { ShippingController, ShippingService } from './shipping/shipping.js';
import { StockController, StockService } from './stock/stock.js';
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
    QualityController,
    StockController,
    ReceivingController,
    PurchaseController,
    ShippingController,
    TraceController,
    ProductionController,
    ProductionNeedsController,
    FloorController,
    DeliveryController,
    ExpensesController,
    PaymentsController,
    ProfitController,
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
    QualityService,
    StockService,
    PurchaseService,
    ReceivingService,
    NeedsService,
    ShippingService,
    TraceService,
    ProductionService,
    FloorService,
    DeliveryService,
    ExpensesService,
    PaymentsService,
    ProfitService,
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
  app.useBodyParser('raw', { type: [...QUALITY_FILE_TYPES], limit: QUALITY_FILE_MAX }); // 质量反馈的照片和 PDF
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
