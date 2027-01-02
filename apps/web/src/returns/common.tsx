import type { ReturnStatus } from '@erp/shared';
import type { Row } from '../api';
import { useI18n, type Key, type T } from '../i18n';
import { RemoteSelect, type RemoteSelectProps } from '../RemoteSelect';

export function ReturnStatusTag({ status }: { status: ReturnStatus }) {
  const { t } = useI18n();
  const tone = { PENDING: 'wait', APPROVED: 'draft', DONE: 'on', VOID: 'off' }[status];
  return <span className={`status ${tone}`}>{t(`return.status.${status}`)}</span>;
}

/** 四种处理办法各有一个短名称 */
export const returnKind = (t: T, r: Row) =>
  t(`return.kind.${r.goodsBack ? 'back' : 'keep'}.${r.replace ? 'replace' : 'credit'}` as Key);

interface ShipmentOption {
  id: string;
  code: string;
  customerName: string;
  shippedOn: string;
  active: boolean;
}
export function ShippedSelect(props: RemoteSelectProps<ShipmentOption>) {
  return <RemoteSelect {...props} url="/customer-returns/options/shipments" label={(s) => [s.code, s.customerName, s.shippedOn]} />;
}
