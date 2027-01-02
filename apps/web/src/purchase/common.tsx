import type { BomProduct, PurchaseReason } from '@erp/shared';
import type { Row } from '../api';
import { ProductSelect } from '../bom/ProductSelect';
import { useI18n } from '../i18n';
import { RemoteSelect, type RemoteSelectProps } from '../RemoteSelect';

export interface SupplierOption {
  id: string;
  code: string;
  name: string;
  active: boolean;
  currencyCode: string;
  paymentTermId: string | null;
  leadTimeDays: number | null;
  contacts: { name: string }[];
}
export function SupplierSelect(props: RemoteSelectProps<SupplierOption>) {
  return <RemoteSelect {...props} url="/purchase/options/suppliers" label={(s) => [s.code, s.name]} />;
}

export type PurchaseProduct = BomProduct & { last?: { unitPrice: string; currencyCode: string; date: string; supplierId: string } | null };
export function PurchaseProductSelect({ supplierId, ...props }: RemoteSelectProps<PurchaseProduct> & { supplierId?: string }) {
  return (
    <ProductSelect
      {...(props as RemoteSelectProps<BomProduct>)}
      url={`/purchase/options/products${supplierId ? `?supplierId=${supplierId}` : ''}`}
    />
  );
}

/** 收了几行。没收过就不显示 */
export function ReceiveProgress({ row }: { row: Row }) {
  const { t } = useI18n();
  if (!row.partly) return null;
  const full = row.receivedLines === row.lineCount;
  return (
    <span className={`code-chip ${full ? 'kind-in' : 'kind-out'}`}>
      {t('purchase.receivedLines', { n: row.receivedLines, total: row.lineCount })}
    </span>
  );
}

export function PurchaseReasons({ reasons }: { reasons: PurchaseReason[] }) {
  const { t, locale } = useI18n();
  if (reasons.length === 0) return null;
  return (
    <div>
      {t('sales.reasons')}
      {reasons.map((r) => t(`purchase.reason.${r}`)).join(locale === 'zh' ? '；' : '; ')}
    </div>
  );
}
