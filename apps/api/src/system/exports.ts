import { Body, Controller, HttpCode, Injectable, Param, Post } from '@nestjs/common';
import { can, EXPORT_MAX, EXPORTS, type ExportName } from '@erp/shared';
import { z } from 'zod';
import { writeAudit, type Actor } from '../audit.js';
import { CurrentActor, Need } from '../auth/auth.guard.js';
import { Db } from '../db.js';
import { AppError, forbidden, notFound, parse } from '../errors.js';
import { MasterService } from '../master/master.service.js';
import { ReceiptsService } from '../sales/receipts.js';
import { InquiriesService } from '../sales/inquiries.js';
import { SalesService } from '../sales/sales.js';
import { SamplesService } from '../sales/samples.js';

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

  private list(actor: Actor, name: ExportName, filters: Record<string, string>): Promise<{ items: Record<string, unknown>[] }> {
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
