import { Select } from 'antd';
import dayjs from 'dayjs';
import { Link, Navigate, useSearchParams } from 'react-router';
import { useCan } from '../api';
import { DateRange } from '../finance/common';
import { whole } from '../finance/OverviewPage';
import { useI18n } from '../i18n';
import { ListPage } from '../ListPage';
import { TitleCell } from '../ui';

/** 供应商表现:准时、退货和来料检验 */
export function SupplierPerformancePage() {
  const { t } = useI18n();
  const canOpen = useCan()('supplier.view');
  const [params] = useSearchParams();
  // 一定要有一段时间。没有就看最近一年
  if (!params.get('from') || !params.get('to')) {
    const next = new URLSearchParams(params);
    if (!next.get('to')) next.set('to', dayjs().format('YYYY-MM-DD'));
    if (!next.get('from')) next.set('from', dayjs(next.get('to')).subtract(1, 'year').add(1, 'day').format('YYYY-MM-DD'));
    return <Navigate replace to={`/supplier-performance?${next}`} />;
  }
  const none = <span className="muted">–</span>;
  return (
    <ListPage
      exportAs="supplier-performance"
      title={t('supplier-performance')}
      name={t('suppliers')}
      emptyText={t('perf.empty')}
      url="/purchase/performance"
      search={t('perf.search')}
      tools={() => <span className="muted hide-small">{t('perf.note')}</span>}
      filters={(tools) => (
        <>
          <DateRange {...tools} />
          <Select aria-label={t('perf.sort')} style={{ minWidth: 150 }} value={params.get('sort') ?? 'amount'} onChange={(sort) => tools.change({ sort: sort === 'amount' ? null : sort })} options={(['amount', 'late', 'returned'] as const).map((s) => ({ value: s, label: t(`perf.sort.${s}`) }))} />
        </>
      )}
      summary={(d) =>
        d.totals && (
          <>
            <span>
              {t('perf.amount')} <b>{`${whole(d.totals.amount)} ${d.baseCurrencyCode}`}</b>
            </span>
            {d.totals.onTimePercent !== null && (
              <span>
                {t('perf.onTime')} <b>{`${d.totals.onTimePercent}%`}</b>
              </span>
            )}
            {d.totals.inspections > 0 && (
              <span>
                {t('perf.inspections')} <b>{t('perf.failedOf', { failed: d.totals.failed, n: d.totals.inspections })}</b>
              </span>
            )}
          </>
        )
      }
      columns={({ data }) => [
        {
          title: t('f.supplier'),
          render: (_, r) => {
            const name = <TitleCell mark title={r.name} sub={r.code} />;
            return canOpen ? <Link to={`/suppliers?open=${r.id}`}>{name}</Link> : name;
          },
        },
        { title: t('perf.orders'), width: 100, align: 'right', render: (_, r) => <Link className="num" to={`/purchase-orders?status=all&q=${encodeURIComponent(r.name)}`}>{r.orders}</Link> },
        { title: `${t('perf.amount')}${data ? ` (${data.baseCurrencyCode})` : ''}`, align: 'right', render: (_, r) => <span className="num nowrap">{whole(r.amount)}</span> },
        {
          title: t('perf.onTime'),
          width: 200,
          render: (_, r) =>
            r.onTimePercent === null ? (
              none
            ) : (
              <span className={`target-bar${r.late === 0 ? ' reached' : ''}`}>
                <span className="bar-track">
                  <i style={{ width: `${r.onTimePercent}%` }} />
                </span>
                <b className="num">{r.onTimePercent}%</b>
              </span>
            ),
        },
        { title: t('perf.late'), render: (_, r) => (r.late === 0 ? none : <span className="nowrap">{t('perf.lateN', { n: r.late, days: r.lateDays })}</span>) },
        { title: t('perf.returned'), width: 110, align: 'right', render: (_, r) => (r.returnPercent === null || Number(r.returnPercent) === 0 ? none : <span className="num">{r.returnPercent}%</span>) },
        {
          title: t('perf.inspections'),
          render: (_, r) => (r.inspections === 0 ? none : <span className={`nowrap${r.failed ? ' negative' : ''}`}>{t('perf.failedOf', { failed: r.failed, n: r.inspections })}</span>),
        },
      ]}
    />
  );
}
