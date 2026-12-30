import { DatePicker, Form } from 'antd';
import dayjs from 'dayjs';
import type { ApprovalReason, SalesKind, SalesStatus } from '@erp/shared';
import { useI18n, type Key } from '../i18n';
import { RemoteSelect, type RemoteSelectProps } from '../RemoteSelect';

export const localToday = () => dayjs().format('YYYY-MM-DD');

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
export function DateItem({ name, label, required, disabled }: { name: string; label: Key; required?: boolean; disabled?: boolean }) {
  const { t } = useI18n();
  return (
    <Form.Item
      name={name}
      label={t(label)}
      required={required}
      getValueProps={(v?: string) => ({ value: v ? dayjs(v) : undefined })}
      normalize={(v: dayjs.Dayjs | null) => v?.format('YYYY-MM-DD') ?? null}
    >
      <DatePicker style={{ width: '100%' }} disabled={disabled} />
    </Form.Item>
  );
}
