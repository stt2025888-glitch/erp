import { useMemo } from 'react';
import { DesktopOutlined, PrinterOutlined, SearchOutlined } from '@ant-design/icons';
import { Button, Checkbox, Dropdown, Input, Result, Segmented, Select, Skeleton, Table, Tooltip } from 'antd';
import { useQuery } from '@tanstack/react-query';
import { Link, useNavigate, useSearchParams } from 'react-router';
import { PRIORITIES } from '@erp/shared';
import { api, useCan, type Row } from '../api';
import { useAction } from '../forms';
import { errorText, localName, useI18n, type Key } from '../i18n';
import { grouped, PageHead, TitleCell } from '../ui';

interface PlanOperation {
  id: string;
  name: string;
  type: string;
  supplierName: string | null;
  workCenterId: string | null;
  remaining: string;
  start: string | null;
  end: string | null;
  minutes: number;
  days: { date: string; minutes: number }[];
  guess: boolean;
}
interface PlanOrder {
  id: string;
  code: string;
  status: string;
  productCode: string;
  nameZh: string;
  nameEn: string | null;
  spec: string | null;
  unitCode: string;
  quantity: string;
  finished: string;
  salesOrderCode: string | null;
  dueDate: string | null;
  priority: number;
  start: string;
  end: string;
  late: number;
  materialsOn: string | null;
  short: { productCode: string; nameZh: string; nameEn: string | null; unitCode: string; quantity: string }[];
  operations: PlanOperation[];
}
interface PlanCenter {
  id: string;
  code: string;
  nameZh: string;
  nameEn: string | null;
  dailyHours: string;
  freeOn: string;
  weeks: { from: string; capacity: number; booked: number }[];
}
export interface Plan {
  today: string;
  monday: string;
  weeks: number;
  orders: PlanOrder[];
  centers: PlanCenter[];
}

const DAY = 86_400_000;
const between = (from: string, to: string) => Math.round((Date.parse(to) - Date.parse(from)) / DAY);
const after = (date: string, days: number) => new Date(Date.parse(date) + days * DAY).toISOString().slice(0, 10);
/** 分钟变小时,只用来显示 */
const hours = (minutes: number) => String(Math.round(minutes / 6) / 10);
const orderLink = (id: string) => `/production-orders?open=${id}&tab=schedule`;

/** 生产排程:每张生产单什么时候做、哪天做完,每个工作中心有多满 */
export function SchedulePage() {
  const { t } = useI18n();
  const [params, setParams] = useSearchParams();
  const draft = params.get('draft') === '1' ? '1' : '0';
  const byCenter = params.get('view') === 'center';
  const show = params.get('show') ?? '';
  const q = (params.get('q') ?? '').trim().toLowerCase();
  const found = useQuery({ queryKey: ['production', 'schedule', draft], queryFn: () => api<Plan>('GET', `/production/schedule?draft=${draft}`), staleTime: 0 });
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
  const late = plan?.orders.filter((o) => o.late > 0) ?? [];
  const short = plan?.orders.filter((o) => o.short.length > 0) ?? [];
  const orders = useMemo(
    () =>
      (plan?.orders ?? []).filter(
        (o) =>
          (show === 'late' ? o.late > 0 : show === 'short' ? o.short.length > 0 : true) &&
          (!q || [o.code, o.productCode, o.nameZh, o.nameEn, o.spec, o.salesOrderCode].some((v) => v?.toLowerCase().includes(q))),
      ),
    [plan, show, q],
  );

  return (
    <>
      <PageHead title={t('production-schedule')} note={plan && t('schedule.note', { n: plan.orders.length })}>
        <Link to="/board" target="_blank">
          <Button icon={<DesktopOutlined />}>{t('board.title')}</Button>
        </Link>
        <Segmented
          value={byCenter ? 'center' : 'order'}
          onChange={(v) => change('view', v === 'center' ? 'center' : null)}
          options={[
            { value: 'order', label: t('schedule.byOrder') },
            { value: 'center', label: t('schedule.byCenter') },
          ]}
        />
      </PageHead>
      {found.error ? (
        <Result status="warning" title={errorText(t, found.error.message)} />
      ) : !plan ? (
        <Skeleton active />
      ) : (
        <>
          <div className="panel schedule">
            <div className="panel-tools">
              {!byCenter && (
                <>
                  <Input
                    allowClear
                    style={{ width: 260 }}
                    prefix={<SearchOutlined className="muted" />}
                    placeholder={t('schedule.search')}
                    defaultValue={params.get('q') ?? ''}
                    onChange={(e) => change('q', e.target.value)}
                  />
                  <Select
                    aria-label={t('schedule.show')}
                    style={{ width: 170 }}
                    value={show}
                    onChange={(v) => change('show', v)}
                    options={[
                      { value: '', label: t('schedule.showAll') },
                      { value: 'late', label: t('schedule.onlyLate') },
                      { value: 'short', label: t('schedule.onlyShort') },
                    ]}
                  />
                </>
              )}
              <Checkbox checked={draft === '1'} onChange={(e) => change('draft', e.target.checked ? '1' : null)}>
                {t('schedule.draft')}
              </Checkbox>
              <span className="tags push">
                {plan.orders.length > 0 && late.length + short.length === 0 && <span className="code-chip kind-in">{t('schedule.onTime')}</span>}
                {late.length > 0 && <span className="code-chip warn">{t('schedule.lateN', { n: late.length })}</span>}
                {short.length > 0 && <span className="code-chip kind-out">{t('schedule.shortN', { n: short.length })}</span>}
              </span>
            </div>
            {!byCenter && (orders.length === 0 ? <p className="muted panel-pad">{t(plan.orders.length ? 'schedule.noMatch' : 'schedule.empty')}</p> : <Timeline plan={plan} orders={orders} />)}
            {!byCenter && <p className="muted plan-hint">{t('schedule.hint')}</p>}
          </div>
          {byCenter && <Centers plan={plan} />}
        </>
      )}
    </>
  );
}

/** 一天里有几道工序接着做时,把这一天平分,不让它们盖在一起 */
function bars(order: PlanOrder, monday: string, days: number) {
  const list = order.operations.filter((o) => o.start && o.end);
  const share = (date: string) => list.filter((o) => o.start! <= date && o.end! >= date);
  return list.flatMap((o) => {
    const first = share(o.start!);
    const last = share(o.end!);
    const from = between(monday, o.start!) + first.indexOf(o) / first.length;
    const to = between(monday, o.end!) + (last.indexOf(o) + 1) / last.length;
    return from >= days ? [] : [{ operation: o, left: (from / days) * 100, width: ((Math.min(to, days) - from) / days) * 100 }];
  });
}

function Timeline({ plan, orders }: { plan: Plan; orders: PlanOrder[] }) {
  const { t, locale } = useI18n();
  const navigate = useNavigate();
  const days = plan.weeks * 7;
  const center = (id: string | null) => plan.centers.find((c) => c.id === id);
  const at = (date: string) => (between(plan.monday, date) / days) * 100;
  return (
    <div className="gantt-scroll">
      <div className="gantt" style={{ ['--weeks' as string]: plan.weeks }}>
        <div className="gantt-row gantt-head">
          <span>
            <span className="two-legend">
              <i className="in" /> {t('schedule.inhouse')} <i className="out" /> {t('schedule.outside')} <i className="due" /> {t('schedule.dueMark')}
            </span>
          </span>
          <span>{t('schedule.due')}</span>
          <span>{t('schedule.end')}</span>
          <div className="gantt-weeks">
            {Array.from({ length: plan.weeks }, (_, i) => (
              <span key={i} className="num">
                {after(plan.monday, i * 7).slice(5)}
              </span>
            ))}
          </div>
        </div>
        {orders.map((o) => (
          <div key={o.id} className="gantt-row" onDoubleClick={() => void navigate(orderLink(o.id))}>
            <div className="gantt-name">
              <span className="tags">
                <Link to={orderLink(o.id)}>
                  <b>{o.code}</b>
                </Link>
                <Priority order={o} />
                {o.status === 'DRAFT' && <span className="code-chip">{t('production.status.DRAFT')}</span>}
                {o.short.length > 0 && (
                  <Tooltip title={`${t('schedule.shortTitle')}${o.short.map((s) => `${localName(locale, s as unknown as Row)} ${grouped(s.quantity)} ${s.unitCode}`).join(t('ui.comma'))}`}>
                    <span className="code-chip warn">{t('schedule.short')}</span>
                  </Tooltip>
                )}
              </span>
              <small className="muted">{[localName(locale, o as unknown as Row), `${grouped(o.quantity)} ${o.unitCode}`, o.salesOrderCode].filter(Boolean).join(' · ')}</small>
            </div>
            <span className="num">{o.dueDate?.slice(5)}</span>
            <span className={`num${o.late ? ' negative' : ''}`}>
              {o.end.slice(5)}
              {o.late > 0 ? <small>{t('schedule.late', { n: o.late })}</small> : o.short.length > 0 && <small className="muted">{t('schedule.atBest')}</small>}
            </span>
            <div className="gantt-lane">
              <i className="gantt-today" style={{ left: `${at(plan.today)}%` }} title={t('schedule.today')} />
              {bars(o, plan.monday, days).map(({ operation: p, left, width }) => (
                <Tooltip
                  key={p.id}
                  title={
                    <>
                      <b>{p.name}</b>
                      <br />
                      {p.type === 'OUTSOURCED' ? [t('schedule.outside'), p.supplierName].filter(Boolean).join(' · ') : center(p.workCenterId) ? localName(locale, center(p.workCenterId) as unknown as Row) : t('schedule.inhouse')}
                      <br />
                      {p.start === p.end ? p.start : `${p.start} – ${p.end}`}
                      <br />
                      {t('schedule.left', { n: `${grouped(p.remaining)} ${o.unitCode}` })}
                      {p.minutes > 0 && ` · ${t('schedule.time', { n: hours(p.minutes) })}`}
                      {p.guess && (
                        <>
                          <br />
                          {t('schedule.guess')}
                        </>
                      )}
                    </>
                  }
                >
                  <span className={`gantt-bar ${p.type === 'OUTSOURCED' ? 'out' : 'in'}${p.guess ? ' guess' : ''}`} style={{ left: `${left}%`, width: `calc(${width}% - 2px)` }}>
                    {width > 7 && p.name}
                  </span>
                </Tooltip>
              ))}
              {o.dueDate && at(o.dueDate) >= 0 && at(o.dueDate) < 100 && (
                <i className={`gantt-due${o.late ? ' late' : ''}`} style={{ left: `${at(after(o.dueDate, 1))}%` }} title={`${t('schedule.dueMark')} ${o.dueDate}`} />
              )}
            </div>
          </div>
        ))}
      </div>
    </div>
  );
}

/** 急单标出来;能改生产单的人点一下就能换 */
function Priority({ order }: { order: PlanOrder }) {
  const { t } = useI18n();
  const editable = useCan()('production.edit');
  const act = useAction();
  const label = t(`schedule.priority.${order.priority}` as Key);
  const className = `code-chip${order.priority === 1 ? ' warn' : ''}`;
  if (!editable) return order.priority === 0 ? null : <span className={className}>{label}</span>;
  const change = (priority: number) =>
    act(async () => {
      const path = `/production/orders/${order.id}/schedule`;
      const now = await api('GET', path);
      await api('POST', path, { version: now.version, priority, operations: now.operations });
    });
  return (
    <Dropdown
      trigger={['click']}
      menu={{ selectedKeys: [String(order.priority)], items: PRIORITIES.map((p) => ({ key: String(p), label: t(`schedule.priority.${p}` as Key), onClick: () => void change(p) })) }}
    >
      <button type="button" className={`${className} chip-button`} aria-label={`${t('schedule.priority')} ${order.code}`}>
        {label}
      </button>
    </Dropdown>
  );
}

interface Job extends PlanOperation {
  order: PlanOrder;
}

/** 每个工作中心:每个星期有多满,接下来要做什么 */
function Centers({ plan }: { plan: Plan }) {
  const { t, locale } = useI18n();
  const can = useCan();
  const jobs = plan.orders.flatMap((order) => order.operations.filter((o) => o.start && o.type !== 'OUTSOURCED').map((o): Job => ({ ...o, order }))).sort((a, b) => a.start!.localeCompare(b.start!));
  const loose = jobs.filter((j) => !plan.centers.some((c) => c.id === j.workCenterId));
  return (
    <div className="centers">
      {plan.centers.length === 0 && (
        <section className="form-card">
          <h2>{t('schedule.noCenters')}</h2>
          <p className="muted">{t('schedule.noCentersText')}</p>
          {can('production.edit') && (
            <Link to="/work-centers?open=new">
              <Button type="primary">{t('schedule.addCenter')}</Button>
            </Link>
          )}
        </section>
      )}
      {plan.centers.length > 0 && (
        <Button className="no-print" icon={<PrinterOutlined />} onClick={() => window.print()} style={{ justifySelf: 'end' }}>
          {t('schedule.print')}
        </Button>
      )}
      {plan.centers.map((c) => (
        <section key={c.id} className="panel">
          <div className="center-head">
            <TitleCell title={localName(locale, c as unknown as Row)} sub={`${c.code} · ${t('schedule.daily', { n: c.dailyHours })}`} />
            <span className="code-chip kind-in">{t('schedule.freeOn', { date: c.freeOn })}</span>
          </div>
          <div className="loads">
            {c.weeks.map((w) => {
              const share = w.capacity ? w.booked / w.capacity : 0;
              const text = t('schedule.load', { booked: hours(w.booked), capacity: hours(w.capacity) });
              return (
                <div key={w.from} title={text}>
                  <small className="num muted">{w.from.slice(5)}</small>
                  <span className={`load${share >= 0.95 ? ' full' : ''}`}>
                    <i style={{ height: `${Math.min(100, share * 100)}%` }} />
                  </span>
                  <b className="num">{w.capacity ? `${Math.round(share * 100)}%` : t('schedule.rest')}</b>
                  <small className="num muted">{hours(w.booked)} h</small>
                </div>
              );
            })}
          </div>
          <Jobs jobs={jobs.filter((j) => j.workCenterId === c.id)} />
        </section>
      ))}
      {loose.length > 0 && (
        <section className="panel">
          <div className="center-head">
            <TitleCell title={t('schedule.unassigned')} />
          </div>
          <Jobs jobs={loose} />
        </section>
      )}
    </div>
  );
}

function Jobs({ jobs }: { jobs: Job[] }) {
  const { t, locale } = useI18n();
  return (
    <Table<Job>
      size="small"
      rowKey="id"
      pagination={false}
      dataSource={jobs}
      locale={{ emptyText: t('schedule.noJobs') }}
      scroll={{ x: 'max-content' }}
      columns={[
        { title: t('schedule.start'), width: 110, render: (_, j) => <span className="num nowrap">{j.start}</span> },
        { title: t('schedule.finish'), width: 110, render: (_, j) => <span className="num nowrap">{j.end}</span> },
        {
          title: t('production.name'),
          render: (_, j) => (
            <span className="tags">
              <Link to={orderLink(j.order.id)}>{j.order.code}</Link>
              {j.order.priority === 1 && <span className="code-chip warn">{t('schedule.priority.1')}</span>}
            </span>
          ),
        },
        { title: t('f.product'), render: (_, j) => <TitleCell title={localName(locale, j.order as unknown as Row)} sub={[j.order.productCode, j.order.spec].filter(Boolean).join(' · ')} /> },
        { title: t('f.operationName'), dataIndex: 'name' },
        { title: t('f.stockQuantity'), align: 'right', render: (_, j) => <b className="num nowrap">{`${grouped(j.remaining)} ${j.order.unitCode}`}</b> },
        { title: t('schedule.hours'), align: 'right', render: (_, j) => (j.guess ? <span className="muted">{t('schedule.noTime')}</span> : <span className="num">{hours(j.minutes)}</span>) },
        { title: t('schedule.due'), width: 110, render: (_, j) => <span className={`num nowrap${j.order.late ? ' negative' : ''}`}>{j.order.dueDate}</span> },
      ]}
    />
  );
}
