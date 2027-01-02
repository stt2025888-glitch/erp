import { ArrowLeftOutlined } from '@ant-design/icons';
import { Button, DatePicker, Result, Segmented, Skeleton, Table } from 'antd';
import { keepPreviousData, useQuery } from '@tanstack/react-query';
import dayjs from 'dayjs';
import { Link, useSearchParams } from 'react-router';
import { api, useCan } from '../api';
import { countryName } from '../countries';
import { errorText, useI18n, type Key } from '../i18n';
import { localToday } from '../sales/common';
import { everyMonth, MonthChart, Stat } from '../stats';
import { grouped, PageHead } from '../ui';

interface Group {
  id: string;
  name: string;
  count: number;
  amount: string;
}
interface Month {
  month: string;
  count: number;
  amount: string;
  claimed?: string;
  refunded?: string;
}
interface Forwarder {
  id: string;
  /** 已登记的供应商 */
  registered: boolean;
  name: string;
  asked: number;
  won: number;
  shipments: number;
  days: string | null;
  billed: string | null;
}
interface Stats {
  baseCurrencyCode: string;
  count: number;
  amount: string;
  claimed?: string;
  refunded?: string;
  months: Month[];
  countries: Group[];
  goods: Group[];
  forwarders?: Forwarder[];
}

const day = (d: dayjs.Dayjs) => d.format('YYYY-MM-DD');

/** 出口汇总。Number() 只用来画图的长短,显示的金额都是后端算好的字符串 */
export function CustomsStatsPage() {
  const { t, locale } = useI18n();
  const can = useCan();
  const [params, setParams] = useSearchParams();
  const today = localToday();
  const yearStart = day(dayjs().startOf('year'));
  const twelve = day(dayjs().subtract(11, 'month').startOf('month'));
  const from = params.get('from') ?? twelve;
  const to = params.get('to') ?? today;
  const query = new URLSearchParams({ from, to }).toString();
  const stats = useQuery({ queryKey: ['customs', 'stats', query], queryFn: () => api<Stats>('GET', `/customs-stats?${query}`), placeholderData: keepPreviousData });
  const choose = (a: string, b: string) => setParams({ from: a, to: b });
  const s = stats.data;
  const base = s?.baseCurrencyCode ?? '';
  const list = (extra: Record<string, string> = {}) => `/declarations?${new URLSearchParams({ status: 'RELEASED', from, to, ...extra })}`;
  const span = (month: string) => ({ from: `${month}-01`, to: day(dayjs(`${month}-01`).endOf('month')) });
  const months = s ? everyMonth<Month>(s.months, to, (month) => ({ month, count: 0, amount: '0', claimed: '0', refunded: '0' })) : [];
  const compact = new Intl.NumberFormat(locale === 'zh' ? 'zh-CN' : 'en', { notation: 'compact', maximumSignificantDigits: 2 });

  const bars = (title: Key, groups: Group[], name: (g: Group) => string, link?: (g: Group) => string) => {
    const most = Math.max(1, ...groups.map((g) => Number(g.amount)));
    return (
      <section className="panel panel-pad">
        <h2>{t(title)}</h2>
        {groups.length === 0 && <p className="muted">{t('quality.stat.none')}</p>}
        {groups.map((g) => {
          const content = (
            <>
              <span>{name(g)}</span>
              <span className="bar-track">
                <i style={{ width: `${(Number(g.amount) / most) * 100}%` }} />
              </span>
              <b className="num">{grouped(g.amount)}</b>
              <small className="muted num">{`${Math.round((Number(g.amount) / Math.max(1, Number(s!.amount))) * 100)}%`}</small>
            </>
          );
          const hint = t('customsStat.hint', { name: name(g), amount: `${grouped(g.amount)} ${base}`, n: g.count });
          return link ? <Link className="bar long money" key={g.id} to={link(g)} title={hint}>{content}</Link> : <div className="bar long money" key={g.id} title={hint}>{content}</div>;
        })}
        {groups.length === 10 && <small className="muted">{t('sales.stat.top')}</small>}
      </section>
    );
  };

  return (
    <>
      <PageHead title={t('customs-stats')} note={<span className="hide-small">{s && t('customsStat.note', { base })}</span>}>
        <Link to="/declarations">
          <Button icon={<ArrowLeftOutlined />}>{t('declarations')}</Button>
        </Link>
      </PageHead>
      <div className="panel" style={{ marginBottom: 18 }}>
        <div className="panel-tools stat-filters" style={{ paddingBottom: 16 }}>
          <Segmented
            value={to !== today ? '' : from === twelve ? 'months' : from === yearStart ? 'year' : ''}
            onChange={(v) => choose(v === 'year' ? yearStart : twelve, today)}
            options={(['year', 'months'] as const).map((v) => ({ value: v as string, label: t(`quality.range.${v}`) }))}
          />
          <DatePicker.RangePicker allowClear={false} className="range" style={{ width: 250 }} value={[dayjs(from), dayjs(to)]} onChange={(v) => v?.[0] && v[1] && choose(day(v[0]), day(v[1]))} />
        </div>
      </div>
      {stats.error ? (
        <Result status="warning" title={t('ui.loadFailed')} subTitle={errorText(t, stats.error.message)} />
      ) : !s ? (
        <Skeleton active />
      ) : (
        <>
          <section className="hero stat-hero">
            <div className="stats amounts">
              <Stat to={list()} value={grouped(s.amount)} name={t('customsStat.fob', { base })} />
              <Stat to={list()} value={s.count} name={t('customsStat.count')} />
              {s.claimed !== undefined && <Stat to="/refund-claims?status=all" value={grouped(s.claimed)} name={t('customsStat.claimed', { base })} />}
              {s.refunded !== undefined && <Stat to="/refund-claims?status=REFUNDED" value={grouped(s.refunded)} name={t('customsStat.refunded', { base })} />}
            </div>
          </section>
          <div className="chart-grid">
            <MonthChart
              title={t('customsStat.byMonth')}
              months={months.map((m) => ({
                month: m.month,
                value: Number(m.amount),
                label: m.count > 0 && compact.format(Number(m.amount)),
                hint: t('customsStat.hint', { name: m.month, amount: `${grouped(m.amount)} ${base}`, n: m.count }),
                to: list(span(m.month)),
              }))}
            />
            {s.claimed !== undefined && (
              <MonthChart
                title={t('customsStat.refundByMonth')}
                months={months.map((m) => ({
                  month: m.month,
                  value: Number(m.claimed),
                  label: Number(m.claimed) > 0 && compact.format(Number(m.claimed)),
                  hint: `${m.month} ${t('customsStat.refundHint', { claimed: grouped(m.claimed!), refunded: grouped(m.refunded!) })}`,
                  to: `/refund-tracking?${new URLSearchParams({ status: 'all', ...span(m.month) })}`,
                }))}
              />
            )}
            {bars('customsStat.countries', s.countries, (g) => (g.id ? countryName(locale, g.id) : t('customsStat.unknown')))}
            {bars('customsStat.goods', s.goods, (g) => `${g.id} ${g.name}`, (g) => list({ q: g.id }))}
          </div>
          {s.forwarders && (
            <section className="panel" style={{ marginTop: 18 }}>
              <h2 style={{ margin: 0, padding: '16px 20px 10px', fontSize: 16, fontWeight: 600 }}>{t('customsStat.forwarders')}</h2>
              <Table<Forwarder>
                size="middle"
                rowKey="id"
                pagination={false}
                dataSource={s.forwarders}
                scroll={{ x: 'max-content' }}
                locale={{ emptyText: t('quality.stat.none') }}
                columns={[
                  { title: t('f.forwarder'), render: (_, f) => (f.registered && can('supplier.view') ? <Link to={`/suppliers?open=${f.id}`}>{f.name}</Link> : f.name) },
                  { title: t('customsStat.shipments'), align: 'right', render: (_, f) => <b className="num">{f.shipments}</b> },
                  { title: t('customsStat.asked'), align: 'right', render: (_, f) => <span className="num">{f.asked > 0 ? t('customsStat.wonOf', { won: f.won, asked: f.asked }) : ''}</span> },
                  { title: t('customsStat.days'), align: 'right', render: (_, f) => <span className="num">{f.days ?? ''}</span> },
                  { title: t('customsStat.billed', { base }), align: 'right', render: (_, f) => <span className="num">{f.billed === null ? '' : grouped(f.billed)}</span> },
                ]}
              />
              <p className="muted" style={{ margin: 0, padding: '10px 20px 16px' }}>{t('customsStat.forwarderHint')}</p>
            </section>
          )}
        </>
      )}
    </>
  );
}
