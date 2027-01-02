import { LeftOutlined, RightOutlined } from '@ant-design/icons';
import { Button, Result, Skeleton, Table } from 'antd';
import { keepPreviousData, useQuery } from '@tanstack/react-query';
import dayjs from 'dayjs';
import { Link, useSearchParams } from 'react-router';
import { api, type Row } from '../api';
import { errorText, useI18n, type Key } from '../i18n';
import { DaysLeft, grouped, PageHead, TitleCell } from '../ui';
import { localToday } from './common';

const day = (d: dayjs.Dayjs) => d.format('YYYY-MM-DD');
/** 一周从星期一开始 */
const monday = (d: dayjs.Dayjs) => d.subtract((d.day() + 6) % 7, 'day');
const MONEY = ['quotation', 'order', 'shipment', 'receipt'];

/** 每周小结:这一周做了什么、和上一周比、每个业务员各做了多少,以及马上要交的货 */
export function WeekPage() {
  const { t } = useI18n();
  const [params, setParams] = useSearchParams();
  const today = localToday();
  const current = day(monday(dayjs()));
  const from = params.get('from') ?? current;
  const week = useQuery({ queryKey: ['sales', 'week', from, today], queryFn: () => api<Row>('GET', `/sales-stats/week?from=${from}&today=${today}`), placeholderData: keepPreviousData });
  const go = (weeks: number) => {
    const next = day(dayjs(from).add(weeks * 7, 'day'));
    setParams(next === current ? {} : { from: next });
  };
  const w = week.data;
  if (week.error) return <Result status="warning" title={errorText(t, week.error.message)} />;
  const text = (kind: string, count: number, amount: string) => (MONEY.includes(kind) ? grouped(amount) : count);
  return (
    <>
      <PageHead title={t('sales-week')} note={w && <span className="num">{`${w.from} – ${w.to}`}</span>}>
        <Button icon={<LeftOutlined />} aria-label={t('week.prev')} title={t('week.prev')} onClick={() => go(-1)} />
        <Button disabled={from === current} onClick={() => setParams({})}>
          {t('week.this')}
        </Button>
        <Button icon={<RightOutlined />} aria-label={t('week.next')} title={t('week.next')} disabled={from >= current} onClick={() => go(1)} />
      </PageHead>
      {!w ? (
        <Skeleton active />
      ) : (
        <>
          <section className="panel panel-pad week-totals">
            {w.totals.map((x: Row) => (
              <div key={x.kind}>
                <span className="muted">{t(`week.${x.kind}` as Key)}</span>
                <b className="num">{x.count}</b>
                {MONEY.includes(x.kind) && <span className="num">{`${grouped(x.amount)} ${w.baseCurrencyCode}`}</span>}
                <small className="muted num">{`${t('week.before')} ${x.beforeCount}${MONEY.includes(x.kind) ? ` · ${grouped(x.beforeAmount)}` : ''}`}</small>
              </div>
            ))}
          </section>
          <section className="panel panel-pad" style={{ marginTop: 18 }}>
            <h2 className="week-head">
              {t('week.owners')} <small className="muted">{t('week.note', { base: w.baseCurrencyCode })}</small>
            </h2>
            <Table
              size="small"
              rowKey="id"
              dataSource={w.owners}
              pagination={false}
              scroll={{ x: 'max-content' }}
              locale={{ emptyText: t('week.none') }}
              columns={[
                { title: t('f.owner'), render: (_, r: Row) => <TitleCell mark title={r.name} sub="" /> },
                ...w.totals.map((x: Row) => ({
                    title: t(`week.${x.kind}` as Key),
                    align: 'right' as const,
                    render: (_: unknown, r: Row) =>
                      r[x.kind]?.count ? (
                        <span className="num nowrap" title={String(r[x.kind].count)}>
                          {text(x.kind, r[x.kind].count, r[x.kind].amount)}
                        </span>
                      ) : (
                        <span className="muted">–</span>
                      ),
                  })),
              ]}
            />
          </section>
          <div className="week-lists">
            <section className="panel panel-pad">
              <h2 className="week-head">{t('week.orders')}</h2>
              {w.orders.length === 0 && <p className="muted">{t('week.none')}</p>}
              {w.orders.map((o: Row) => (
                <Link className="news" key={o.id} to={`/orders?open=${o.id}`}>
                  <TitleCell mark title={o.customerName} sub={`${o.code} · ${o.ownerName}`} />
                  <b className="push num nowrap">{`${grouped(o.total)} ${o.currencyCode}`}</b>
                </Link>
              ))}
            </section>
            <section className="panel panel-pad">
              <h2 className="week-head">{t('week.due', { n: w.due.total })}</h2>
              {w.due.total === 0 && <p className="muted">{t('week.none')}</p>}
              {w.due.items.map((o: Row) => (
                <Link className="news" key={o.id} to={`/orders?open=${o.id}&tab=progress`}>
                  <TitleCell mark title={o.customerName} sub={o.code} />
                  <span className="push">
                    <DaysLeft date={o.date} />
                  </span>
                </Link>
              ))}
            </section>
          </div>
        </>
      )}
    </>
  );
}
