import { useEffect, useState } from 'react';
import { FullscreenOutlined } from '@ant-design/icons';
import { Result, Spin } from 'antd';
import { useQuery } from '@tanstack/react-query';
import { api, useMe, type Row } from '../api';
import { errorText, localName, useI18n } from '../i18n';
import { grouped } from '../ui';

/** 一页放几张生产单,多的自动翻页 */
const PAGE = 8;
const TURN = 15_000;
const REFRESH = 30_000;

/** Number() 只用来画图和算百分比 */
const share = (part: string, whole: string) => Math.min(100, Math.max(0, Math.floor((Number(part) / Number(whole)) * 100)));

/** 车间看板:挂在车间电视上,自己刷新、自己翻页。没有客户和价格 */
export function BoardPage() {
  const { t, locale } = useI18n();
  const company = useMe().data?.company;
  const found = useQuery({ queryKey: ['production', 'board'], queryFn: () => api('GET', '/production/board'), refetchInterval: REFRESH, refetchIntervalInBackground: true });
  const [now, setNow] = useState(() => new Date());
  const [turn, setTurn] = useState(0);
  useEffect(() => {
    document.title = t('board.title');
    const clock = setInterval(() => setNow(new Date()), 1000);
    const pages = setInterval(() => setTurn((n) => n + 1), TURN);
    return () => {
      clearInterval(clock);
      clearInterval(pages);
    };
  }, [t]);
  const data = found.data;
  if (!data) return found.error ? <Result status="warning" title={errorText(t, found.error.message)} /> : <Spin size="large" style={{ margin: '20vh auto', display: 'block' }} />;
  const orders = data.orders as Row[];
  const pages = Math.max(1, Math.ceil(orders.length / PAGE));
  const page = turn % pages;
  const count = (test: (o: Row) => boolean) => orders.filter(test).length;
  return (
    <div className="floor">
      <header>
        <img src="/icon.svg" alt="" />
        <h1>{t('board.title')}</h1>
        <span>{locale === 'zh' ? company?.nameZh : company?.nameEn || company?.nameZh}</span>
        <time>
          {new Intl.DateTimeFormat(locale === 'zh' ? 'zh-CN' : 'en-GB', { month: 'long', day: 'numeric', weekday: 'long' }).format(now)}
          <b className="num">{now.toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' })}</b>
        </time>
        <button type="button" aria-label={t('board.fullscreen')} title={t('board.fullscreen')} onClick={() => void document.documentElement.requestFullscreen?.()}>
          <FullscreenOutlined />
        </button>
      </header>
      <section className="floor-tiles">
        <Tile label={t('board.orders')} value={orders.length} />
        <Tile label={t('board.late')} value={count((o) => o.late > 0)} bad />
        <Tile label={t('board.short')} value={count((o) => o.short > 0)} bad />
        <Tile label={t('board.people')} value={data.people} />
        <Finished days={data.days} unit={data.unitCode} />
      </section>
      <main>
        <section className="floor-card floor-orders">
          <div className="row head">
            <span>{t('board.product')}</span>
            <span>{t('board.steps')}</span>
            <span>{t('board.due')}</span>
            <span>{t('board.state')}</span>
          </div>
          {orders.length === 0 && <p className="none">{t('board.empty')}</p>}
          {orders.slice(page * PAGE, (page + 1) * PAGE).map((o) => (
            <div className="row" key={o.id}>
              <div>
                <b>
                  {o.priority > 0 && <i className="urgent">{t('board.urgent')}</i>}
                  {localName(locale, o)}
                </b>
                <small className="num">{`${o.code} · ${grouped(o.finished)} / ${grouped(o.quantity)} ${o.unitCode}`}</small>
              </div>
              <div className="steps">
                {o.operations.map((p: Row) => (
                  <div key={p.id}>
                    <small>
                      <span>{p.name}</span>
                      <em className="num">{p.today === '0' ? `${share(p.good, o.quantity)}%` : t('board.today', { n: grouped(p.today) })}</em>
                    </small>
                    <div className="track" title={`${p.name} ${grouped(p.good)} / ${grouped(o.quantity)}`}>
                      <i style={{ width: `${share(p.good, o.quantity)}%` }} />
                    </div>
                  </div>
                ))}
              </div>
              <span className="num">{o.dueDate?.slice(5) ?? ''}</span>
              <span>{o.short > 0 ? <mark className="warn">{t('board.noMaterial')}</mark> : o.late > 0 ? <mark className="bad">{t('board.lateBy', { n: o.late })}</mark> : <mark className="good">{t('board.ok')}</mark>}</span>
            </div>
          ))}
          {pages > 1 && <footer>{t('board.page', { n: page + 1, total: pages })}</footer>}
        </section>
        <aside>
          {data.centers.length > 0 && (
            <section className="floor-card">
              <h2>{t('board.centers')}</h2>
              {data.centers.slice(0, 6).map((c: Row) => {
                const used = c.capacity ? Math.round((c.booked / c.capacity) * 100) : 0;
                return (
                  <div className="floor-load" key={c.id}>
                    <small>
                      <span>{localName(locale, c)}</span>
                      <em className="num">{used >= 100 ? t('board.full', { date: c.freeOn.slice(5) }) : `${used}%`}</em>
                    </small>
                    <div className="track">
                      <i style={{ width: `${Math.min(100, used)}%` }} />
                    </div>
                  </div>
                );
              })}
            </section>
          )}
          <section className="floor-card floor-reports">
            <h2>{t('board.reports')}</h2>
            {data.reports.map((r: Row) => (
              <div key={r.id}>
                <time className="num">{new Date(r.at).toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' })}</time>
                <span>
                  <b>{[r.worker, r.operation].filter(Boolean).join(' · ')}</b>
                  <small>{`${localName(locale, r)} ${r.code}`}</small>
                </span>
                <strong className="num">{`${r.kind === 'REPORT' ? '+' : `${t(r.kind === 'SEND' ? 'board.send' : 'board.receive')} `}${grouped(r.quantity)}`}</strong>
              </div>
            ))}
          </section>
        </aside>
      </main>
    </div>
  );
}

const Tile = ({ label, value, bad }: { label: string; value: number; bad?: boolean }) => (
  <div className={`floor-card tile${bad && value > 0 ? ' alert' : ''}`}>
    <span>{label}</span>
    <b className="num">{value}</b>
  </div>
);

/** 每天入库多少,只有一种单位 */
function Finished({ days, unit }: { days: { date: string; quantity: string }[]; unit: string }) {
  const { t } = useI18n();
  const top = Math.max(1, ...days.map((d) => Number(d.quantity)));
  return (
    <div className="floor-card tile wide">
      <span>{t('board.finished')}</span>
      <b className="num">{t('board.todayFinished', { n: `${grouped(days.at(-1)!.quantity)} ${unit}` })}</b>
      <div className="bars">
        {days.map((d, i) => (
          <div key={d.date} title={`${d.date} ${grouped(d.quantity)} ${unit}`} className={i === days.length - 1 ? 'now' : undefined}>
            <i style={{ height: `${Math.max(0, (Number(d.quantity) / top) * 100)}%` }} />
          </div>
        ))}
      </div>
    </div>
  );
}
