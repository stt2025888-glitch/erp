import { ArrowLeftOutlined, SearchOutlined } from '@ant-design/icons';
import { Alert, Button, Input, Result, Select, Skeleton, Tooltip } from 'antd';
import { useQuery } from '@tanstack/react-query';
import { Link, useSearchParams } from 'react-router';
import { api, useCan, type Row } from '../api';
import { errorText, useI18n, type Key } from '../i18n';
import { daysBetween, localToday } from '../sales/common';
import { PageHead } from '../ui';
import { containersText } from './BookingsPage';

const DAY = 86_400_000;
const after = (date: string, days: number) => new Date(Date.parse(date) + days * DAY).toISOString().slice(0, 10);
const CUTOFFS = ['docCutoff', 'cyCutoff', 'customsCutoff'] as const;
const SHOWS = ['nobooking', 'cutoff', 'sailing', 'arriving'] as const;

/** 船期一览:每票货哪天截止、哪天开船、哪天到 */
export function SailingsPage() {
  const { t } = useI18n();
  const can = useCan();
  const [params, setParams] = useSearchParams();
  const weeks = params.get('weeks') ?? '8';
  const show = params.get('show') ?? '';
  const q = (params.get('q') ?? '').trim().toLowerCase();
  const today = localToday();
  const found = useQuery({ queryKey: ['bookings', 'sailings', weeks, today], queryFn: () => api<Row>('GET', `/sailings?weeks=${weeks}&today=${today}`) });
  const change = (name: string, value: string | null) =>
    setParams(
      (old) => {
        const next = new URLSearchParams(old);
        if (value) next.set(name, value);
        else next.delete(name);
        return next;
      },
      { replace: true },
    );
  const plan = found.data;
  const days = Number(weeks) * 7;
  const soon = after(today, 3);
  /** 还没出货、最近的一个没过的截止 */
  const next = (s: Row) => (s.status === 'SHIPPED' ? undefined : CUTOFFS.map((k) => ({ k, at: s.booking?.[k] as string | undefined })).filter((c) => c.at && c.at.slice(0, 10) >= today).sort((a, b) => a.at!.localeCompare(b.at!))[0]);
  const is = {
    nobooking: (s: Row) => !s.booking && s.status !== 'SHIPPED',
    cutoff: (s: Row) => Boolean(next(s) && next(s)!.at!.slice(0, 10) <= soon),
    sailing: (s: Row) => s.etd && s.etd <= today && (!s.eta || s.eta > today) && s.status === 'SHIPPED',
    arriving: (s: Row) => s.eta && s.eta >= today && s.eta <= after(today, 7),
  };
  const items: Row[] = (plan?.items ?? []).filter(
    (s: Row) => (!show || is[show as keyof typeof is](s)) && (!q || [s.code, s.customerName, s.vessel, s.blNo, s.containerNo, s.forwarder, s.destinationPort, s.booking?.carrier].some((v) => v?.toLowerCase().includes(q))),
  );
  const at = (date: string) => (daysBetween(plan!.from, date) / days) * 100;
  const clamp = (v: number) => Math.min(Math.max(v, 0), 100);
  const short = (d: string | null) => d?.slice(5) ?? '–';

  return (
    <>
      <PageHead title={t('sailings')} note={plan && t('sailing.note', { n: plan.items.length })}>
        <Select value={weeks} style={{ width: 130 }} aria-label={t('sailing.weeks')} onChange={(v) => change('weeks', v === '8' ? null : v)} options={['4', '8', '12', '16'].map((v) => ({ value: v, label: t('sailing.nWeeks', { n: v }) }))} />
        <Link to="/bookings">
          <Button icon={<ArrowLeftOutlined />}>{t('bookings')}</Button>
        </Link>
      </PageHead>
      {found.error ? (
        <Result status="warning" title={errorText(t, found.error.message)} />
      ) : !plan ? (
        <Skeleton active />
      ) : (
        <>
          {plan.undated > 0 && (
            <Alert type="warning" showIcon style={{ marginBottom: 16 }} title={can('shipment.view') ? <Link to="/shipments?status=READY">{t('sailing.undated', { n: plan.undated })}</Link> : t('sailing.undated', { n: plan.undated })} />
          )}
          <div className="panel schedule">
            <div className="panel-tools">
              <Input allowClear style={{ width: 280 }} prefix={<SearchOutlined className="muted" />} placeholder={t('sailing.search')} defaultValue={params.get('q') ?? ''} onChange={(e) => change('q', e.target.value)} />
              <span className="tags push">
                {SHOWS.map((k) => {
                  const n = plan.items.filter((s: Row) => is[k](s)).length;
                  return (
                    (n > 0 || show === k) && (
                      <button key={k} type="button" aria-pressed={show === k} className={`code-chip chip-button${k === 'nobooking' || k === 'cutoff' ? ' warn' : ' kind-in'}`} onClick={() => change('show', show === k ? null : k)}>
                        {`${t(`sailing.${k}` as Key)} ${n}${show === k ? ' ×' : ''}`}
                      </button>
                    )
                  );
                })}
              </span>
            </div>
            {items.length === 0 ? (
              <p className="muted panel-pad">{t(plan.items.length ? 'schedule.noMatch' : 'sailing.empty')}</p>
            ) : (
              <div className="gantt-scroll">
                <div className="gantt" style={{ ['--weeks' as string]: weeks }}>
                  <div className="gantt-row gantt-head">
                    <span>
                      <span className="two-legend">
                        <i className="in" /> {t('sailing.atSea')} <i className="plan" /> {t('sailing.planned')} <i className="cut" /> {t('sailing.cutoffs')}
                      </span>
                    </span>
                    <span>{t('sailing.etd')}</span>
                    <span>{t('sailing.eta')}</span>
                    <div className="gantt-weeks">
                      {Array.from({ length: Number(weeks) }, (_, i) => (
                        <span key={i} className="num">
                          {after(plan.from, i * 7).slice(5)}
                        </span>
                      ))}
                    </div>
                  </div>
                  {items.map((s) => {
                    const b = s.booking;
                    const from = s.etd ? clamp(at(s.etd)) : clamp(at(after(s.eta, -1)));
                    const to = s.eta ? clamp(at(after(s.eta, 1))) : clamp(at(after(s.etd, 1)));
                    const late = s.status !== 'SHIPPED' && s.etd && s.etd < today;
                    const near = next(s);
                    return (
                      <div key={s.id} className="gantt-row">
                        <div className="gantt-name">
                          <span className="tags">
                            <b>{b ? <Link to={`/bookings?open=${b.id}`}>{s.customerName}</Link> : s.customerName}</b>
                            {is.nobooking(s) && <span className="code-chip warn">{t('sailing.nobooking')}</span>}
                            {late && <span className="code-chip warn">{t('sailing.notShipped')}</span>}
                            {s.status !== 'SHIPPED' && near && near.at!.slice(0, 10) <= soon && <span className="code-chip warn">{`${t(`f.${near.k}`)} ${near.at!.slice(5)}`}</span>}
                            {s.status === 'SHIPPED' && s.declared !== 'RELEASED' && <span className="code-chip">{t(s.declared ? 'sailing.declaring' : 'sailing.noDeclaration')}</span>}
                          </span>
                          <small className="muted">{[s.code, s.vessel || b?.carrier, b && containersText(b.containers)].filter(Boolean).join(' · ')}</small>
                        </div>
                        <span className={`num${late ? ' negative' : ''}`}>{short(s.etd)}</span>
                        <span className="num">{short(s.eta)}</span>
                        <div className="gantt-lane">
                          <i className="gantt-today" style={{ left: `${at(today)}%` }} title={t('schedule.today')} />
                          <Tooltip
                            title={
                              <>
                                <b>{[s.loadingPort, s.destinationPort].filter(Boolean).join(' → ')}</b>
                                {[s.etd && `ETD ${s.etd}`, s.eta && `ETA ${s.eta}`, s.vessel, s.blNo, s.containerNo, s.forwarder].filter(Boolean).map((v) => (
                                  <div key={v}>{v}</div>
                                ))}
                              </>
                            }
                          >
                            <span className={`gantt-bar in${s.status === 'SHIPPED' ? '' : ' guess'}`} style={{ left: `${from}%`, width: `calc(${Math.max(to - from, 100 / days)}% - 2px)` }}>
                              {to - from > 14 && (s.destinationPort || s.vessel)}
                            </span>
                          </Tooltip>
                          {CUTOFFS.filter((k) => b?.[k] && at(b[k].slice(0, 10)) >= 0 && at(b[k].slice(0, 10)) < 100).map((k) => (
                            <Tooltip key={k} title={`${t(`f.${k}`)} ${b[k]}`}>
                              <i className={`gantt-cut${s.status !== 'SHIPPED' && b[k].slice(0, 10) < today ? ' late' : ''}`} style={{ left: `${at(b[k].slice(0, 10)) + 50 / days}%` }} />
                            </Tooltip>
                          ))}
                        </div>
                      </div>
                    );
                  })}
                </div>
              </div>
            )}
            <p className="muted plan-hint">{[t('sailing.hint'), plan.more && t('sailing.more')].filter(Boolean).join(' ')}</p>
          </div>
        </>
      )}
    </>
  );
}
