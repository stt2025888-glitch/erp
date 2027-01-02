import { Controller, Get, Injectable, Query } from '@nestjs/common';
import { parseScan, scanQuery } from '@erp/shared';
import { Need } from '../auth/auth.guard.js';
import { Db } from '../db.js';
import { AppError, parse } from '../errors.js';
import { productOption } from './stock.js';

const locationOption = { id: true, code: true, zone: true, active: true, warehouse: { select: { id: true, code: true, nameZh: true, nameEn: true } } } as const;

/** 扫到的是什么:先认自己的标签,再依次找产品编号或条码、序列号、批次、仓位。规则见 docs/stock.md */
@Injectable()
export class ScanService {
  constructor(private readonly db: Db) {}

  async find(query: unknown) {
    const scanned = parseScan(parse(scanQuery, query).code);
    if (scanned.kind === 'LOCATION') return this.place({ code: scanned.location, warehouse: { code: scanned.warehouse, type: 'OWN' } });
    if (scanned.kind === 'PRODUCT') {
      const product = await this.db.product.findFirst({ where: { code: scanned.code }, select: productOption });
      if (!product) throw new AppError(404, 'scanUnknown');
      return { kind: 'PRODUCT' as const, product, batchNo: scanned.batchNo, serialNo: scanned.serialNo };
    }
    const { text } = scanned;
    const code = text.toUpperCase();
    const own = await this.db.product.findFirst({ where: { code }, select: productOption });
    if (own) return { kind: 'PRODUCT' as const, product: own, batchNo: '', serialNo: '' };
    const byBarcode = await this.db.product.findMany({ where: { barcode: text, active: true }, select: productOption, take: 2 });
    if (byBarcode.length > 1) throw new AppError(422, 'scanMany');
    if (byBarcode[0]) return { kind: 'PRODUCT' as const, product: byBarcode[0], batchNo: '', serialNo: '' };
    const serials = await this.db.stockBalance.findMany({
      where: { serialNo: code, quantity: { gt: 0 } },
      select: { batchNo: true, serialNo: true, product: { select: productOption } },
      take: 2,
    });
    if (serials.length > 1) throw new AppError(422, 'scanMany');
    if (serials[0]) return { kind: 'PRODUCT' as const, ...serials[0] };
    const batches = await this.db.stockBatch.findMany({ where: { batchNo: code }, select: { batchNo: true, product: { select: productOption } }, take: 2 });
    if (batches.length > 1) throw new AppError(422, 'scanMany');
    if (batches[0]) return { kind: 'PRODUCT' as const, ...batches[0], serialNo: '' };
    return this.place({ code, warehouse: { type: 'OWN' } });
  }

  private async place(where: { code: string; warehouse: { code?: string; type: string } }) {
    const found = await this.db.location.findMany({ where: { ...where, active: true }, select: locationOption, take: 2 });
    if (found.length > 1) throw new AppError(422, 'scanMany');
    if (!found[0]) throw new AppError(404, 'scanUnknown');
    return { kind: 'LOCATION' as const, location: found[0] };
  }
}

@Controller('stock/scan')
export class ScanController {
  constructor(private readonly scan: ScanService) {}

  @Need('stock.view')
  @Get()
  find(@Query() query: unknown) {
    return this.scan.find(query);
  }
}
