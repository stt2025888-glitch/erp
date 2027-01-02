import { RETURN_STATUSES } from '@erp/shared';
import { useLocation } from 'react-router';
import { useCan } from '../api';
import { Money } from '../finance/common';
import { useI18n } from '../i18n';
import { ListPage, OpenLink } from '../ListPage';
import { TitleCell } from '../ui';
import { returnKind, ReturnStatusTag } from './common';
import { ReturnDrawer } from './ReturnDrawer';

export function ReturnPage() {
  const { t } = useI18n();
  const can = useCan();
  const reason: string | undefined = useLocation().state?.reason; // 从质量反馈点进来的
  return (
    <ListPage
      title={t('customer-returns')}
      name={t('return.name')}
      url="/customer-returns"
      search={t('return.search')}
      emptyText={t('return.empty')}
      newLabel={can('shipment.edit') ? t('return.new') : undefined}
      status={{
        label: t('sales.notVoid'),
        options: [...RETURN_STATUSES.map((s) => ({ value: s, label: t(`return.status.${s}`) })), { value: 'all', label: t('ui.all') }],
      }}
      columns={() => [
        {
          title: t('f.customer'),
          render: (_, r) => (
            <OpenLink id={r.id}>
              <TitleCell mark title={r.customerName} sub={`${r.code} · ${r.shipmentCode}`} />
            </OpenLink>
          ),
        },
        { title: t('f.reason'), render: (_, r) => <TitleCell title={returnKind(t, r)} sub={r.reason} /> },
        { title: t('f.returnDate'), width: 120, render: (_, r) => <span className="num nowrap">{r.doneOn ?? r.date}</span> },
        { title: t('f.credit'), width: 160, align: 'right', render: (_, r) => <Money strong value={r.total} currency={r.currencyCode} /> },
        { title: t('ui.status'), width: 140, render: (_, r) => <ReturnStatusTag status={r.status} /> },
      ]}
    >
      {(id, { open, close, params }) => (
        <ReturnDrawer key={id} id={id === 'new' ? null : id} shipmentId={params.get('shipmentId') ?? undefined} reason={reason} onOpen={open} onClose={close} />
      )}
    </ListPage>
  );
}
