import { TRACKING_FILTERS } from '@erp/shared';
import { useCan, type Row } from '../api';
import { useI18n } from '../i18n';
import { ListPage, OpenLink } from '../ListPage';
import { DaysLeft, TitleCell } from '../ui';
import { CustomerSelect } from './common';
import { SalesDrawer } from './SalesDrawer';

const STEPS = ['shipped', 'ready', 'free', 'arranged', 'none'] as const;

/** 跟单:每张没出够的订单,定金、备货、交期一眼看完 */
export function TrackingPage() {
  const { t } = useI18n();
  const canEdit = useCan()('order.edit');
  return (
    <ListPage
      title={t('order-tracking')}
      name={t('tracking.name')}
      emptyText={t('tracking.empty')}
      url="/sales-tracking"
      search={t('receipt.search')}
      tools={() => null}
      filters={({ params, change }) => (
        <CustomerSelect kind="orders" allowClear aria-label={t('f.customer')} placeholder={t('f.customer')} style={{ width: 240 }} value={params.get('customerId')} onChange={(customerId) => change({ customerId })} />
      )}
      status={{ label: t('tracking.status.OPEN'), options: TRACKING_FILTERS.slice(1).map((value) => ({ value, label: t(`tracking.status.${value}`) })) }}
      columns={() => [
        {
          title: t('f.customer'),
          render: (_, r) => (
            <OpenLink id={r.id}>
              <TitleCell mark title={r.customerName} sub={[r.code, r.customerRef].filter(Boolean).join(' · ')} />
            </OpenLink>
          ),
        },
        {
          title: t('f.deliveryDate'),
          width: 130,
          render: (_, r) =>
            r.deliveryDate && (
              <>
                <span className="num">{r.deliveryDate}</span>
                <div>
                  <DaysLeft date={r.deliveryDate} />
                </div>
              </>
            ),
        },
        {
          title: t('tracking.deposit'),
          width: 110,
          render: (_, r) => (r.needsDeposit ? <span className={`code-chip${r.depositDue ? ' warn' : ' kind-in'}`}>{t(r.depositDue ? 'tracking.depositDue' : 'tracking.depositPaid')}</span> : <span className="muted">{t('tracking.noDeposit')}</span>),
        },
        { title: t('tracking.goods'), width: 250, render: (_, r) => <Goods row={r} /> },
        {
          title: t('tracking.alerts'),
          width: 170,
          render: (_, r) => (
            <span className="tags">
              {r.risk && <span className="code-chip warn">{t(`tracking.risk.${r.risk as 'LATE'}`)}</span>}
              {r.overdue && <span className="code-chip warn">{t('tracking.overdue')}</span>}
            </span>
          ),
        },
        {
          title: t('task.next'),
          width: 140,
          render: (_, r) =>
            r.taskTitle && (
              <>
                {r.taskTitle}
                <div>
                  <DaysLeft date={r.taskDue} />
                </div>
              </>
            ),
        },
        { title: t('f.owner'), width: 90, dataIndex: 'ownerName' },
      ]}
    >
      {(id, { open, close }) => <SalesDrawer key={id} kind="orders" id={id} tab="progress" canEdit={canEdit} onOpen={open} onClose={close} />}
    </ListPage>
  );
}

function Goods({ row }: { row: Row }) {
  const { t } = useI18n();
  const steps = STEPS.filter((s) => row[s] > 0);
  return (
    <div className="goods-steps">
      <div className="track" aria-hidden>
        {steps.map((s) => (
          <i key={s} className={s} style={{ flex: row[s] }} />
        ))}
      </div>
      <small className="muted num">
        {steps.map((s) => `${t(`tracking.${s}`)} ${row[s]}`).join(' · ')}
      </small>
      {row.arranged > 0 && row.comingDate && <small className="muted num block">{t('tracking.coming', { date: row.comingDate })}</small>}
    </div>
  );
}
