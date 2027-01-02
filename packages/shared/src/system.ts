import { z } from 'zod';
import { code, currencyCode, email, id, optionalRef, optionalText, text } from './fields.js';
import { completePermissions, PERMISSIONS } from './permissions.js';

export const LOCALES = ['zh', 'en'] as const;
export type Locale = (typeof LOCALES)[number];

export const password = () => z.string({ error: 'required' }).min(10, 'password').max(200, 'tooLong');

const username = () =>
  z
    .string({ error: 'required' })
    .trim()
    .toLowerCase()
    .regex(/^[a-z0-9][a-z0-9._-]{1,49}$/, 'username');

export const setupSchema = z.object({
  companyNameZh: text(200),
  baseCurrencyCode: currencyCode(),
  username: username(),
  name: text(100),
  password: password(),
});

export const loginSchema = z.object({
  username: z.string({ error: 'required' }).trim().toLowerCase().min(1, 'required').max(100, 'tooLong'),
  password: z.string({ error: 'required' }).min(1, 'required').max(200, 'tooLong'),
});

export const changePasswordSchema = z.object({
  currentPassword: z.string({ error: 'required' }).min(1, 'required').max(200, 'tooLong'),
  newPassword: password(),
});

export const localeSchema = z.object({ locale: z.enum(LOCALES) });

export const companySchema = z.object({
  nameZh: text(200),
  nameEn: optionalText(200),
  addressZh: optionalText(500),
  addressEn: optionalText(500),
  phone: optionalText(50),
  email: email(),
  taxNo: optionalText(50),
  baseCurrencyCode: currencyCode(),
  /** 新报价单和新订单自动带出的备注 */
  quotationRemark: optionalText(2000),
  orderRemark: optionalText(2000),
});
/** 打印单据用的公司标志和印章 */
export const COMPANY_IMAGES = ['LOGO', 'SEAL'] as const;

export const userSchema = z.object({
  username: username(),
  name: text(100),
  roleIds: z.array(id()).min(1, 'required').max(20, 'range'),
  departmentId: optionalRef(),
  phone: optionalText(50),
  email: email(),
});
/** 新建用户和重设密码时由管理员给一个临时密码,用户首次登录必须修改 */
export const temporaryPasswordSchema = z.object({ password: password() });

export const roleSchema = z.object({
  code: code(),
  nameZh: text(50),
  nameEn: text(50),
  description: optionalText(200),
  permissions: z.array(z.enum(PERMISSIONS)).max(500, 'range').transform(completePermissions),
});

/** 同事离职或换岗时,把他负责的客户全部交给另一个人 */
/** 临时授权最长几天 */
export const GRANT_DAYS = 90;
/** 能临时给的权限。管理用户和角色的不能,不然拿到的人可以再给别人 */
export const GRANTABLE = PERMISSIONS.filter((p) => !/^(user|role)\./.test(p));
export const grantSchema = z
  .object({
    id: id(),
    permissions: z
      .array(z.enum(PERMISSIONS, { error: 'invalid' }).refine((p) => GRANTABLE.includes(p), 'invalid'), { error: 'required' })
      .min(1, 'required')
      .transform(completePermissions),
    startsAt: z.iso.datetime({ error: 'required' }),
    endsAt: z.iso.datetime({ error: 'required' }),
    note: optionalText(500),
  })
  .refine((v) => v.endsAt > v.startsAt, { path: ['endsAt'], error: 'grantOver' })
  .refine((v) => Date.parse(v.endsAt) - Date.parse(v.startsAt) <= (GRANT_DAYS + 1) * 86_400_000, { path: ['endsAt'], error: 'range' });

export const handoverSchema = z.object({ toUserId: id() });

export interface Me {
  id: string;
  username: string;
  name: string;
  locale: Locale;
  mustChangePassword: boolean;
  permissions: string[];
  isBoss: boolean;
  departmentId: string | null;
  company: { nameZh: string; nameEn: string; baseCurrencyCode: string; quotationRemark: string; orderRemark: string };
}

export interface AuditEntry {
  id: string;
  at: string;
  userName: string;
  entity: string;
  entityId: string;
  label: string;
  action: string;
  changes: Record<string, [unknown, unknown]>;
}

/** 接口出错时统一返回的格式。code 和 fields[].code 由前端翻译 */
export interface ApiError {
  code: string;
  fields?: { path: string; code: string }[];
}
