import { resolve } from 'node:path';
import { Module } from '@nestjs/common';
import { APP_FILTER, APP_GUARD, NestFactory } from '@nestjs/core';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { QUALITY_FILE_MAX, SALES_FILE_TYPES } from '@erp/shared';
import type { NextFunction, Request, Response } from 'express';
import helmet from 'helmet';
import { AuthController } from './auth/auth.controller.js';
import { AuthGuard } from './auth/auth.guard.js';
import { AuthService } from './auth/auth.service.js';
import { BomController, BomService } from './bom/bom.js';
import { config } from './config.js';
import { BookingsController, BookingsService } from './customs/bookings.js';
import { CreditsController, CreditsService } from './customs/credits.js';
import { PlanningController, PlanningService } from './customs/planning.js';
import { CustomsStatsController, CustomsStatsService } from './customs/stats.js';
import { CustomsController, CustomsService } from './customs/common.js';
import { DeclarationsController, DeclarationsService } from './customs/declarations.js';
import { DocumentsController, DocumentsService } from './customs/documents.js';
import { RefundsController, RefundsService } from './customs/refunds.js';
import { TaxInvoicesController, TaxInvoicesService } from './customs/tax-invoices.js';
import { Db } from './db.js';
import { ErrorFilter } from './errors.js';
import { ExpensesController, ExpensesService } from './finance/expenses.js';
import { BankController, BankService } from './finance/bank.js';
import { CashController, CashService } from './finance/cash.js';
import { ReconcileService } from './finance/reconcile.js';
import { OverviewController, OverviewService } from './finance/overview.js';
import { PlanController, PlanService } from './finance/plan.js';
import { PaymentsController, PaymentsService } from './finance/payments.js';
import { MonthCheckController, MonthCheckService } from './finance/month-check.js';
import { PaymentRequestsController, PaymentRequestsService } from './finance/requests.js';
import { IncomeController, IncomeService } from './finance/income.js';
import { ClaimsController, ClaimsService } from './finance/claims.js';
import { ProfitController, ProfitService } from './finance/profit.js';
import { GapsController, GapsService } from './master/gaps.js';
import { SubstitutesController, SubstitutesService } from './bom/substitutes.js';
import { CustomerPricesController, CustomerPricesService } from './sales/customer-prices.js';
import { PricesController, PricesService } from './sales/prices.js';
import { InquiriesController, InquiriesService } from './sales/inquiries.js';
import { SalesFilesController, SalesFilesService } from './sales/files.js';
import { TrackingController, TrackingService } from './sales/tracking.js';
import { CommissionController, CommissionService } from './sales/commission.js';
import { TasksController, TasksService } from './sales/tasks.js';
import { SampleStockController, SampleStockService } from './sales/sample-stock.js';
import { SamplesController, SamplesService } from './sales/samples.js';
import { SimilarCustomersController, SimilarCustomersService } from './master/similar.js';
import { CertificatesController, CertificatesService } from './master/certificates.js';
import { ProductImagesController, ProductImagesService } from './master/product-images.js';
import { FollowUpsController, FollowUpsService } from './master/follow-ups.js';
import { MasterController } from './master/master.controller.js';
import { MasterService } from './master/master.service.js';
import { FloorController, FloorService } from './production/floor.js';
import { ProductionController, ProductionNeedsController, ProductionService } from './production/orders.js';
import { ScheduleController, ScheduleService } from './production/schedule.js';
import { WagesController, WagesService } from './production/wages.js';
import { TraceController, TraceService } from './production/trace.js';
import { NeedsService } from './purchase/needs.js';
import { SupplierPerformanceController, SupplierPerformanceService } from './purchase/performance.js';
import { PriceRequestsController, PriceRequestsService } from './purchase/requests.js';
import { PurchasePricesController, PurchasePricesService } from './purchase/prices.js';
import { PurchaseController, PurchaseService } from './purchase/purchase.js';
import { ReceivingController, ReceivingService } from './purchase/receiving.js';
import { QualityController, QualityLessonController, QualityService } from './quality/quality.js';
import { CostsController, CostsService } from './sales/costs.js';
import { LossController, LossService } from './sales/loss.js';
import { ReceiptsController, ReceiptsService } from './sales/receipts.js';
import { SalesController, SalesService } from './sales/sales.js';
import { DeliveryController, DeliveryService } from './shipping/delivery.js';
import { ReturnReceivingController, ReturnsController, ReturnsService } from './shipping/returns.js';
import { ShippingController, ShippingService } from './shipping/shipping.js';
import { InspectionController, InspectionService } from './inspection/inspection.js';
import { StockAgingController, StockAgingService } from './stock/aging.js';
import { StockReportController, StockReportService } from './stock/report.js';
import { ScanController, ScanService } from './stock/scan.js';
import { StockController, StockService } from './stock/stock.js';
import { TargetsController, TargetsService } from './sales/targets.js';
import { SalesStatsController, SalesStatsService } from './sales/stats.js';
import { AccessService, RolesController, UsersController } from './system/access.js';
import { CompanyImagesController, CompanyImagesService } from './system/company-images.js';
import { CompanyController, CompanyService } from './system/company.js';
import { ExportsController, ExportsService } from './system/exports.js';
import { QueriesController } from './system/queries.js';

@Module({
  controllers: [
    BookingsController,
    CreditsController,
    PlanningController,
    CustomsStatsController,
    CustomsController,
    DeclarationsController,
    DocumentsController,
    RefundsController,
    TaxInvoicesController,
    AuthController,
    CompanyController,
    CompanyImagesController,
    SimilarCustomersController,
    PricesController,
    CustomerPricesController,
    SubstitutesController,
    GapsController,
    InquiriesController,
    SalesFilesController,
    SamplesController,
    SampleStockController,
    TasksController,
    CertificatesController,
    CommissionController,
    TrackingController,
    UsersController,
    RolesController,
    QueriesController,
    ExportsController,
    MasterController,
    FollowUpsController,
    ProductImagesController,
    BomController,
    SalesController,
    CostsController,
    SalesStatsController,
    TargetsController,
    ReceiptsController,
    LossController,
    QualityController,
    QualityLessonController,
    ScanController,
    InspectionController,
    StockAgingController,
    StockReportController,
    StockController,
    ReceivingController,
    PurchaseController,
    PriceRequestsController,
    PurchasePricesController,
    ShippingController,
    TraceController,
    ScheduleController,
    WagesController,
    ProductionController,
    ProductionNeedsController,
    FloorController,
    DeliveryController,
    ReturnsController,
    ReturnReceivingController,
    ExpensesController,
    PaymentRequestsController,
    ClaimsController,
    IncomeController,
    MonthCheckController,
    SupplierPerformanceController,
    PaymentsController,
    ProfitController,
    OverviewController,
    CashController,
    BankController,
    PlanController,
  ],
  providers: [
    BookingsService,
    CreditsService,
    PlanningService,
    CustomsStatsService,
    CustomsService,
    DeclarationsService,
    DocumentsService,
    RefundsService,
    TaxInvoicesService,
    Db,
    AuthService,
    CompanyService,
    CompanyImagesService,
    SimilarCustomersService,
    PricesService,
    CustomerPricesService,
    SubstitutesService,
    GapsService,
    InquiriesService,
    SalesFilesService,
    SamplesService,
    SampleStockService,
    TasksService,
    CertificatesService,
    CommissionService,
    TrackingService,
    AccessService,
    MasterService,
    FollowUpsService,
    ProductImagesService,
    BomService,
    SalesService,
    CostsService,
    SalesStatsService,
    TargetsService,
    ReceiptsService,
    LossService,
    QualityService,
    ScanService,
    InspectionService,
    StockAgingService,
    StockReportService,
    StockService,
    PurchaseService,
    PriceRequestsService,
    PurchasePricesService,
    ReceivingService,
    NeedsService,
    ShippingService,
    TraceService,
    ProductionService,
    ScheduleService,
    WagesService,
    FloorService,
    DeliveryService,
    ReturnsService,
    ExpensesService,
    PaymentRequestsService,
    ClaimsService,
    IncomeService,
    MonthCheckService,
    SupplierPerformanceService,
    PaymentsService,
    ProfitService,
    OverviewService,
    CashService,
    BankService,
    ReconcileService,
    PlanService,
    ExportsService,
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
  app.useBodyParser('raw', { type: [...SALES_FILE_TYPES], limit: QUALITY_FILE_MAX }); // 产品图片、质量反馈和单据的附件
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
