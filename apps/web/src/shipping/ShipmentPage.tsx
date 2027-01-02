import { SHIPMENT_STATUSES } from '@erp/shared';
import { useCan } from '../api';
import { useI18n } from '../i18n';
import { ListPage, OpenLink } from '../ListPage';
import { localToday } from '../sales/common';
import { grouped, TitleCell } from '../ui';
import { ShipmentStatusTag } from './common';
import { ShipmentDrawer } from './ShipmentDrawer';

export function ShipmentPage() {
  const { t } = useI18n();
  const can = useCan();
  const today = localToday();
  return (
    <ListPage
      exportAs="shipments"
      title={t('shipments')}
      name={t('shipping.name')}
      url="/shipments"
      search={t('shipping.search')}
      emptyText={t('shipping.empty')}
      newLabel={can('shipment.edit') ? t('shipping.new') : undefined}
      status={{
        label: t('sales.notVoid'),
        options: [
          ...SHIPMENT_STATUSES.map((s) => ({ value: s, label: t(`shipping.status.${s}`) })),
          { value: 'DOCS', label: t('shipping.docsOnly') },
          { value: 'all', label: t('ui.all') },
        ],
      }}
      columns={() => [
        {
          title: t('f.customer'),
          render: (_, r) => (
            <OpenLink id={r.id}>
              <TitleCell mark title={r.customerName} sub={r.code} />
            </OpenLink>
          ),
        },
        {
          title: t('orders'),
          render: (_, r) => (r.orders.length > 2 ? t('shipping.orders', { codes: r.orders.slice(0, 2).join(', '), n: r.orders.length }) : r.orders.join(', ')),
        },
        {
          title: t('f.shipDate'),
          width: 170,
          render: (_, r) => (
            <span className="tags">
              <span className="num nowrap">{r.shippedOn ?? r.date}</span>
              {['DRAFT', 'READY'].includes(r.status) && r.date < today && <span className="code-chip warn">{t('purchase.late')}</span>}
            </span>
          ),
        },
        {
          title: t('f.total'),
          width: 160,
          align: 'right',
          render: (_, r) => (
            <span className="num nowrap">
              <b>{grouped(r.total)}</b> {r.currencyCode}
            </span>
          ),
        },
        {
          title: t('shipping.voyage'),
          render: (_, r) => (r.vessel || r.etd) && <TitleCell title={r.vessel || '–'} sub={[r.etd && `ETD ${r.etd}`, r.eta && `ETA ${r.eta}`].filter(Boolean).join(' · ')} />,
        },
        {
          title: t('ui.status'),
          width: 180,
          render: (_, r) => (
            <span className="tags">
              <ShipmentStatusTag status={r.status} />
              {r.status === 'SHIPPED' && !r.docsReleasedOn && <span className="code-chip">{t('shipping.docsWaiting')}</span>}
            </span>
          ),
        },
      ]}
    >
      {(id, { open, close }) => <ShipmentDrawer key={id} id={id === 'new' ? null : id} onOpen={open} onClose={close} />}
    </ListPage>
  );
}
