import { CheckCircleOutlined, ClockCircleOutlined, FieldTimeOutlined, FileSearchOutlined, WarningOutlined } from '@ant-design/icons';
import { DatePicker, Result, Segmented, Skeleton } from 'antd';
import { keepPreviousData, useQuery } from '@tanstack/react-query';
import dayjs from 'dayjs';
import { Link, useSearchParams } from 'react-router';
import { SEVERITIES } from '@erp/shared';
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
  const share = (n: number) => `${Math.round((n / Math.max(1, s!.total)) * 100)}%`;
  const bars = (title: Key, list: Group[], param: string, name: (g: Group) => string = (g) => localName(locale, g)) => (
    <section className="panel panel-pad">
      <h2>{t(title)}</h2>
      {list.length === 0 && <p className="muted">{t('quality.stat.none')}</p>}
      {list.map((g) => (
        <Link className="bar" key={g.id} to={to_({ [param]: g.id })} title={t('quality.stat.count', { name: name(g), n: g.count })}>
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
  const months = s ? everyMonth(s.months, today) : [];
  const most = Math.max(1, ...months.map((m) => m.count));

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
          <div className="tiles">
            <Tile icon={<FileSearchOutlined />} tone={0} to={to_({})} value={s.total} name={t('quality.stat.total')} />
            <Tile icon={<ClockCircleOutlined />} tone={2} to={to_({ status: 'UNFINISHED' })} value={s.unfinished} name={t('quality.stat.unfinished')} />
            <Tile icon={<WarningOutlined />} tone={4} to={to_({ status: 'OVERDUE' })} value={s.overdue} name={t('quality.stat.overdue')} late={s.overdue > 0} />
            <Tile icon={<CheckCircleOutlined />} tone={1} to={to_({ status: 'CLOSED' })} value={s.closed} name={t('quality.stat.closed')} />
            <Tile icon={<FieldTimeOutlined />} tone={5} value={s.averageDays ?? '–'} name={t('quality.stat.days')} />
          </div>
          {type && (
            <p className="insight">
              {t('quality.stat.topType', { name: localName(locale, type), n: type.count, share: share(type.count) })}
              {product && t('quality.stat.topProduct', { name: localName(locale, product), n: product.count })}
            </p>
          )}
          <div className="chart-top">
            <section className="panel panel-pad chart-months">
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
                {months.map((m) => <span className="num" key={m.month}><i>{m.month.slice(2, 5)}</i>{m.month.slice(5)}</span>)}
              </div>
            </section>
            <div className="chart-side">
              {bars('quality.stat.severities', SEVERITIES.flatMap((v) => s.severities.filter((g) => g.id === v)), 'severity', (g) => t(`quality.severity.${g.id}` as Key))}
              <section className="panel panel-pad">
                <h2>{t('quality.stat.rate')}</h2>
                <div className="rate">
                  <b className="num">{s.total ? share(s.closed) : '–'}</b>
                  <span className="muted">{t('quality.stat.rateText', { closed: s.closed, open: s.unfinished })}</span>
                </div>
                <span className="bar-track">
                  <i style={{ width: s.total ? share(s.closed) : 0 }} />
                </span>
              </section>
            </div>
          </div>
          <div className="chart-grid">
            {bars('quality.stat.defectTypes', s.defectTypes, 'defectTypeId')}
            {bars('quality.stat.causeTypes', s.causeTypes, 'causeType', (g) => t(`quality.cause.${g.id}` as Key))}
            {bars('quality.stat.products', s.products, 'productId')}
            {bars('quality.stat.customers', s.customers, 'customerId')}
          </div>
        </>
      )}
    </>
  );
}

function Tile({ icon, tone, value, name, to, late }: { icon: React.ReactNode; tone: number; value: React.ReactNode; name: string; to?: string; late?: boolean }) {
  const content = (
    <>
      <span className={`icon tone-${tone}`}>{icon}</span>
      <span>
        <b>{value}</b>
        {name}
      </span>
    </>
  );
  const className = `panel tile${late ? ' late' : ''}`;
  return to ? <Link className={className} to={to}>{content}</Link> : <div className={className}>{content}</div>;
}

/** 没有反馈的月份也要占一格。至少显示 12 个月,最多 24 个月 */
function everyMonth(list: Stats['months'], today: string) {
  const counts = new Map(list.map((m) => [m.month, m.count]));
  const last = [today.slice(0, 7), list.at(-1)?.month ?? ''].sort().at(-1)!;
  const result: Stats['months'] = [];
  for (let d = dayjs(`${last}-01`); result.length < 24; d = d.subtract(1, 'month')) {
    const month = d.format('YYYY-MM');
    if (result.length >= 12 && month < (list[0]?.month ?? last)) break;
    result.unshift({ month, count: counts.get(month) ?? 0 });
  }
  return result;
}
