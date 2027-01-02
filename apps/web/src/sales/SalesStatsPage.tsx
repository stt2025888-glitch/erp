import { CalendarOutlined, CarOutlined, FallOutlined, RiseOutlined, SwapOutlined } from '@ant-design/icons';
import { Button, DatePicker, Result, Segmented, Skeleton } from 'antd';
import { keepPreviousData, useQuery } from '@tanstack/react-query';
import dayjs from 'dayjs';
import { Link, useSearchParams } from 'react-router';
import { api, useCan, type Row } from '../api';
import { countryName } from '../countries';
import { errorText, localName, useI18n, type Key } from '../i18n';
import { everyMonth, MonthChart, Ring, Stat } from '../stats';
import { grouped, PageHead, TitleCell } from '../ui';
import { CustomerSelect, localToday } from './common';

interface Group {
  id: string;
  nameZh: string;
  nameEn: string;
  count: number;
  amount: string;
}
interface Stats {
  baseCurrencyCode: string;
  count: number;
  amount: string;
  customerCount: number;
  open: number;
  months: { month: string; count: number; amount: string }[];
  customers: Group[];
  products: Group[];
  categories: Group[];
  owners: Group[];
  countries: Group[];
  sources: Group[];
  previous?: { from: string; to: string; count: number; amount: string };
  quotations?: { count: number; ordered: number; losses: { reason: string; count: number }[] };
  inquiries?: { source: string; count: number; quoted: number; ordered: number; days: string | null }[];
  delivery: { onTime: number; late: number };
  shipped?: { count: number; amount: string };
  margin?: { profit: string | null; percent: string | null; missing: number };
}

const day = (d: dayjs.Dayjs) => d.format('YYYY-MM-DD');

/** 销售汇总。Number() 只用来画图的长短,显示的金额都是后端算好的字符串 */
export function SalesStatsPage() {
  const { t, locale } = useI18n();
  const [params, setParams] = useSearchParams();
  const today = localToday();
  const yearStart = day(dayjs().startOf('year'));
  const twelve = day(dayjs().subtract(11, 'month').startOf('month'));
  const all = params.get('range') === 'all';
  const from = params.get('from') ?? twelve;
  const to = params.get('to') ?? today;
  const customerId = params.get('customerId');
  const filter: Record<string, string> = { ...(!all && { from, to }), ...(customerId && { customerId }) };
  const query = new URLSearchParams(filter).toString();
  const stats = useQuery({
    queryKey: ['sales', 'stats', query],
    queryFn: () => api<Stats>('GET', `/sales-stats?${query}&today=${today}`),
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
  const orders = (extra: Record<string, string> = {}) => `/orders?${new URLSearchParams({ status: 'CONFIRMED', ...filter, ...extra })}`;
  const s = stats.data;
  const preset = all ? 'all' : to !== today ? '' : from === yearStart ? 'year' : from === twelve ? 'months' : '';
  const base = s?.baseCurrencyCode ?? '';

  const bars = (title: Key, list: Group[], name: (g: Group) => string = (g) => localName(locale, g), link?: (g: Group) => string) => {
    const most = Math.max(1, ...list.map((g) => Number(g.amount)));
    const share = (g: Group) => `${Math.round((Number(g.amount) / Math.max(1, Number(s!.amount))) * 100)}%`;
    return (
      <section className="panel panel-pad">
        <h2>{t(title)}</h2>
        {list.length === 0 && <p className="muted">{t('quality.stat.none')}</p>}
        {list.map((g) => {
          const content = (
            <>
              <span>{name(g)}</span>
              <span className="bar-track">
                <i style={{ width: `${(Number(g.amount) / most) * 100}%` }} />
              </span>
              <b className="num">{grouped(g.amount)}</b>
              <small className="muted num">{share(g)}</small>
            </>
          );
          const hint = t('sales.stat.hint', { name: name(g), amount: `${grouped(g.amount)} ${base}`, n: g.count });
          return link ? (
            <Link className="bar long money" key={g.id} to={link(g)} title={hint}>{content}</Link>
          ) : (
            <div className="bar long money" key={g.id} title={hint}>{content}</div>
          );
        })}
        {list.length === 10 && <small className="muted">{t('sales.stat.top')}</small>}
      </section>
    );
  };
  const won = s?.quotations?.count ? s.quotations.ordered / s.quotations.count : 0;
  const due = s ? s.delivery.onTime + s.delivery.late : 0;
  const compact = new Intl.NumberFormat(locale === 'zh' ? 'zh-CN' : 'en', { notation: 'compact', maximumFractionDigits: 1 });

  return (
    <>
      <PageHead title={t('sales-stats')} note={<span className="hide-small">{s && t('sales.stat.note', { base })}</span>}>
        <Link to="/sales-week">
          <Button icon={<CalendarOutlined />}>{t('sales-week')}</Button>
        </Link>
        <Link to="/sales-compare">
          <Button icon={<SwapOutlined />}>{t('sales-compare')}</Button>
        </Link>
      </PageHead>
      <div className="panel" style={{ marginBottom: 18 }}>
        <div className="panel-tools stat-filters" style={{ paddingBottom: 16 }}>
          <Segmented
            value={preset}
            onChange={(v) => change(v === 'year' ? { from: yearStart, to: today, range: null } : { from: null, to: null, range: v === 'all' ? 'all' : null })}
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
            kind="orders"
            allowClear
            aria-label={t('f.customer')}
            placeholder={t('f.customer')}
            style={{ width: 240 }}
            value={customerId}
            onChange={(id) => change({ customerId: id })}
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
            {s.quotations && <Ring share={won} text={s.quotations.count ? `${Math.round(won * 100)}%` : '–'} name={t('sales.stat.rate')} />}
            <div className="stats amounts">
              <Stat to={orders()} value={grouped(s.amount)} name={t('sales.stat.amount', { base })} />
              {s.shipped && <Stat to="/shipments?status=SHIPPED" value={grouped(s.shipped.amount)} name={t('sales.stat.shipped', { base })} />}
              <Stat to={orders()} value={s.count} name={t('sales.stat.count')} />
              <Stat to={orders({ status: 'EFFECTIVE' })} value={s.open} name={t('sales.stat.open')} />
              <Stat value={s.customerCount} name={t('sales.stat.customers')} />
            </div>
            {s.previous && s.previous.count > 0 && (
              <p>
                {Number(s.amount) >= Number(s.previous.amount) ? <RiseOutlined /> : <FallOutlined />}
                {t(Number(s.amount) >= Number(s.previous.amount) ? 'sales.stat.up' : 'sales.stat.down', {
                  amount: grouped(s.previous.amount),
                  base,
                  percent: Number(s.previous.amount) ? Math.round(Math.abs(Number(s.amount) / Number(s.previous.amount) - 1) * 100) : '–',
                })}
              </p>
            )}
            {due > 0 && (
              <p>
                <CarOutlined />
                {t('sales.stat.onTime', { n: s.delivery.onTime, total: due, percent: Math.round((s.delivery.onTime / due) * 100) })}
              </p>
            )}
            {(s.quotations?.count || s.margin?.profit || s.margin?.missing) ? (
              <p>
                <RiseOutlined />
                {s.quotations && s.quotations.count > 0 && t('sales.stat.rateText', { count: s.quotations.count, ordered: s.quotations.ordered })}
                {s.margin?.profit && s.margin.percent && t('sales.stat.profit', { profit: grouped(s.margin.profit), percent: s.margin.percent, base })}
                {s.margin && s.margin.missing > 0 && t('sales.stat.noCost', { n: s.margin.missing })}
              </p>
            ) : null}
          </section>
          <div className="chart-top">
            <MonthChart
              title={t('sales.stat.months')}
              months={everyMonth(s.months, today, (month) => ({ month, count: 0, amount: '0' })).map((m) => ({
                month: m.month,
                value: Number(m.amount),
                label: m.count ? <small>{compact.format(Number(m.amount))}</small> : '',
                hint: t('sales.stat.hint', { name: m.month, amount: `${grouped(m.amount)} ${base}`, n: m.count }),
                to: orders({ from: `${m.month}-01`, to: day(dayjs(`${m.month}-01`).endOf('month')) }),
              }))}
            />
            {bars('sales.stat.byOwner', s.owners)}
          </div>
          <div className="chart-grid">
            {bars('sales.stat.byCustomer', s.customers, undefined, (g) => orders({ customerId: g.id }))}
            {bars('sales.stat.byProduct', s.products, undefined, (g) => `/products?open=${g.id}`)}
            {s.categories.some((g) => g.id) && bars('sales.stat.byCategory', s.categories, (g) => (g.id ? localName(locale, g) : t('category.none')))}
            {bars('sales.stat.byCountry', s.countries, (g) => countryName(locale, g.id))}
            {s.sources.some((g) => g.id) && bars('sales.stat.bySource', s.sources, (g) => t(g.id ? (`source.${g.id}` as Key) : 'source.none'))}
            {s.quotations && s.quotations.losses.length > 0 && (
              <section className="panel panel-pad">
                <h2>{t('loss.stat')}</h2>
                {s.quotations.losses.map((l) => (
                  <Link className="bar long" key={l.reason} to={`/quotations?${new URLSearchParams({ ...filter, status: 'LOST' })}`}>
                    <span>{t(`loss.${l.reason}` as Key)}</span>
                    <span className="bar-track">
                      <i style={{ width: `${(l.count / s.quotations!.losses[0]!.count) * 100}%` }} />
                    </span>
                    <b className="num">{l.count}</b>
                  </Link>
                ))}
              </section>
            )}
            {s.inquiries && (
              <section className="panel panel-pad">
                <h2>{t('inquiry.stat')}</h2>
                {s.inquiries.map((i) => (
                  <div className="news" key={i.source}>
                    <span>{t(i.source ? (`source.${i.source}` as Key) : 'source.none')}</span>
                    <span className="push num muted">{t('inquiry.statText', { count: i.count, quoted: i.quoted, ordered: i.ordered })}{i.days !== null && ` · ${t('inquiry.statDays', { days: i.days })}`}</span>
                  </div>
                ))}
              </section>
            )}
            <Quiet base={base} />
          </div>
        </>
      )}
    </>
  );
}

/** 90 天以上没再下单的老客户,买得多的排前面。和上面选的日期无关 */
function Quiet({ base }: { base: string }) {
  const { t } = useI18n();
  const today = localToday();
  const list = useQuery({
    queryKey: ['sales', 'stats', 'quiet', today],
    queryFn: () => api<{ items: Row[]; total: number }>('GET', `/sales-stats/quiet?today=${today}`),
    enabled: useCan()('customer.view'),
  });
  if (!list.data?.total) return null;
  return (
    <section className="panel panel-pad">
      <h2>{`${t('sales.stat.quiet')} (${list.data.total})`}</h2>
      {list.data.items.map((r) => (
        <Link className="news" key={r.id} to={`/customers?open=${r.id}&tab=follow`}>
          <TitleCell mark title={r.name} sub={t('sales.stat.quietText', { n: r.count, amount: `${grouped(r.amount)} ${base}`, owner: r.ownerName })} />
          <span className="push num nowrap muted" title={r.last}>{t('sales.stat.quietDays', { n: r.days })}{r.usual !== null && <small className="block">{t('sales.stat.usual', { n: r.usual })}</small>}</span>
        </Link>
      ))}
    </section>
  );
}
