import { Controller, Get, Injectable, Query } from '@nestjs/common';
import { month as monthField } from '@erp/shared';
import { z } from 'zod';
import { Need } from '../auth/auth.guard.js';
import { Db } from '../db.js';
import { dayOf, toDate } from '../decimal.js';
import { parse } from '../errors.js';
import { Prisma } from '../generated/prisma/client.js';

// 月结检查:锁账以前看看还有什么没做完。只提醒,不拦。规则见 docs/finance.md

const query = z.object({ month: monthField() });
type Found = { id: string; code: string; total: number };
/** 每项最多列几个例子 */
const SHOWN = 5;

@Injectable()
export class MonthCheckService {
  constructor(private readonly db: Db) {}

  async check(input: unknown) {
    const { month } = parse(query, input);
    const last = new Date(Date.UTC(Number(month.slice(0, 4)), Number(month.slice(5)), 0));
    const first = toDate(`${month}-01`);
    const { baseCurrencyCode } = await this.db.company.findUniqueOrThrow({ where: { id: 1 }, select: { baseCurrencyCode: true } });
    /** 每条查询给出 id 和单号。只有单号,没有客户和金额 */
    const checks: Record<string, Prisma.Sql> = {
      // 发货单到了日期还没出库
      shipments: Prisma.sql`SELECT id, code FROM "Shipment" WHERE status = 'READY' AND date <= ${last}`,
      // 这个月出的货,还没有录过运费、报关费等
      shipmentCosts: Prisma.sql`SELECT s.id, s.code FROM "Shipment" s WHERE s.status = 'SHIPPED' AND s."shippedOn" BETWEEN ${first} AND ${last}
        AND NOT EXISTS (SELECT 1 FROM "Expense" e WHERE e."shipmentId" = s.id AND e.status = 'VALID')`,
      // 外加工收回来了,加工费还没录,产品成本会少
      processing: Prisma.sql`SELECT DISTINCT o.id, o.code FROM "ProductionOperation" p JOIN "ProductionOrder" o ON o.id = p."orderId"
        WHERE p.type = 'OUTSOURCED' AND o.status IN ('EFFECTIVE', 'DONE')
          AND EXISTS (SELECT 1 FROM "ProductionReport" r WHERE r."operationId" = p.id AND r.kind = 'RECEIVE' AND r.status = 'VALID' AND r.date BETWEEN ${first} AND ${last})
          AND NOT EXISTS (SELECT 1 FROM "Expense" e WHERE e."operationId" = p.id AND e.status = 'VALID')`,
      // 做够数量了还没标记完成
      production: Prisma.sql`SELECT o.id, o.code FROM "ProductionOrder" o WHERE o.status = 'EFFECTIVE' AND o.quantity <=
        (SELECT sum(m.quantity) FROM "StockMove" m JOIN "StockDocument" d ON d.id = m."documentId" WHERE m."refId" = o.id AND d.kind = 'FINISH' AND d.date <= ${last})`,
      // 还在待检的批次
      batches: Prisma.sql`SELECT b."productId" AS id, p.code || ' ' || b."batchNo" AS code FROM "StockBatch" b JOIN "Product" p ON p.id = b."productId"
        WHERE b.status = 'PENDING' AND b.date <= ${last} AND EXISTS (SELECT 1 FROM "StockBalance" x WHERE x."productId" = b."productId" AND x."batchNo" = b."batchNo" AND x.quantity > 0)`,
      // 有库存没有成本
      costs: Prisma.sql`SELECT p.id, p.code FROM "StockValue" v JOIN "Product" p ON p.id = v."productId" WHERE v.quantity > 0 AND v.amount = 0`,
      // 银行流水还没对上账
      bank: Prisma.sql`SELECT a.id, a.code || ' × ' || count(*) AS code FROM "BankLine" l JOIN "CompanyBankAccount" a ON a.id = l."accountId"
        WHERE l.active AND l."ignoredReason" = '' AND l.date <= ${last} AND NOT EXISTS (SELECT 1 FROM "BankMatch" m WHERE m."lineId" = l.id AND m.active) GROUP BY a.id, a.code`,
      // 批准了还没付的申请
      requests: Prisma.sql`SELECT id, code FROM "PaymentRequest" WHERE status = 'APPROVED' AND date <= ${last}`,
      // 用计件工资的话:还没算过工资的报工,按生产单列
      wages: Prisma.sql`SELECT DISTINCT o.id, o.code FROM "ProductionReport" r JOIN "ProductionOrder" o ON o.id = r."orderId"
        WHERE r.status = 'VALID' AND r.kind = 'REPORT' AND r.date BETWEEN ${first} AND ${last} AND EXISTS (SELECT 1 FROM "PieceRate")
          AND NOT EXISTS (SELECT 1 FROM "WageLine" w WHERE w."reportId" = r.id AND w.active)`,
      // 在用的外币,这个月没有录过汇率
      rates: Prisma.sql`SELECT c.code AS id, c.code FROM "Currency" c WHERE c.active AND c.code <> ${baseCurrencyCode}
        AND (EXISTS (SELECT 1 FROM "SalesDocument" s WHERE s."currencyCode" = c.code AND s.status = 'EFFECTIVE') OR EXISTS (SELECT 1 FROM "PurchaseOrder" o WHERE o."currencyCode" = c.code AND o.status = 'EFFECTIVE'))
        AND NOT EXISTS (SELECT 1 FROM "ExchangeRate" r WHERE r."currencyCode" = c.code AND r."baseCurrencyCode" = ${baseCurrencyCode} AND r.active AND r.date BETWEEN ${first} AND ${last})`,
    };
    const lock = await this.db.periodLock.findUnique({ where: { id: 1 } });
    const items = await Promise.all(
      Object.entries(checks).map(async ([key, sql]) => {
        const rows = await this.db.$queryRaw<Found[]>`SELECT f.*, count(*) OVER ()::int AS total FROM (${sql}) f ORDER BY code LIMIT ${SHOWN}`;
        return { key, count: rows[0]?.total ?? 0, samples: rows.map((r) => ({ id: r.id, code: r.code })) };
      }),
    );
    return { month, lastDay: dayOf(last)!, lockedThrough: dayOf(lock?.lockedThrough ?? null), items };
  }
}

@Controller('finance/month-check')
export class MonthCheckController {
  constructor(private readonly checks: MonthCheckService) {}

  @Need('period.lock')
  @Get()
  check(@Query() query: unknown) {
    return this.checks.check(query);
  }
}
