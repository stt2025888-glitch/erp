import type { ShipmentStatus } from '@erp/shared';
import { useI18n } from '../i18n';
import { RemoteSelect, type RemoteSelectProps } from '../RemoteSelect';
import type { CustomerOption } from '../sales/common';

export function ShipmentStatusTag({ status }: { status: ShipmentStatus }) {
  const { t } = useI18n();
  const tone = { DRAFT: 'draft', READY: 'wait', SHIPPED: 'on', VOID: 'off' }[status];
  return <span className={`status ${tone}`}>{t(`shipping.status.${status}`)}</span>;
}

export type ShipmentCustomer = Pick<CustomerOption, 'id' | 'code' | 'name' | 'active' | 'addresses'> & { currencies: string[] };
/** 只列有生效订单的客户 */
export function ShipmentCustomerSelect(props: RemoteSelectProps<ShipmentCustomer>) {
  return <RemoteSelect {...props} url="/shipments/options/customers" label={(c) => [c.code, c.name]} />;
}
