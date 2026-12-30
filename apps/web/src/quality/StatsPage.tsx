import { Button, DatePicker, Result, Skeleton } from 'antd';
import { keepPreviousData, useQuery } from '@tanstack/react-query';
import dayjs from 'dayjs';
import { Link, useSearchParams } from 'react-router';
import { api } from '../api';
import { errorText, localName, useI18n, type Key } from '../i18n';
import { PageHead } from '../ui';
import { CustomerSelect, localToday, ProductSelect } from './common';

interface Group {
  id: string;
  nameZh: string;
  nameEn: string;
  count: number;
}
interface Stats {
  total: number;
  closed: number;
  unfinished: number;
  overdue: number;
  averageDays: string | null;
  months: { month: string; count: number }[];
  defectTypes: Group[];
  causeTypes: Group[];
  severities: Group[];
  products: Group[];
  customers: Group[];
}

/** 汇总分析。每个数字都能点进列表看明细 */
export function StatsPage() {
  const { t, locale } = useI18n();
  const [params, setParams] = useSearchParams();
  const today = localToday();
  // 默认看今年
  const from = params.get('from') ?? dayjs().startOf('year').format('YYYY-MM-DD');
  const to = params.get('to') ?? today;
  const all = params.get('range') === 'all';
  const filter: Record<string, string> = { ...(!all && { from, to }) };
  for (const name of ['customerId', 'productId']) if (params.get(name)) filter[name] = params.get(name)!;
  const query = new URLSearchParams({ ...filter, today }).toString();
  const stats = useQuery({
    queryKey: ['quality', 'stats', query],
    queryFn: () => api<Stats>('GET', `/quality/stats?${query}`),
    placeholderData: keepPreviousData,
  });
  const change = (values: Record<string, string | null>) =>
    setParams((previous) => {
      const next = new URLSearchParams(previous);
      for (const [name, value] of Object.entries(values)) {
        if (value) next.set(name, value);
        else next.delete(name);
      }
      return next;
    });
  const to_ = (extra: Record<string, string>) => `/quality-cases?${new URLSearchParams({ ...filter, ...extra })}`;
  const s = stats.data;
  const day = (d: dayjs.Dayjs) => d.format('YYYY-MM-DD');
  const bars = (title: Key, list: Group[], param: string, name: (g: Group) => string = (g) => localName(locale, g)) => (
    <section className="panel panel-pad">
      <h2>{t(title)}</h2>
      {list.length === 0 && <p className="muted">{t('quality.stat.none')}</p>}
      {list.map((g) => (
        <Link className="bar" key={g.id} to={to_({ [param]: g.id })} title={t('quality.stat.count', { name: name(g), n: g.count })}>
          <span>{name(g)}</span>
          <span className="bar-track">
            <i style={{ width: `${(g.count / Math.max(...list.map((x) => x.count))) * 85}%` }} />
            {g.count}
          </span>
        </Link>
      ))}
    </section>
  );
  const months = s ? everyMonth(s.months) : [];
  const most = Math.max(1, ...months.map((m) => m.count));

  return (
    <>
      <PageHead title={t('quality-stats')} note={<span className="hide-small">{t('quality.stat.note')}</span>} />
      <div className="panel" style={{ marginBottom: 18 }}>
        <div className="panel-tools" style={{ paddingBottom: 16 }}>
          <DatePicker.RangePicker
            allowClear={false}
            value={all ? null : [dayjs(from), dayjs(to)]}
            onChange={(v) => v?.[0] && v[1] && change({ from: day(v[0]), to: day(v[1]), range: null })}
          />
          <Button onClick={() => change({ from: null, to: null, range: null })}>{t('quality.range.year')}</Button>
          <Button onClick={() => change({ from: day(dayjs().subtract(11, 'month').startOf('month')), to: today, range: null })}>
            {t('quality.range.months')}
          </Button>
          <Button onClick={() => change({ from: null, to: null, range: 'all' })}>{t('quality.range.all')}</Button>
          <CustomerSelect
            allowClear
            aria-label={t('f.customer')}
            placeholder={t('f.customer')}
            style={{ width: 220 }}
            value={params.get('customerId')}
            onChange={(customerId) => change({ customerId })}
          />
          <ProductSelect
            allowClear
            aria-label={t('f.product')}
            placeholder={t('f.product')}
            style={{ width: 220 }}
            value={params.get('productId')}
            onChange={(productId) => change({ productId })}
          />
        </div>
      </div>
      {stats.error ? (
        <Result status="warning" title={t('ui.loadFailed')} subTitle={errorText(t, stats.error.message)} />
      ) : !s ? (
        <Skeleton active />
      ) : (
        <>
          <div className="tiles">
            <Link className="panel tile" to={to_({})}><b>{s.total}</b>{t('quality.stat.total')}</Link>
            <Link className="panel tile" to={to_({ status: 'UNFINISHED' })}><b>{s.unfinished}</b>{t('quality.stat.unfinished')}</Link>
            <Link className={`panel tile${s.overdue ? ' late' : ''}`} to={to_({ status: 'OVERDUE' })}><b>{s.overdue}</b>{t('quality.stat.overdue')}</Link>
            <Link className="panel tile" to={to_({ status: 'CLOSED' })}><b>{s.closed}</b>{t('quality.stat.closed')}</Link>
            <div className="panel tile"><b>{s.averageDays ?? '–'}</b>{t('quality.stat.days')}</div>
          </div>
          {months.length > 0 && (
            <section className="panel panel-pad chart-wide">
              <h2>{t('quality.stat.months')}</h2>
              <div className="columns">
                {months.map((m) => (
                  <Link
                    key={m.month}
                    to={to_({ from: `${m.month}-01`, to: day(dayjs(`${m.month}-01`).endOf('month')) })}
                    title={t('quality.stat.count', { name: m.month, n: m.count })}
                  >
                    {m.count || ''}
                    <i style={{ height: `${(m.count / most) * 84}%` }} />
                  </Link>
                ))}
              </div>
              <div className="column-names" aria-hidden>
                {months.map((m) => <span className="num" key={m.month}>{m.month.slice(2)}</span>)}
              </div>
            </section>
          )}
          <div className="chart-grid">
            {bars('quality.stat.defectTypes', s.defectTypes, 'defectTypeId')}
            {bars('quality.stat.causeTypes', s.causeTypes, 'causeType', (g) => t(`quality.cause.${g.id}` as Key))}
            {bars('quality.stat.products', s.products, 'productId')}
            {bars('quality.stat.customers', s.customers, 'customerId')}
            {bars('quality.stat.severities', s.severities, 'severity', (g) => t(`quality.severity.${g.id}` as Key))}
          </div>
        </>
      )}
    </>
  );
}

/** 没有反馈的月份也要占一格,否则看起来像连续的。最多显示最近 24 个月 */
function everyMonth(list: Stats['months']) {
  const [first, last] = [list[0], list.at(-1)];
  if (!first || !last) return [];
  const counts = new Map(list.map((m) => [m.month, m.count]));
  const result: Stats['months'] = [];
  for (let d = dayjs(`${first.month}-01`); d.format('YYYY-MM') <= last.month; d = d.add(1, 'month')) {
    const month = d.format('YYYY-MM');
    result.push({ month, count: counts.get(month) ?? 0 });
  }
  return result.slice(-24);
}
