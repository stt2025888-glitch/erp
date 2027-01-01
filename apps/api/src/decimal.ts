import { Prisma } from './generated/prisma/client.js';

/**
 * 带正负的数量和金额用这个算。Prisma 自带的 Decimal 只保留 20 位有效数字,大数相乘会丢掉尾数,所以加到 60 位。
 */
export const D = Prisma.Decimal.clone({ precision: 60, rounding: Prisma.Decimal.ROUND_HALF_UP });
export type D = Prisma.Decimal;

/** 本位币的库存金额和单位成本保留 4 位和 6 位小数 */
export const money4 = (v: D) => v.toDecimalPlaces(4);
export const sum = (list: Iterable<D | string>) => [...list].reduce<D>((s, v) => s.plus(v), new D(0));

export const dayOf = (d: Date | null) => d?.toISOString().slice(0, 10) ?? null;
export const toDate = (d: string) => new Date(`${d}T00:00:00Z`);
export const addDays = (d: string, n: number) => new Date(Date.parse(`${d}T00:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);
