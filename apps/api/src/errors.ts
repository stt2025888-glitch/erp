import { Catch, HttpException, Logger, type ArgumentsHost, type ExceptionFilter } from '@nestjs/common';
import type { ApiError } from '@erp/shared';
import type { Response } from 'express';
import { z } from 'zod';
import { Prisma } from './generated/prisma/client.js';

export class AppError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    readonly fields?: ApiError['fields'],
  ) {
    super(code);
  }
}

export const notFound = () => new AppError(404, 'notFound');
export const forbidden = () => new AppError(403, 'forbidden');
/** 别人已经先改了这条记录(版本号对不上) */
export const conflict = () => new AppError(409, 'conflict');
export const fieldError = (path: string, code: string) => new AppError(422, 'validation', [{ path, code }]);

/** 用共用的规则校验输入;不通过就返回每个字段的错误代码 */
export function parse<T extends z.ZodType>(schema: T, input: unknown): z.output<T> {
  const result = schema.safeParse(input);
  if (result.success) return result.data;
  const fields = result.error.issues.map((i) => ({
    path: i.path.join('.'),
    code: /^[a-zA-Z]+$/.test(i.message) ? i.message : 'invalid',
  }));
  throw new AppError(422, 'validation', fields);
}

export const isUniqueViolation = (e: unknown): e is Prisma.PrismaClientKnownRequestError =>
  e instanceof Prisma.PrismaClientKnownRequestError && e.code === 'P2002';

// 唯一约束 → 出错的字段。没列出的一律算在 code 字段上。
const UNIQUE_FIELDS: [string, string][] = [
  ['ExchangeRate_active_day', 'date'],
  ['CalendarDay_active_day', 'date'],
  ['BankEntry_opening', 'accountId'],
  ['Customer_name_country', 'name'],
  ['Supplier_name_country', 'name'],
  ['RefundRate_active_day', 'effectiveFrom'],
  ['Booking_live_shipment', 'shipmentId'],
  ['CustomsDeclaration_live_no', 'declarationNo'],
  ['TaxInvoice_valid_no', 'invoiceNo'],
  ['username', 'username'],
];

function toAppError(e: unknown): AppError | undefined {
  if (e instanceof AppError) return e;
  if (isUniqueViolation(e)) {
    const detail = JSON.stringify(e.meta ?? {}) + e.message;
    return fieldError(UNIQUE_FIELDS.find(([key]) => detail.includes(key))?.[1] ?? 'code', 'duplicate');
  }
  if (e instanceof HttpException) {
    const status = e.getStatus();
    return new AppError(status, status === 404 ? 'notFound' : status === 413 ? 'tooLarge' : 'badRequest');
  }
  // express 解析请求体失败时抛出的错误自带 4xx 状态
  const status = (e as { status?: unknown } | null)?.status;
  if (typeof status === 'number' && status >= 400 && status < 500) return new AppError(status, 'badRequest');
  return undefined;
}

@Catch()
export class ErrorFilter implements ExceptionFilter {
  private readonly log = new Logger('Error');

  catch(e: unknown, host: ArgumentsHost) {
    const error = toAppError(e) ?? new AppError(500, 'server');
    if (error.status >= 500) this.log.error(e instanceof Error ? (e.stack ?? e.message) : String(e));
    const body: ApiError = { code: error.code, ...(error.fields && { fields: error.fields }) };
    host.switchToHttp().getResponse<Response>().status(error.status).json(body);
  }
}
