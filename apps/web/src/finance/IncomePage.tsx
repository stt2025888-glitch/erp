import { LeftOutlined, RightOutlined } from '@ant-design/icons';
import { Button, Result, Skeleton, Table } from 'antd';
import { useQuery } from '@tanstack/react-query';
import dayjs from 'dayjs';
import { Link, useSearchParams } from 'react-router';
import { api } from '../api';
import { ExportButton } from '../ExportButton';
import { errorText, useI18n, type Key } from '../i18n';
import { signed } from '../stock/common';
import { PageHead } from '../ui';
import { incomeName } from './common';
import { whole } from './OverviewPage';

interface Line {
  months: string[];
  total: string;
  last: string;
}
interface Statement {
  year: number;
  baseCurrencyCode: string;
  months: string[];
  parts: (Line & { part: string; items: (Line & { item: string })[] })[];
  gross: Line & { percent: { months: (string | null)[]; total: string | null; last: string | null } };
  profit: Statement['gross'];
}
type Shown = Line & { key: string; part: string; item?: string; percent?: Statement['gross']['percent']; children?: Shown[] };

/** 点金额去看哪些单据。看不出是哪些的没有链接 */
function linkOf(r: Shown, from: string, to: string) {
  const dates = `from=${from}&to=${to}`;
  if (['revenue', 'cost', 'gross'].includes(r.part)) return `/order-profit?${dates}`;
  if ((r.part === 'direct' || r.part === 'general') && r.item !== 'BANK_FEE') return `/expenses?${r.item ? `type=${r.item}&` : ''}${dates}`;
  return null;
}

/** 利润表:一年 12 个月。金额都是后端算好的字符串,只写到元,放上去看得到分 */
export function IncomePage() {
  const { t } = useI18n();
  const [params, setParams] = useSearchParams();
  const thisYear = dayjs().year();
  const year = /^\d{4}$/.test(params.get('year') ?? '') ? Number(params.get('year')) : thisYear;
  const found = useQuery({ queryKey: ['finance', 'income', year], queryFn: () => api<Statement>('GET', `/finance/income?year=${year}`) });
  const s = found.data;
  const go = (y: number) => setParams(y === thisYear ? {} : { year: String(y) });
  const part = (key: string): Shown => {
    const p = s!.parts.find((x) => x.part === key)!;
    return { ...p, key, children: p.items.length ? p.items.map((i) => ({ ...i, key: `${key}.${i.item}`, part: key })) : undefined };
  };
  const rows: Shown[] = s ? [part('revenue'), part('cost'), { ...s.gross, key: 'gross', part: 'gross' }, part('direct'), part('general'), part('exchange'), part('other'), { ...s.profit, key: 'profit', part: 'profit' }] : [];
  const cell = (v: string, percent?: string | null, to?: string | null) => {
    if (v === '0') return <span className="muted">–</span>;
    const text = <span className={`num nowrap${v.startsWith('-') ? ' negative' : ''}`} title={signed(v)}>{whole(v)}</span>;
    return (
      <>
        {to ? <Link to={to}>{text}</Link> : text}
        {percent && <small className="muted num">{`${percent}%`}</small>}
      </>
    );
  };
  const revenue = Number(s?.parts.find((p) => p.part === 'revenue')?.total ?? 0);
  return (
    <>
      <PageHead title={t('income-statement')} note={s && <span className="hide-small">{t('income.note', { base: s.baseCurrencyCode })}</span>}>
        <Button icon={<LeftOutlined />} aria-label={t('income.previous')} title={t('income.previous')} onClick={() => go(year - 1)} />
        <b className="num income-year">{year}</b>
        <Button icon={<RightOutlined />} aria-label={t('income.next')} title={t('income.next')} disabled={year >= thisYear} onClick={() => go(year + 1)} />
        <ExportButton name="income-statement" query={`year=${year}`} />
      </PageHead>
      {found.error ? (
        <Result status="warning" title={errorText(t, found.error.message)} />
      ) : !s ? (
        <Skeleton active />
      ) : (
        <div className="panel income">
          <Table<Shown>
            key={year}
            size="small"
            rowKey="key"
            pagination={false}
            dataSource={rows}
            scroll={{ x: 'max-content' }}
            expandable={{ defaultExpandedRowKeys: ['revenue', 'cost', 'direct', 'general', 'exchange', 'other'], indentSize: 14 }}
            rowClassName={(r) => (['gross', 'profit'].includes(r.part) ? 'sum-row' : r.item ? 'item-row' : 'part-row')}
            columns={[
              { title: t('income.item'), fixed: 'left', width: 230, render: (_, r) => incomeName(t, r) },
              { title: t('income.total'), align: 'right', render: (_, r) => cell(r.total, r.percent?.total, linkOf(r, `${year}-01-01`, `${year}-12-31`)) },
              {
                title: t('income.ofRevenue'),
                align: 'right',
                // 只用来看大概的比例
                render: (_, r) => (r.total === '0' || revenue <= 0 || r.percent ? '' : <span className="num muted">{`${((Number(r.total) / revenue) * 100).toFixed(1)}%`}</span>),
              },
              ...s.months.map((m, i) => ({
                title: t(`income.m${i + 1}` as Key),
                align: 'right' as const,
                render: (_: unknown, r: Shown) => cell(r.months[i]!, r.percent?.months[i], linkOf(r, `${m}-01`, dayjs(`${m}-01`).endOf('month').format('YYYY-MM-DD'))),
              })),
              { title: t('income.last'), align: 'right', render: (_, r) => <span className="muted">{cell(r.last, r.percent?.last)}</span> },
            ]}
          />
          <p className="muted income-hint">{t('income.hint')}</p>
        </div>
      )}
    </>
  );
}
