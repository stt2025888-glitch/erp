import { PRODUCTION_STATUSES } from '@erp/shared';
import { useCan } from '../api';
import { localName, useI18n } from '../i18n';
import { ListPage, OpenLink } from '../ListPage';
import { ProductMark, TitleCell } from '../ui';
import { DueDate, FinishProgress, ProductionStatusTag } from './common';
import { ProductionDrawer } from './ProductionDrawer';

export function ProductionPage() {
  const { t, locale } = useI18n();
  const can = useCan();
  return (
    <ListPage
      title={t('production-orders')}
      name={t('production.name')}
      emptyText={t('production.empty')}
      url="/production/orders"
      search={t('production.search')}
      newLabel={can('production.edit') ? t('production.new') : undefined}
      status={{
        label: t('production.open'),
        options: [
          { value: 'LATE', label: t('production.late') },
          ...PRODUCTION_STATUSES.map((s) => ({ value: s, label: t(`production.status.${s}`) })),
          { value: 'all', label: t('ui.all') },
        ],
      }}
      columns={() => [
        {
          title: t('f.product'),
          render: (_, r) => (
            <OpenLink id={r.id}>
              <TitleCell mark={<ProductMark type={r.type} />} title={localName(locale, r)} sub={[r.code, r.productCode, r.spec].filter(Boolean).join(' · ')} />
            </OpenLink>
          ),
        },
        { title: t('f.salesLineId'), width: 140, render: (_, r) => r.salesOrderCode || <span className="muted">{t('production.forStock')}</span> },
        { title: t('production.finished'), width: 190, render: (_, r) => <FinishProgress row={r} /> },
        {
          title: t('production.current'),
          render: (_, r) =>
            r.current && (
              <TitleCell title={r.current.name} sub={[t(r.current.type === 'OUTSOURCED' ? 'operation.OUTSOURCED' : 'operation.INHOUSE'), t('production.goodN', { n: r.current.good })].join(' · ')} />
            ),
        },
        { title: t('f.finishBy'), width: 180, render: (_, r) => <DueDate row={r} /> },
        { title: t('ui.status'), width: 110, render: (_, r) => <ProductionStatusTag status={r.status} /> },
      ]}
    >
      {(id, { open, close }) => <ProductionDrawer key={id} id={id === 'new' ? null : id} onOpen={open} onClose={close} />}
    </ListPage>
  );
}
