import { Progress } from 'antd';
import type { BomProduct, ProductionStatus } from '@erp/shared';
import type { Row } from '../api';
import { ProductSelect } from '../bom/ProductSelect';
import { useI18n } from '../i18n';
import { RemoteSelect, type RemoteSelectProps } from '../RemoteSelect';
import { localToday } from '../sales/common';
import { grouped } from '../ui';

export function ProductionStatusTag({ status }: { status: ProductionStatus }) {
  const { t } = useI18n();
  const tone = { DRAFT: 'draft', EFFECTIVE: 'on', DONE: 'done', VOID: 'off' }[status];
  return <span className={`status ${tone}`}>{t(`production.status.${status}`)}</span>;
}

/** 完工入库了多少 */
export function FinishProgress({ row }: { row: Row }) {
  const percent = Math.min(100, Math.floor((Number(row.finished) / Number(row.quantity)) * 100));
  return (
    <div style={{ minWidth: 150 }}>
      <span className="num nowrap">
        <b>{grouped(row.finished)}</b>
        <span className="muted">{` / ${grouped(row.quantity)} ${row.unitCode}`}</span>
      </span>
      <Progress percent={percent} size="small" showInfo={false} aria-label={`${percent}%`} />
    </div>
  );
}

export const isLate = (r: Row) => r.status === 'EFFECTIVE' && r.dueDate && r.dueDate < localToday();

export function DueDate({ row }: { row: Row }) {
  const { t } = useI18n();
  return (
    <span className="tags">
      <span className="num nowrap">{row.dueDate}</span>
      {isLate(row) && <span className="code-chip warn">{t('purchase.late')}</span>}
    </span>
  );
}

export const MakeSelect = (props: RemoteSelectProps<BomProduct>) => <ProductSelect {...props} url="/production/orders/options/products" />;
export const MaterialSelect = (props: RemoteSelectProps<BomProduct>) => <ProductSelect {...props} url="/production/orders/options/materials" />;

type Factory = { id: string; code: string; name: string; active: boolean };
export const FactorySelect = (props: RemoteSelectProps<Factory>) => (
  <RemoteSelect {...props} url="/production/orders/options/suppliers" label={(s) => [s.code, s.name]} />
);
