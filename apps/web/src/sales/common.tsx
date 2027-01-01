import { DatePicker, Form } from 'antd';
import dayjs from 'dayjs';
import type { ApprovalReason, SalesKind, SalesStatus } from '@erp/shared';
import { useI18n, type Key } from '../i18n';
import { grouped } from '../ui';
import { RemoteSelect, type RemoteSelectProps } from '../RemoteSelect';

export const localToday = () => dayjs().format('YYYY-MM-DD');

/** 超过这么多天没更新的汇率要提醒:单据自动用最新的一条,太旧了金额就不准 */
export const STALE_DAYS = 30;
export const daysBetween = (from: string, to: string) => Math.round((Date.parse(to) - Date.parse(from)) / 86_400_000);

/** 单据用的汇率比单据日期早太多时提醒 */
export function OldRate({ rateDate, date }: { rateDate: string | null; date?: string | null }) {
  const { t } = useI18n();
  const days = rateDate && date ? daysBetween(rateDate, date) : 0;
  return days > STALE_DAYS ? <small className="rate-stale block">{t('sales.rateStale', { n: days })}</small> : null;
}

export function SalesStatusTag({ status }: { status: SalesStatus }) {
  const { t } = useI18n();
  const tone = { DRAFT: 'draft', PENDING: 'wait', EFFECTIVE: 'on', DONE: 'done', VOID: 'off' }[status];
  return <span className={`status ${tone}`}>{t(`sales.status.${status}`)}</span>;
}

/** 需要审批的原因。没有权限看的原因,后端已经去掉 */
export function Reasons({ reasons }: { reasons: ApprovalReason[] }) {
  const { t, locale } = useI18n();
  if (reasons.length === 0) return null;
  return (
    <div>
      {t('sales.reasons')}
      {reasons.map((r) => t(`sales.reason.${r}`)).join(locale === 'zh' ? '；' : '; ')}
    </div>
  );
}

/** 现在的信用额度占用,包括正在审批的这一张。客户没设额度时不显示 */
export function CreditLine({ credit }: { credit?: { limit: string; currencyCode: string; used: string | null; over: boolean } | null }) {
  const { t } = useI18n();
  if (!credit) return null;
  const values = { limit: grouped(credit.limit), used: grouped(credit.used ?? ''), currency: credit.currencyCode };
  const text = t(credit.used === null ? 'sales.creditNoRate' : credit.over ? 'sales.creditOver' : 'sales.creditUse', values);
  return <div className="num">{credit.over ? <b>{text}</b> : text}</div>;
}

/** 客户已经过期没付的钱。没有就不显示 */
export function OverdueLine({ overdue }: { overdue?: { currencyCode: string; amount: string }[] }) {
  const { t } = useI18n();
  if (!overdue?.length) return null;
  return <div className="num">{t('sales.overdueNow', { amount: overdue.map((x) => `${grouped(x.amount)} ${x.currencyCode}`).join(' + ') })}</div>;
}

export interface CustomerOption {
  id: string;
  code: string;
  name: string;
  active: boolean;
  currencyCode: string;
  paymentTermId: string | null;
  tradeTerm: string | null;
  destinationPortId: string | null;
  contacts: { id: string; name: string }[];
  addresses: { id: string; label: string; consignee: string; address: string }[];
}
export function CustomerSelect({ kind, ...props }: RemoteSelectProps<CustomerOption> & { kind: SalesKind }) {
  return <RemoteSelect {...props} url={`/sales/${kind}/options/customers`} label={(c) => [c.code, c.name]} />;
}

/** 表单里的日期一律是 YYYY-MM-DD 字符串 */
export function DateItem({
  name,
  label,
  required,
  disabled,
  bare,
  extra,
}: {
  name: string | (string | number)[];
  label: Key;
  required?: boolean;
  disabled?: boolean;
  /** 放在表格里时不显示标题 */
  bare?: boolean;
  extra?: React.ReactNode;
}) {
  const { t } = useI18n();
  return (
    <Form.Item
      name={name}
      label={bare ? undefined : t(label)}
      required={required}
      extra={extra}
      getValueProps={(v?: string) => ({ value: v ? dayjs(v) : undefined })}
      normalize={(v: dayjs.Dayjs | null) => v?.format('YYYY-MM-DD') ?? null}
    >
      <DatePicker style={{ width: '100%' }} disabled={disabled} aria-label={bare ? t(label) : undefined} />
    </Form.Item>
  );
}

// ───────────── 打印给客户的单据 ─────────────

/** 固定小数位,例:2.5 → 2.50。直接处理字符串,不经过浮点数 */
export const fixed = (v: string, decimals: number) => {
  const [whole = '0', fraction = ''] = v.split('.');
  return grouped(decimals ? `${whole}.${fraction.padEnd(decimals, '0')}` : whole);
};
export const englishDate = (d: string) =>
  new Intl.DateTimeFormat('en-GB', { day: '2-digit', month: 'short', year: 'numeric', timeZone: 'UTC' }).format(new Date(`${d}T00:00:00Z`));

/** 打印单据顶部的公司抬头 */
export function SheetHead({ seller }: { seller: Record<string, string> }) {
  return (
    <header>
      {seller.logoId && <img src={`/api/company-images/${seller.logoId}`} alt="" />}
      <h1>{seller.nameEn || seller.nameZh}</h1>
      <p>{seller.addressEn || seller.addressZh}</p>
      <p>{[seller.phone && `Tel: ${seller.phone}`, seller.email && `Email: ${seller.email}`].filter(Boolean).join('   ')}</p>
    </header>
  );
}
