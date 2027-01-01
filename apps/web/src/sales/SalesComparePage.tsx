import { useEffect } from 'react';
import { DatePicker, Segmented } from 'antd';
import dayjs from 'dayjs';
import { Link, useSearchParams } from 'react-router';
import { COMPARE_BY, COMPARE_FILTERS } from '@erp/shared';
import type { Row } from '../api';
import { localName, useI18n } from '../i18n';
import { ListPage } from '../ListPage';
import { grouped, TitleCell } from '../ui';

const day = (d: dayjs.Dayjs) => d.format('YYYY-MM-DD');

/** 每个客户、产品、业务员和去年同一段时间比,谁多了谁少了。默认看最近 12 个月 */
export function SalesComparePage() {
  const { t, locale } = useI18n();
  const [params, setParams] = useSearchParams();
  const ready = params.has('from') && params.has('to');
  useEffect(() => {
    if (ready) return;
    setParams(
      (previous) => {
        const next = new URLSearchParams(previous);
        next.set('from', day(dayjs().subtract(1, 'year').add(1, 'day')));
        next.set('to', day(dayjs()));
        return next;
      },
      { replace: true },
    );
  }, [ready, setParams]);
  if (!ready) return null;
  const [from, to, by] = [params.get('from')!, params.get('to')!, params.get('by') ?? 'customer'];
  const orders = (r: Row) => `/orders?${new URLSearchParams({ status: 'CONFIRMED', from, to, ...(by === 'customer' ? { customerId: r.id } : { productId: r.id }) })}`;
  return (
    <ListPage
      title={t('sales-compare')}
      name={t('compare.list')}
      emptyText={t('compare.empty')}
      url="/sales-stats/compare"
      search={t('compare.search')}
      exportAs="sales-compare"
      status={{ label: t('compare.status.ALL'), options: COMPARE_FILTERS.slice(1).map((value) => ({ value, label: t(`compare.status.${value}`) })) }}
      filters={({ change }) => (
        <>
          <Segmented value={by} onChange={(v) => change({ by: v === 'customer' ? null : v })} options={COMPARE_BY.map((v) => ({ value: v as string, label: t(`compare.by.${v}`) }))} />
          <DatePicker.RangePicker allowClear={false} className="range" style={{ width: 250 }} value={[dayjs(from), dayjs(to)]} onChange={(v) => v?.[0] && v[1] && change({ from: day(v[0]), to: day(v[1]) })} />
        </>
      )}
      summary={(data) => (
        <span className="num">
          {t('compare.now')} <b>{grouped(data.amount)}</b> · {t('compare.before')} <b>{grouped(data.previous)}</b>{' '}
          <span className="muted">{t('compare.note', { from: data.previousFrom, to: data.previousTo, base: data.baseCurrencyCode })}</span>
        </span>
      )}
      columns={() => [
        {
          title: t(`compare.by.${by as 'customer'}`),
          render: (_, r) => {
            const cell = <TitleCell mark={by !== 'product' || undefined} title={localName(locale, r) || t('category.none')} sub={r.code} />;
            return by === 'owner' || by === 'category' ? cell : <Link to={orders(r)}>{cell}</Link>;
          },
        },
        { title: t('compare.now'), align: 'right', render: (_, r) => <Period amount={r.amount} count={r.count} quantity={r.quantity} unit={r.unitCode} strong /> },
        { title: t('compare.before'), align: 'right', render: (_, r) => <Period amount={r.previous} count={r.previousCount} quantity={r.previousQuantity} unit={r.unitCode} /> },
        {
          title: t('compare.change'),
          align: 'right',
          render: (_, r) => {
            const down = r.change.startsWith('-');
            const why = r.previousCount === 0 ? t('compare.status.NEW') : r.count === 0 ? t('compare.status.LOST') : r.percent !== null && `${r.percent.replace('-', '−')}%`;
            return (
              <span className={`num nowrap${down ? ' negative' : ''}`}>
                <b>{r.change === '0' ? '0' : `${down ? '−' : '+'}${grouped(r.change.replace('-', ''))}`}</b>
                <small className="block">{why}</small>
              </span>
            );
          },
        },
        { title: t('compare.last'), width: 130, render: (_, r) => <span className="num nowrap">{r.last}</span> },
      ]}
    />
  );
}

function Period({ amount, count, quantity, unit, strong }: { amount: string; count: number; quantity: string | null; unit: string | null; strong?: boolean }) {
  const { t } = useI18n();
  return (
    <span className="num nowrap">
      {strong ? <b>{grouped(amount)}</b> : grouped(amount)}
      <small className="muted block">{quantity === null ? t('compare.orderCount', { n: count }) : `${grouped(quantity)} ${unit}`}</small>
    </span>
  );
}
