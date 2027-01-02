import { BulbOutlined, CarryOutOutlined, SendOutlined } from '@ant-design/icons';
import { DatePicker, Result, Segmented, Skeleton } from 'antd';
import { keepPreviousData, useQuery } from '@tanstack/react-query';
import dayjs from 'dayjs';
import { Link, useSearchParams } from 'react-router';
import { SEVERITIES } from '@erp/shared';
import { api } from '../api';
import { errorText, localName, useI18n, type Key } from '../i18n';
import { everyMonth, MonthChart, Ring, Stat } from '../stats';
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
  repeats: Group[];
  solvers: Group[];
  actions: { total: number; done: number; onTime: number; overdue: number };
  shipments: number;
  perHundred: string | null;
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
  const share = (n: number) => `${Math.round((n / Math.max(1, s!.total)) * 100)}%`;
  const bars = (title: Key, list: Group[], param: string | ((g: Group) => Record<string, string>), name: (g: Group) => string = (g) => localName(locale, g), long = false) => (
    <section className="panel panel-pad">
      <h2>{t(title)}</h2>
      {list.length === 0 && <p className="muted">{t('quality.stat.none')}</p>}
      {list.map((g) => (
        <Link className={long ? 'bar long' : 'bar'} key={g.id} to={to_(typeof param === 'string' ? { [param]: g.id } : param(g))} title={t('quality.stat.count', { name: name(g), n: g.count })}>
          <span>{name(g)}</span>
          <span className="bar-track">
            <i style={{ width: share(g.count) }} />
          </span>
          <b className="num">{g.count}</b>
          <small className="muted num">{share(g.count)}</small>
        </Link>
      ))}
    </section>
  );
  const yearStart = dayjs().startOf('year').format('YYYY-MM-DD');
  const twelve = day(dayjs().subtract(11, 'month').startOf('month'));
  const preset = all ? 'all' : to !== today ? '' : from === yearStart ? 'year' : from === twelve ? 'months' : '';
  const [type, product] = [s?.defectTypes[0], s?.products[0]];
  const months = s ? everyMonth(s.months, today, (month) => ({ month, count: 0 })) : [];

  return (
    <>
      <PageHead title={t('quality-stats')} note={<span className="hide-small">{t('quality.stat.note')}</span>} />
      <div className="panel" style={{ marginBottom: 18 }}>
        <div className="panel-tools stat-filters" style={{ paddingBottom: 16 }}>
          <Segmented
            value={preset}
            onChange={(v) => change(v === 'months' ? { from: twelve, to: today, range: null } : { from: null, to: null, range: v === 'all' ? 'all' : null })}
            options={(['year', 'months', 'all'] as const).map((v) => ({ value: v as string, label: t(`quality.range.${v}`) }))}
          />
          <DatePicker.RangePicker
            allowClear={false}
            className="range"
            style={{ width: 250 }}
            value={all ? null : [dayjs(from), dayjs(to)]}
            onChange={(v) => v?.[0] && v[1] && change({ from: day(v[0]), to: day(v[1]), range: null })}
          />
          <CustomerSelect
            allowClear
            aria-label={t('f.customer')}
            placeholder={t('f.customer')}
            value={params.get('customerId')}
            onChange={(customerId) => change({ customerId })}
          />
          <ProductSelect
            allowClear
            aria-label={t('f.product')}
            placeholder={t('f.product')}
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
          <section className="hero stat-hero">
            <Ring share={s.total ? s.closed / s.total : 0} text={s.total ? share(s.closed) : '–'} name={t('quality.stat.rate')} />
            <div className="stats">
              <Stat to={to_({})} value={s.total} name={t('quality.stat.total')} />
              <Stat to={to_({ status: 'UNFINISHED' })} value={s.unfinished} name={t('quality.stat.unfinished')} />
              <Stat to={to_({ status: 'OVERDUE' })} value={s.overdue} name={t('quality.stat.overdue')} late={s.overdue > 0} />
              <Stat to={to_({ status: 'CLOSED' })} value={s.closed} name={t('quality.stat.closed')} />
              <Stat value={s.averageDays ?? '–'} name={t('quality.stat.days')} />
            </div>
            {/* 发货太少时比例没有意义 */}
            {s.perHundred && s.shipments >= 10 && (
              <p>
                <SendOutlined />
                {t('qstat.perHundred', { shipments: s.shipments, n: s.perHundred })}
              </p>
            )}
            {s.actions.total > 0 && (
              <p>
                <CarryOutOutlined />
                {t('qstat.actions', s.actions)}
              </p>
            )}
            {type && (
              <p>
                <BulbOutlined />
                {t('quality.stat.topType', { name: localName(locale, type), n: type.count, share: share(type.count) })}
                {product && t('quality.stat.topProduct', { name: localName(locale, product), n: product.count })}
              </p>
            )}
          </section>
          <div className="chart-top">
            <MonthChart
              title={t('quality.stat.months')}
              months={months.map((m) => ({
                month: m.month,
                value: m.count,
                label: m.count || '',
                hint: t('quality.stat.count', { name: m.month, n: m.count }),
                to: to_({ from: `${m.month}-01`, to: day(dayjs(`${m.month}-01`).endOf('month')) }),
              }))}
            />
            {bars('quality.stat.defectTypes', s.defectTypes, 'defectTypeId')}
          </div>
          <div className="chart-grid">
            {bars('quality.stat.severities', SEVERITIES.flatMap((v) => s.severities.filter((g) => g.id === v)), 'severity', (g) => t(`quality.severity.${g.id}` as Key))}
            {bars('quality.stat.causeTypes', s.causeTypes, 'causeType', (g) => t(`quality.cause.${g.id}` as Key))}
            {bars('quality.stat.products', s.products, 'productId', undefined, true)}
            {bars('quality.stat.customers', s.customers, 'customerId', undefined, true)}
            {s.repeats.length > 0 &&
              bars('qstat.repeats', s.repeats, (g) => ({ productId: g.id.split('|')[0]!, defectTypeId: g.id.split('|')[1]! }), undefined, true)}
            {s.solvers.length > 0 && bars('qstat.solvers', s.solvers, 'assigneeId')}
          </div>
        </>
      )}
    </>
  );
}
