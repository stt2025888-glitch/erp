import { z } from 'zod';

// 校验信息一律写成错误代码,由前端按当前语言翻译(见 apps/web/src/i18n.ts 里的 err.*)。

export const id = () => z.uuid({ error: (issue) => (issue.input == null || issue.input === '' ? 'required' : 'invalid') });

export const text = (max: number) =>
  z.string({ error: 'required' }).trim().min(1, 'required').max(max, 'tooLong');

export const optionalText = (max: number) =>
  z
    .string({ error: 'invalid' })
    .trim()
    .max(max, 'tooLong')
    .nullish()
    .transform((v) => v ?? '');

export const code = () =>
  z
    .string({ error: 'required' })
    .trim()
    .toUpperCase()
    .min(1, 'required')
    .regex(/^[A-Z0-9][A-Z0-9._/-]{0,29}$/, 'code');

/** 留空时由系统自动编号 */
export const autoCode = () =>
  z.preprocess((v) => (typeof v === 'string' && v.trim() === '' ? null : v), code().nullish());

export const ref = () => id();
export const optionalRef = () => id().nullish().transform((v) => v ?? null);

export const currencyCode = () =>
  z.string({ error: 'required' }).trim().toUpperCase().regex(/^[A-Z]{3}$/, 'currency');

export const countryCode = () =>
  z.string({ error: 'required' }).trim().toUpperCase().regex(/^[A-Z]{2}$/, 'invalid');

export const int = (min: number, max: number) =>
  z.number({ error: 'required' }).int('integer').min(min, 'range').max(max, 'range');

export const flag = () => z.boolean({ error: 'invalid' });

/** 去掉多余的 0,使 "7.10" 与 "7.1" 视为同一个值 */
export const normalizeDecimal = (v: string) => {
  const [whole = '0', fraction = ''] = v.split('.');
  const w = whole.replace(/^0+(?=\d)/, '');
  const f = fraction.replace(/0+$/, '');
  return f ? `${w}.${f}` : w;
};

/** 金额、汇率、数量一律用字符串传递和校验,不经过浮点数 */
export const decimal = (digits: number, scale: number) =>
  z
    .string({ error: 'required' })
    .trim()
    .min(1, 'required')
    .regex(/^\d+(\.\d+)?$/, 'number')
    .transform(normalizeDecimal)
    .refine((v) => (v.split('.')[0] ?? '').length <= digits - scale, 'range')
    .refine((v) => (v.split('.')[1] ?? '').length <= scale, 'scale');

export const optionalDecimal = (digits: number, scale: number) =>
  z.preprocess((v) => (v === '' || v === undefined ? null : v), decimal(digits, scale).nullable());

export const isZero = (v: string) => /^0(\.0*)?$/.test(v);

/** 比较两个非负十进制字符串,不经过浮点数 */
export const compareDecimal = (a: string, b: string) => {
  const [aw = '0', af = ''] = normalizeDecimal(a).split('.');
  const [bw = '0', bf = ''] = normalizeDecimal(b).split('.');
  const len = Math.max(af.length, bf.length);
  const diff = BigInt(aw + af.padEnd(len, '0')) - BigInt(bw + bf.padEnd(len, '0'));
  return diff > 0n ? 1 : diff < 0n ? -1 : 0;
};

/** 把非负十进制字符串放大成整数,用来做没有误差的计算 */
/** 小数变成整数,例如 '1.5' 留 2 位是 150。多出来的小数位去掉,免得变大一百倍 */
export const toInteger = (v: string, scale: number) => {
  const [whole = '0', fraction = ''] = normalizeDecimal(v).split('.');
  return BigInt(whole + fraction.padEnd(scale, '0').slice(0, scale));
};
export const fromInteger = (v: bigint, scale: number) => {
  const digits = v.toString().padStart(scale + 1, '0');
  return normalizeDecimal(scale ? `${digits.slice(0, -scale)}.${digits.slice(-scale)}` : digits);
};

/** a 和 b 相差 b 的百分之几,四舍五入到整数。b 不能是 0 */
export const differencePercent = (a: string, b: string) => {
  const [x, y] = [toInteger(a, 8), toInteger(b, 8)];
  return Number(((x > y ? x - y : y - x) * 200n + y) / (y * 2n));
};

export const day = () => z.iso.date({ error: 'date' });

export const email = () =>
  z
    .string()
    .trim()
    .max(200, 'tooLong')
    .refine((v) => v === '' || z.email().safeParse(v).success, 'email')
    .nullish()
    .transform((v) => v ?? '');

export const month = () => z.string({ error: 'required' }).regex(/^\d{4}-(0[1-9]|1[0-2])$/, 'invalid');
