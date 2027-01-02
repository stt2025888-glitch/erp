import { Button, Result, Skeleton, Table } from 'antd';
import { FallOutlined, RiseOutlined, TableOutlined } from '@ant-design/icons';
import { useQuery } from '@tanstack/react-query';
import dayjs from 'dayjs';
import { Link } from 'react-router';
import type { Permission } from '@erp/shared';
import { api, type Row } from '../api';
import { errorText, localName, useI18n, type Key } from '../i18n';
import { MonthChart, Ring, Stat } from '../stats';
import { Quantity, signed } from '../stock/common';
import { grouped, PageHead, ProductMark, TitleCell } from '../ui';

interface Sums {
  revenue: string;
  cost: string;
  direct: string;
  general: string;
  exchange: string;
  other: string;
  profit: string;
  percent: string | null;
}
type Month = Sums & { month: string; received: string; paid: string };
interface Overview {
  baseCurrencyCode: string;
  months: Month[];
  total: Omit<Month, 'month'>;
  customers: { id: string; name: string; revenue: string; profit: string; percent: string | null }[];
  receivables: { currencyCode: string; amount: string; overdue: string }[];
  payables: { currencyCode: string; amount: string; overdue: string }[];
  stock: { value: string; slowDays: number; slowValue: string; slowCount: number; slow: Row[] };
}

/** 四个都有才看得到 */
export const OVERVIEW_PERMISSIONS = ['sales.margin', 'customer.viewAll', 'payment.view', 'stock.cost'] as const satisfies readonly Permission[];
export const useOverview = (enabled = true) => useQuery({ queryKey: ['finance', 'overview'], queryFn: () => api<Overview>('GET', '/finance/overview'), enabled });
/** 大数字只写到元,明细里有完整的 */
export const whole = (v: string) => signed(v.split('.')[0]!.replace(/^-0$/, '0'));
const amounts = (list: { currencyCode: string; amount: string }[]) => (list.length ? list.map((x) => `${whole(x.amount)} ${x.currencyCode}`).join(' + ') : '0');

/** 经营概况。Number() 只用来画图的长短,显示的金额都是后端算好的字符串 */
export function OverviewPage() {
  const { t, locale } = useI18n();
  const overview = useOverview();
  const s = overview.data;
  if (overview.error) return <Result status="warning" title={t('ui.loadFailed')} subTitle={errorText(t, overview.error.message)} />;
  if (!s) return <Skeleton active />;
  const base = s.baseCurrencyCode;
  const now = s.months.at(-1)!;
  const before = s.months.at(-2)!;
  const compact = new Intl.NumberFormat(locale === 'zh' ? 'zh-CN' : 'en', { notation: 'compact', maximumFractionDigits: 1 });
  const lastDay = (month: string) => dayjs(`${month}-01`).endOf('month').format('YYYY-MM-DD');
  const num = (v: string, strong?: boolean) => {
    const text = <span className={`num nowrap${v.startsWith('-') ? ' negative' : ''}`}>{signed(v)}</span>;
    return v === '0' ? <span className="muted">–</span> : strong ? <b>{text}</b> : text;
  };
  const column = (key: keyof Omit<Month, 'month' | 'percent'>, title: Key, strong?: boolean) => ({ title: t(title), align: 'right' as const, render: (_: unknown, m: Month) => num(m[key], strong) });
  const most = Math.max(1, ...s.customers.map((c) => Number(c.profit)));
  const overdue = s.payables.filter((p) => p.overdue !== '0').map((p) => ({ currencyCode: p.currencyCode, amount: p.overdue }));
  const late = s.receivables.filter((p) => p.overdue !== '0').map((p) => ({ currencyCode: p.currencyCode, amount: p.overdue }));
  const better = Number(now.revenue) >= Number(before.revenue);
  return (
    <>
      <PageHead title={t('overview')} note={<span className="hide-small">{t('overview.note', { base })}</span>}>
        <Link to="/income-statement">
          <Button icon={<TableOutlined />}>{t('income-statement')}</Button>
        </Link>
      </PageHead>
      <section className="hero stat-hero">
        <Ring share={Math.min(1, Math.max(0, Number(s.total.percent ?? 0) / 100))} text={s.total.percent === null ? '–' : `${s.total.percent}%`} name={t('overview.margin')} />
        <div className="stats amounts">
          <Stat to={`/order-profit`} value={whole(now.revenue)} name={t('overview.revenueNow', { base })} />
          <Stat to={`/order-profit`} value={whole(now.profit)} name={t('overview.profitNow', { base })} late={now.profit.startsWith('-')} />
          <Stat to="/stock" value={whole(s.stock.value)} name={t('overview.stock', { base })} />
        </div>
        <p>
          {better ? <RiseOutlined /> : <FallOutlined />}
          {t('overview.lastMonth', { revenue: whole(before.revenue), profit: whole(before.profit), base })}
        </p>
        <p className="overview-owed">
          <Link to="/receivables">{t('overview.receivables', { amount: amounts(s.receivables) })}</Link>
          {late.length > 0 && <Link to="/receivables?status=OVERDUE">{t('overview.late', { amount: amounts(late) })}</Link>}
          <Link to="/payables">{t('overview.payables', { amount: amounts(s.payables) })}</Link>
          {overdue.length > 0 && <Link to="/payables?status=OVERDUE">{t('overview.overdue', { amount: amounts(overdue) })}</Link>}
        </p>
      </section>
      <div className="chart-top">
        <MonthChart
          title={t('overview.chart', { base })}
          months={s.months.map((m) => ({
            month: m.month,
            value: Math.max(0, Number(m.revenue)),
            label: m.revenue === '0' ? '' : <small>{compact.format(Number(m.revenue))}</small>,
            hint: t('overview.hint', { month: m.month, revenue: grouped(m.revenue), profit: signed(m.profit), base }),
            to: `/shipments?status=SHIPPED&from=${m.month}-01&to=${lastDay(m.month)}`,
          }))}
        />
        <section className="panel panel-pad">
          <h2>{t('overview.customers')}</h2>
          {s.customers.length === 0 && <p className="muted">{t('quality.stat.none')}</p>}
          {s.customers.slice(0, 8).map((c) => (
            <Link className="bar long money" key={c.id} to={`/order-profit?customerId=${c.id}`} title={t('overview.customerHint', { name: c.name, revenue: grouped(c.revenue), profit: signed(c.profit), base })}>
              <span>{c.name}</span>
              <span className="bar-track">
                <i style={{ width: `${Math.max(0, (Number(c.profit) / most) * 100)}%` }} />
              </span>
              <b className="num">{whole(c.profit)}</b>
              <small className="muted num">{c.percent === null ? '–' : `${c.percent}%`}</small>
            </Link>
          ))}
        </section>
      </div>
      <div className="panel" style={{ marginBottom: 18 }}>
        <Table<Month>
          rowKey="month"
          pagination={false}
          scroll={{ x: 'max-content' }}
          dataSource={[...s.months].reverse().filter((m) => [m.revenue, m.cost, m.direct, m.general, m.received, m.paid].some((v) => v !== '0'))}
          locale={{ emptyText: t('overview.empty') }}
          columns={[
            { title: t('overview.month'), render: (_, m) => <span className="num nowrap">{m.month}</span> },
            column('revenue', 'overview.revenue'),
            column('cost', 'overview.cost'),
            column('direct', 'overview.direct'),
            column('general', 'overview.general'),
            column('exchange', 'profit.exchange'),
            column('other', 'overview.other'),
            column('profit', 'overview.profit', true),
            { title: t('overview.percent'), align: 'right', render: (_, m) => m.percent !== null && <span className="num">{m.percent}%</span> },
            column('received', 'overview.received'),
            column('paid', 'overview.paid'),
          ]}
          summary={() => (
            <Table.Summary.Row className="sum-row">
              <Table.Summary.Cell index={0}>{t('f.total')}</Table.Summary.Cell>
              {(['revenue', 'cost', 'direct', 'general', 'exchange', 'other', 'profit', null, 'received', 'paid'] as const).map((key, i) => (
                <Table.Summary.Cell index={i + 1} key={key ?? 'percent'} align="right">
                  {key ? num(s.total[key], true) : s.total.percent !== null && <b className="num">{s.total.percent}%</b>}
                </Table.Summary.Cell>
              ))}
            </Table.Summary.Row>
          )}
        />
      </div>
      {s.stock.slowCount > 0 && (
        <section className="panel panel-pad">
          <h2>{t('overview.slow', { days: s.stock.slowDays, n: s.stock.slowCount, value: whole(s.stock.slowValue), base })}</h2>
          {s.stock.slow.map((p) => (
            <Link className="news" key={p.id} to={`/stock?open=${p.id}`}>
              <TitleCell mark={<ProductMark type={p.type} />} title={localName(locale, p)} sub={`${p.code} · ${t('overview.slowSince', { date: p.last })}`} />
              <span className="push" style={{ textAlign: 'right' }}>
                <b className="num">{whole(p.amount)}</b> <span className="muted">{base}</span>
                <small className="block">
                  <Quantity value={p.quantity} unit={p.unitCode} />
                </small>
              </span>
            </Link>
          ))}
        </section>
      )}
    </>
  );
}
