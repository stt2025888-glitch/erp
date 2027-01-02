import { Body, Controller, HttpCode, Injectable, Param, Post } from '@nestjs/common';
import { can, CASH_PERMISSIONS, EXPORT_MAX, EXPORTS, type ExportName } from '@erp/shared';
import { z } from 'zod';
import { writeAudit, type Actor } from '../audit.js';
import { CurrentActor, Need } from '../auth/auth.guard.js';
import { CreditsService } from '../customs/credits.js';
import { DeclarationsService } from '../customs/declarations.js';
import { RefundsService } from '../customs/refunds.js';
import { TaxInvoicesService } from '../customs/tax-invoices.js';
import { Db } from '../db.js';
import { AppError, forbidden, notFound, parse } from '../errors.js';
import { MasterService } from '../master/master.service.js';
import { QualityService } from '../quality/quality.js';
import { ReceiptsService } from '../sales/receipts.js';
import { InquiriesService } from '../sales/inquiries.js';
import { SalesService } from '../sales/sales.js';
import { SalesStatsService } from '../sales/stats.js';
import { SamplesService } from '../sales/samples.js';
import { ExpensesService } from '../finance/expenses.js';
import { PaymentsService } from '../finance/payments.js';
import { CashService } from '../finance/cash.js';
import { IncomeService } from '../finance/income.js';
import { ProfitService } from '../finance/profit.js';
import { SupplierPerformanceService } from '../purchase/performance.js';
import { PurchaseService } from '../purchase/purchase.js';
import { ShippingService } from '../shipping/shipping.js';
import { StockAgingService } from '../stock/aging.js';
import { StockReportService } from '../stock/report.js';
import { StockService } from '../stock/stock.js';

// 把列表导出到 Excel:筛选条件和列表一样,只是不分页。每次都留下记录。规则见 docs/access.md

const input = z.object({ query: z.record(z.string().max(30), z.string().max(200)).default({}) });

@Injectable()
export class ExportsService {
  constructor(
    private readonly db: Db,
    private readonly master: MasterService,
    private readonly sales: SalesService,
    private readonly receipts: ReceiptsService,
    private readonly inquiries: InquiriesService,
    private readonly samples: SamplesService,
    private readonly stock: StockService,
    private readonly aging: StockAgingService,
    private readonly report: StockReportService,
    private readonly purchase: PurchaseService,
    private readonly performance: SupplierPerformanceService,
    private readonly shipping: ShippingService,
    private readonly payments: PaymentsService,
    private readonly expenses: ExpensesService,
    private readonly profit: ProfitService,
    private readonly income: IncomeService,
    private readonly cash: CashService,
    private readonly declarations: DeclarationsService,
    private readonly credits: CreditsService,
    private readonly taxInvoices: TaxInvoicesService,
    private readonly refunds: RefundsService,
    private readonly stats: SalesStatsService,
    private readonly quality: QualityService,
  ) {}

  async run(actor: Actor, what: string, body: unknown) {
    const name = EXPORTS.find((n) => n === what);
    if (!name) throw notFound();
    const { query } = parse(input, body);
    const { page: _, pageSize: __, ...filters } = query;
    // 查看权限和数据范围由各模块自己的列表检查
    const { items } = await this.list(actor, name, filters);
    if (items.length > EXPORT_MAX) throw new AppError(422, 'exportTooMany');
    const lines =
      name === 'quotations' || name === 'orders'
        ? await this.db.salesLine.findMany({
            where: { documentId: { in: items.map((d) => d.id as string) } },
            orderBy: { position: 'asc' },
            // 不含成本
            select: { documentId: true, productCode: true, nameZh: true, nameEn: true, spec: true, quantity: true, unitCode: true, unitPrice: true, amount: true },
          })
        : [];
    await writeAudit(this.db, actor, {
      entity: name,
      entityId: 'export',
      label: '',
      action: 'EXPORT',
      changes: {
        rows: [null, items.length],
        // 筛选里的内部 id 看不懂,不写
        filters: [null, Object.fromEntries(Object.entries(filters).filter(([k]) => !k.endsWith('Id')))],
      },
    });
    return {
      items,
      lines: lines.map((l) => ({ ...l, quantity: l.quantity.toFixed(), unitPrice: l.unitPrice.toFixed(), amount: l.amount.toFixed() })),
    };
  }

  private async list(actor: Actor, name: ExportName, filters: Record<string, string>): Promise<{ items: Record<string, unknown>[] }> {
    const take = EXPORT_MAX + 1;
    switch (name) {
      case 'quotations':
      case 'orders':
        return this.sales.list(actor, name, filters, take);
      case 'receivables':
        if (!can(actor.permissions, 'order.view')) throw forbidden(); // 那边写在 @Need 里
        return this.receipts.receivables(actor, filters, take) as unknown as Promise<{ items: Record<string, unknown>[] }>;
      case 'inquiries':
        if (!can(actor.permissions, 'inquiry.view')) throw forbidden();
        return this.inquiries.list(actor, filters, take);
      case 'samples':
        if (!can(actor.permissions, 'sample.view')) throw forbidden();
        return this.samples.list(actor, filters, take);
      case 'sales-compare':
        if (!can(actor.permissions, 'order.view')) throw forbidden();
        return this.stats.compare(actor, filters, take);
      // 成本由库存自己的列表判断,没有权限的人导出来也没有
      case 'stock':
        if (!can(actor.permissions, 'stock.view')) throw forbidden();
        return this.stock.products(actor, filters, take);
      case 'stock-aging':
        if (!can(actor.permissions, 'stock.view')) throw forbidden();
        return this.aging.list(actor, filters, take);
      case 'stock-report':
        if (!can(actor.permissions, 'stock.view')) throw forbidden();
        return this.report.list(actor, filters, take);
      case 'purchase-orders':
        if (!can(actor.permissions, 'purchase.view')) throw forbidden();
        return this.purchase.list(filters, take);
      case 'supplier-performance':
        if (!can(actor.permissions, 'purchase.view')) throw forbidden();
        return this.performance.list(filters, take);
      case 'shipments':
        if (!can(actor.permissions, 'shipment.view')) throw forbidden();
        return this.shipping.list(actor, filters, take);
      case 'payables':
        if (!can(actor.permissions, 'payment.view')) throw forbidden();
        return this.payments.payables(actor, filters, take);
      case 'payments':
        if (!can(actor.permissions, 'payment.view')) throw forbidden();
        return this.payments.list(filters, take);
      case 'expenses':
        if (!can(actor.permissions, 'expense.view')) throw forbidden();
        return this.expenses.list(filters, take);
      case 'income-statement':
        // 和 finance/income 的 @Need 一样
        if (!(['sales.margin', 'customer.viewAll', 'payment.view', 'stock.cost'] as const).every((p) => can(actor.permissions, p))) throw forbidden();
        return this.income.rows(filters);
      case 'order-profit':
        if (!can(actor.permissions, 'sales.margin')) throw forbidden();
        return this.profit.orders(actor, filters, take);
      case 'cash-flow':
        if (!CASH_PERMISSIONS.every((p) => can(actor.permissions, p))) throw forbidden();
        return this.cash.list(filters, take);
      case 'declarations':
        if (!can(actor.permissions, 'customs.view')) throw forbidden();
        return this.declarations.list(actor, filters, take);
      case 'letters-of-credit':
        if (!can(actor.permissions, 'customs.view')) throw forbidden();
        return this.credits.list(actor, filters, take);
      case 'tax-invoices':
        if (!can(actor.permissions, 'taxInvoice.view')) throw forbidden();
        return this.taxInvoices.list(filters, take);
      case 'refund-tracking':
        if (!can(actor.permissions, 'refund.view')) throw forbidden();
        return this.refunds.track(actor, filters, take);
      case 'refund-claims':
        if (!can(actor.permissions, 'refund.view')) throw forbidden();
        return this.refunds.list(filters, take);
      case 'claim-lines':
        if (!can(actor.permissions, 'refund.view')) throw forbidden();
        return this.refunds.claimLines(filters);
      case 'quality-cases':
        if (!can(actor.permissions, 'quality.view')) throw forbidden();
        return this.quality.list(actor, filters, take);
      default:
        return this.master.list(name, actor, filters, take);
    }
  }
}

@Controller('exports')
export class ExportsController {
  constructor(private readonly exports: ExportsService) {}

  @Need('data.export')
  @Post(':name')
  @HttpCode(200)
  run(@CurrentActor() actor: Actor, @Param('name') name: string, @Body() body: unknown) {
    return this.exports.run(actor, name, body);
  }
}
