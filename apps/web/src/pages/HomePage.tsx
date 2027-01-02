import { ApartmentOutlined, BuildOutlined, DatabaseOutlined, ExportOutlined, FileDoneOutlined, FileTextOutlined, InboxOutlined, PlusOutlined, RightOutlined, SafetyCertificateOutlined, SendOutlined, ShopOutlined, ShoppingCartOutlined, TeamOutlined } from '@ant-design/icons';
import { Progress, Skeleton } from 'antd';
import { useQueries, useQuery } from '@tanstack/react-query';
import { Link } from 'react-router';
import { compareDecimal, RESOURCES, SALES_KINDS, SALES_PERMISSION, type AuditEntry, type Locale, type ResourceKey } from '@erp/shared';
import { api, useCan, useMe, type Row } from '../api';
import { isKey, localName, useI18n, type Key } from '../i18n';
import { OVERVIEW_PERMISSIONS, useOverview, whole } from '../finance/OverviewPage';
import { TargetBar, useTargets } from '../sales/TargetsPage';
import { DaysLeft, grouped, Monogram, ProductMark, RouteLines, TitleCell } from '../ui';
import { daysBetween, STALE_DAYS } from '../sales/common';
import { itemsText } from '../sales/SamplesPage';
import { DueDate, localToday } from '../quality/common';
import { QuickSearch } from './QuickSearch';

/** 常用入口。新的业务模块上线后加在这里 */
const ENTRIES = [
  { key: 'quotations', permission: 'quotation', path: '/sales/quotations', icon: <FileTextOutlined />, tone: 3 },
  { key: 'orders', permission: 'order', path: '/sales/orders', icon: <FileDoneOutlined />, tone: 5 },
  { key: 'shipments', permission: 'shipment', path: '/shipments', icon: <ExportOutlined />, tone: 0 },
  { key: 'declarations', permission: 'customs', path: '/declarations', icon: <SendOutlined />, tone: 3 },
  { key: 'quality-cases', permission: 'quality', path: '/quality/cases', icon: <SafetyCertificateOutlined />, tone: 4 },
  { key: 'production-orders', permission: 'production', path: '/production/orders', icon: <BuildOutlined />, tone: 1 },
  { key: 'purchase-orders', permission: 'purchase', path: '/purchase/orders', icon: <ShoppingCartOutlined />, tone: 2 },
  { key: 'stock', permission: 'stock', path: '/stock/products', icon: <DatabaseOutlined />, tone: 1, to: '/stock-documents?open=new-IN' },
  { key: 'customers', permission: 'customer', path: '/master/customers', icon: <TeamOutlined />, tone: 0 },
  { key: 'suppliers', permission: 'supplier', path: '/master/suppliers', icon: <ShopOutlined />, tone: 1 },
  { key: 'products', permission: 'product', path: '/master/products', icon: <InboxOutlined />, tone: 2 },
  { key: 'boms', permission: 'bom', path: '/boms', icon: <ApartmentOutlined />, tone: 5 },
] as const;

export function HomePage() {
  const { t, locale } = useI18n();
  const me = useMe().data!;
  const hour = new Date().getHours();
  const greeting = hour >= 5 && hour < 12 ? 'home.morning' : hour >= 12 && hour < 18 ? 'home.afternoon' : 'home.evening';
  return (
    <>
      <section className="hero">
        <RouteLines />
        <div>
          <h1>{t(greeting, { name: me.name })}</h1>
          <p>{new Intl.DateTimeFormat(locale === 'zh' ? 'zh-CN' : 'en-GB', { dateStyle: 'full' }).format(new Date())}</p>
        </div>
        <QuickSearch />
      </section>
      <Entries />
      {me.isBoss && <Preparation />}
      <Business />
      {/* 左边是要做的事;右边是目标、仓库和车间的事、动态和汇率。没有权限或没有内容的那一栏自动收起 */}
      <div className="home-grid">
        <div className="home-side">
          <Approvals />
          <ReturnApprovals />
          <OrderTodo />
          <AtRisk />
          <SalesDue />
          <Chase />
          <RateDrops />
          <Expiring />
          <Inquiries />
          <ToContact />
          <ToReorder />
          <WaitingSamples />
          <OverdueReceivables />
          <Deposits />
          <OverduePayables />
          <PurchaseTodo />
          <PaymentTodo />
          <ClaimTodo />
          <QualityTodo />
          <QualityTasks />
          <Drafts />
        </div>
        <div className="home-side">
          <Target />
          <CustomsTodo />
          <WarehouseTodo />
          <LateProduction />
          <Recent />
          <Rates />
        </div>
      </div>
    </>
  );
}

function Entries() {
  const { t } = useI18n();
  const can = useCan();
  const entries = ENTRIES.filter((e) => can(`${e.permission}.view`));
  const counts = useQueries({
    queries: entries.map((e) => ({
      queryKey: ['home', 'count', e.key],
      queryFn: () => api<{ total: number }>('GET', `${e.path}?pageSize=1`),
    })),
  });
  if (entries.length === 0) return null;
  return (
    <div className={`entries${entries.length > 6 ? ' most' : entries.length > 4 ? ' many' : ''}`}>
      {entries.map((e, i) => (
        <div className="entry" key={e.key}>
          <Link to={`/${e.key}`}>
            <span className={`icon tone-${e.tone}`}>{e.icon}</span>
            <span>
              <b>{counts[i]?.data?.total ?? '–'}</b>
              {t(e.key)}
            </span>
          </Link>
          {can(`${e.permission}.edit`) && (
            <Link to={'to' in e ? e.to : `/${e.key}?open=new`} className="entry-new" aria-label={`${t('home.new')} ${t(e.key)}`}>
              <PlusOutlined /> {t('home.new')}
            </Link>
          )}
        </div>
      ))}
    </div>
  );
}

/** 开始录单前的准备,只给老板看。只列还没做的,全部做完整块消失 */
function Preparation() {
  const { t } = useI18n();
  const me = useMe().data!;
  const count = (r: ResourceKey, more = '') => ({
    queryKey: ['home', 'exists', r, more],
    queryFn: async () => (await api<{ total: number }>('GET', `/master/${r}?pageSize=1${more}`)).total > 0,
  });
  const company = useQuery({ queryKey: ['company'], queryFn: () => api('GET', '/company') });
  const users = useQuery({ queryKey: ['users'], queryFn: () => api<Row[]>('GET', '/users') });
  const banks = useQuery(count('bank-accounts'));
  const products = useQuery(count('products'));
  const rates = useQuery(count('exchange-rates', `&baseCurrencyCode=${me.company.baseCurrencyCode}`));
  const ownLocations = useQuery({
    queryKey: ['lookups', 'own-locations'],
    queryFn: async () => {
      const { items } = await api<{ items: Row[] }>('GET', '/master/warehouses?pageSize=100');
      return items.some((w) => w.type === 'OWN' && w._count.locations > 0);
    },
  });
  if ([company, users, banks, products, rates, ownLocations].some((q) => q.data === undefined)) return null;

  const steps: { key: Key; to: string; done: boolean }[] = [
    { key: 'home.step.company', to: '/company', done: Boolean(company.data!.nameEn && company.data!.addressEn) },
    { key: 'home.step.bank', to: '/bank-accounts', done: banks.data! },
    { key: 'home.step.rates', to: '/exchange-rates', done: rates.data! },
    { key: 'home.step.users', to: '/users', done: users.data!.length > 1 },
    { key: 'home.step.locations', to: '/warehouses', done: ownLocations.data! },
    { key: 'home.step.products', to: '/products', done: products.data! },
  ];
  const left = steps.filter((s) => !s.done);
  if (left.length === 0) return null;
  const finished = steps.length - left.length;
  return (
    <section className="panel panel-pad prepare">
      <div className="prepare-head">
        <div>
          <h2>{t('home.start')}</h2>
          <span className="muted">{t('home.startText')}</span>
        </div>
        <Progress
          percent={(finished / steps.length) * 100}
          format={() => t('home.progress', { done: finished, total: steps.length })}
        />
      </div>
      <div className="steps">
        {left.map((s) => (
          <Link key={s.key} to={s.to}>
            <span>{t(s.key)}</span>
            <span className="go">
              {t('home.go')} <RightOutlined />
            </span>
          </Link>
        ))}
      </div>
    </section>
  );
}

function Head({ title, to }: { title: string; to: string }) {
  const { t } = useI18n();
  return (
    <div className="home-head">
      <h2>{title}</h2>
      <Link to={to}>{t('home.all')}</Link>
    </div>
  );
}

/** 点一条动态要去哪里:有资料页的直接打开那条资料 */
const target = (e: AuditEntry) => {
  if (e.entity in RESOURCES || e.entity === 'boms') return `/${e.entity}?open=${e.entityId}`;
  if (e.entity === 'quality-cases') return `/quality-cases?open=${e.entityId}`;
  if (e.entity === 'stock-documents' || e.entity === 'stock-values') return `/stock-documents?open=${e.entityId}`;
  if (e.entity === 'production-orders') return `/production-orders?open=${e.entityId}`;
  if (e.entity === 'purchase-orders') return `/purchase-orders?open=${e.entityId}`;
  if (['bookings', 'declarations', 'letters-of-credit', 'tax-invoices', 'refund-claims'].includes(e.entity) && e.action !== 'EXPORT') return `/${e.entity}?status=all&open=${e.entityId}`;
  if (e.entity === 'trade-documents') return `/trade-documents?status=all&open=${e.entityId}`;
  if (e.entity === 'refund-settings') return '/refund-tracking';
  if (e.entity === 'purchase-settings') return '/purchase-orders';
  if (e.entity === 'stock-reservations') return `/orders?open=${e.entityId}`;
  if (e.entity === 'stock-batches') return `/stock?open=${e.entityId.split('|')[0]}`;
  if (e.entity === 'quotations' || e.entity === 'samples' || e.entity === 'inquiries' || e.entity === 'orders') return `/${e.entity}?open=${e.entityId}`;
  if (e.entity === 'product-costs' || e.entity === 'sales-settings') return '/sales-costs';
  if (e.entity === 'commission-rates') return '/sales-commission';
  if (e.entity === 'substitutes') return `/products?open=${e.entityId}&tab=substitutes`;
  if (e.entity === 'customer-prices') return `/customers?open=${e.entityId}&tab=agreed`;
  if (e.entity === 'product-prices') return `/products?open=${e.entityId}&tab=prices`;
  if (e.entity === 'bom-fees') return `/boms?open=${e.entityId}`;
  return `/${e.entity}`;
};

const ago = (locale: Locale, at: string) => {
  const minutes = Math.max(0, Math.round((Date.now() - Date.parse(at)) / 60_000));
  const format = new Intl.RelativeTimeFormat(locale === 'zh' ? 'zh-CN' : 'en', { numeric: 'auto' });
  if (minutes < 60) return format.format(-minutes, 'minute');
  if (minutes < 24 * 60) return format.format(-Math.floor(minutes / 60), 'hour');
  return format.format(-Math.floor(minutes / (24 * 60)), 'day');
};

function Recent() {
  const { t, locale } = useI18n();
  const allowed = useCan()('audit.view');
  const list = useQuery({
    queryKey: ['audit', 'recent'],
    queryFn: () => api<{ items: AuditEntry[] }>('GET', '/audit?pageSize=7'),
    enabled: allowed,
  });
  if (!allowed) return null;
  const text = (key: string) => (isKey(key) ? t(key) : key);
  return (
    <section className="panel panel-pad">
      <Head title={t('home.recent')} to="/audit" />
      {!list.data && <Skeleton active />}
      {list.data?.items.map((e) => (
        <Link className="news" key={e.id} to={target(e)}>
          <Monogram text={e.userName} round />
          <span className="news-text">
            <b>{e.label}</b>
            <small>{`${e.userName} · ${text(e.entity)}`}</small>
          </span>
          <span className={`act act-${e.action}`}>{text(`action.${e.action}`)}</span>
          <small className="news-time">{ago(locale, e.at)}</small>
        </Link>
      ))}
    </section>
  );
}

/** 本月赚了多少、还有多少钱没收没付。只给能看经营概况的人 */
function Business() {
  const { t } = useI18n();
  const can = useCan();
  const { data } = useOverview(OVERVIEW_PERMISSIONS.every((p) => can(p)));
  // 还没有出过货、也没有往来的钱,就不占地方
  if (!data || (data.total.revenue === '0' && data.receivables.length === 0 && data.payables.length === 0)) return null;
  const [before, now] = data.months.slice(-2) as [(typeof data.months)[0], (typeof data.months)[0]];
  const base = data.baseCurrencyCode;
  const owed = (list: { currencyCode: string; amount: string }[]) =>
    list.length ? list.map((x) => <b className={list.length > 1 ? 'several' : undefined} key={x.currencyCode}>{whole(x.amount)}<i>{x.currencyCode}</i></b>) : <b>0</b>;
  const late = (list: { currencyCode: string; overdue: string }[]) => list.filter((x) => x.overdue !== '0').map((x) => `${whole(x.overdue)} ${x.currencyCode}`).join(' + ');
  const [toCollect, toPay] = [late(data.receivables), late(data.payables)];
  return (
    <section className="panel panel-pad home-business">
      <Head title={t('home.business')} to="/overview" />
      <div>
        <Link to="/order-profit">
          <small>{t('home.revenue')}</small>
          <b>{whole(now.revenue)}<i>{base}</i></b>
          <small>{t('home.lastMonth', { amount: whole(before.revenue) })}</small>
        </Link>
        <Link to="/overview">
          <small>{t('home.profit')}</small>
          <b className={now.profit.startsWith('-') ? 'negative' : undefined}>{whole(now.profit)}<i>{base}</i></b>
          <small>{t('home.lastMonth', { amount: whole(before.profit) })}</small>
        </Link>
        <Link to="/receivables">
          <small>{t('home.toCollect')}</small>
          {owed(data.receivables)}
          {toCollect && <small className="negative">{t('home.lateReceivables', { amount: toCollect })}</small>}
        </Link>
        <Link to="/payables">
          <small>{t('home.toPay')}</small>
          {owed(data.payables)}
          {toPay && <small className="negative">{t('home.overdue', { amount: toPay })}</small>}
        </Link>
      </div>
    </section>
  );
}

/** 等审批的报价单、订单和变更,只给能审批的人看 */
function Approvals() {
  const { t } = useI18n();
  const can = useCan();
  const kinds = can('sales.approve') ? SALES_KINDS.filter((k) => can(`${SALES_PERMISSION[k]}.view`)) : [];
  const lists = useQueries({
    queries: kinds.map((k) => ({
      queryKey: ['sales', k, 'list', 'home-pending'],
      queryFn: () => api<{ items: Row[]; total: number }>('GET', `/sales/${k}?status=PENDING&pageSize=3`),
    })),
  });
  return kinds.map((k, i) => {
    const data = lists[i]?.data;
    if (!data?.total) return null;
    return (
      <section className="panel panel-pad" key={k}>
        <Head title={`${t('home.approvals')} · ${t(k)} (${data.total})`} to={`/${k}?status=PENDING`} />
        {data.items.map((r) => (
          <Link className="news" key={r.id} to={`/${k}?open=${r.id}`}>
            <TitleCell mark title={r.customerName} sub={`${r.code} · ${grouped(r.total)} ${r.currencyCode}`} />
          </Link>
        ))}
      </section>
    );
  });
}

/** 这个月的销售目标完成了多少。没人设过目标就不显示 */
function Target() {
  const { t } = useI18n();
  const me = useMe().data!;
  const { data } = useTargets(localToday().slice(0, 7), useCan()('order.view'));
  if (!data || data.percent === null) return null;
  const own = data.rows.find((r) => r.id === me.id && r.target !== null);
  const shown = data.rows.filter((r) => r.target !== null);
  const line = (name: string, r: { done: string; target: string | null; percent: string | null }) => (
    <div className="home-target" key={name}>
      <span>{name}</span>
      <TargetBar percent={r.percent} />
      <small className="muted num">{`${grouped(r.done)} / ${grouped(r.target!)} ${data.baseCurrencyCode}`}</small>
    </div>
  );
  return (
    <section className="panel panel-pad">
      <Head title={t('target.home')} to="/sales-targets" />
      {shown.length === 1 ? line(shown[0]!.name, shown[0]!) : (own ? [own] : shown.slice(0, 5)).map((r) => line(r.name, r))}
    </section>
  );
}

/** 还没报价的询盘,最急的排前面 */
function Inquiries() {
  const { t } = useI18n();
  const allowed = useCan()('inquiry.edit');
  const list = useQuery({
    queryKey: ['inquiries', 'home'],
    queryFn: () => api<{ items: Row[]; total: number }>('GET', '/inquiries?status=OPEN&pageSize=5'),
    enabled: allowed,
  });
  if (!list.data?.total) return null;
  return (
    <section className="panel panel-pad">
      <Head title={`${t('inquiry.home')} (${list.data.total})`} to="/inquiries" />
      {list.data.items.map((r) => (
        <Link className="news" key={r.id} to={`/inquiries?open=${r.id}`}>
          <TitleCell mark title={r.companyName} sub={r.need} />
          <span className="push">
            <DaysLeft date={r.replyBy} />
          </span>
        </Link>
      ))}
    </section>
  );
}

/** 约好的联系日期到了的客户 */
function ToContact() {
  const { t } = useI18n();
  const allowed = useCan()('customer.view');
  const today = localToday();
  const list = useQuery({
    queryKey: ['follow-ups', 'due', today],
    queryFn: () => api<{ items: Row[]; total: number }>('GET', `/follow-ups/due?pageSize=5&today=${today}`),
    enabled: allowed,
  });
  if (!list.data?.total) return null;
  return (
    <section className="panel panel-pad">
      <Head title={`${t('follow.due')} (${list.data.total})`} to="/follow-ups?view=due" />
      {list.data.items.map((r) => (
        <Link className="news" key={r.id} to={`/customers?open=${r.customerId}&tab=follow`}>
          <TitleCell mark title={r.name} sub={r.content} />
          <span className="push">
            <DaysLeft date={r.nextDate} />
          </span>
        </Link>
      ))}
    </section>
  );
}

/** 按平常的习惯该返单了、却还没下单的客户 */
function ToReorder() {
  const { t } = useI18n();
  const can = useCan();
  const today = localToday();
  const list = useQuery({
    queryKey: ['sales', 'stats', 'quiet', today],
    queryFn: () => api<{ items: Row[]; total: number }>('GET', `/sales-stats/quiet?today=${today}`),
    enabled: can('order.view') && can('customer.view') && can('customer.edit'),
  });
  if (!list.data?.total) return null;
  return (
    <section className="panel panel-pad">
      <Head title={`${t('sales.stat.quiet')} (${list.data.total})`} to="/sales-stats" />
      {list.data.items.slice(0, 4).map((r) => (
        <Link className="news" key={r.id} to={`/customers?open=${r.id}&tab=follow`}>
          <TitleCell mark title={r.name} sub={r.usual === null ? r.code : t('sales.stat.usual', { n: r.usual })} />
          <span className="push muted num nowrap">{t('sales.stat.quietDays', { n: r.days })}</span>
        </Link>
      ))}
    </section>
  );
}

/** 样品寄出 14 天还没有反馈,该问问客户了 */
function WaitingSamples() {
  const { t, locale } = useI18n();
  const today = localToday();
  const allowed = useCan()('sample.edit');
  const list = useQuery({
    queryKey: ['samples', 'home', today],
    queryFn: () => api<{ items: Row[]; total: number }>('GET', `/samples?status=WAITING&pageSize=5&today=${today}`),
    enabled: allowed,
  });
  if (!list.data?.total) return null;
  return (
    <section className="panel panel-pad">
      <Head title={`${t('sample.home')} (${list.data.total})`} to="/samples?status=WAITING" />
      {list.data.items.map((r) => (
        <Link className="news" key={r.id} to={`/samples?open=${r.id}`}>
          <TitleCell mark title={r.customerName} sub={`${r.code} · ${itemsText(r.items, locale)}`} />
          <span className="push num muted">{t('sample.sentOn', { date: r.sentDate })}</span>
        </Link>
      ))}
    </section>
  );
}

/** 按付款条件已经过期、还没收到的钱,最早到期的排前面 */
function OverdueReceivables() {
  const { t } = useI18n();
  const allowed = useCan()('order.view');
  const today = localToday();
  const list = useQuery({
    queryKey: ['sales', 'receivables', 'home-late', today],
    queryFn: () => api<{ items: Row[]; total: number }>('GET', `/sales-receipts?status=OVERDUE&pageSize=4&today=${today}`),
    enabled: allowed,
  });
  if (!list.data?.total) return null;
  return (
    <section className="panel panel-pad">
      <Head title={`${t('receipt.lateHome')} (${list.data.total})`} to="/receivables?status=OVERDUE" />
      {list.data.items.map((r) => (
        <Link className="news" key={r.id} to={`/orders?open=${r.id}&tab=receipts`}>
          <TitleCell mark title={r.customerName} sub={`${r.code} · ${grouped(r.overdue)} ${r.currencyCode}`} />
          <span className="push">
            <DaysLeft date={r.dueDate} />
          </span>
        </Link>
      ))}
    </section>
  );
}

/** 定金还没到的订单。定金没到一般不开工,所以放在交期前面 */
function Deposits() {
  const { t } = useI18n();
  const allowed = useCan()('order.view');
  const list = useQuery({
    queryKey: ['sales', 'receivables', 'home'],
    queryFn: () => api<{ items: Row[]; total: number }>('GET', '/sales-receipts?status=DEPOSIT&pageSize=4'),
    enabled: allowed,
  });
  if (!list.data?.total) return null;
  return (
    <section className="panel panel-pad">
      <Head title={`${t('receipt.depositDue')} (${list.data.total})`} to="/receivables?status=DEPOSIT" />
      {list.data.items.map((r) => (
        <Link className="news" key={r.id} to={`/orders?open=${r.id}&tab=receipts`}>
          <TitleCell mark title={r.customerName} sub={`${r.code} · ${t('receipt.fillDeposit')} ${grouped(r.deposit)} ${r.currencyCode}`} />
        </Link>
      ))}
    </section>
  );
}

/** 到日期的跟单事项 */
function OrderTodo() {
  const { t } = useI18n();
  const can = useCan();
  const today = localToday();
  const list = useQuery({
    queryKey: ['order-tasks', 'due', today],
    queryFn: () => api<{ items: Row[]; total: number }>('GET', `/order-tasks/due?today=${today}`),
    enabled: can('order.view') && (can('order.edit') || can('shipment.edit')),
  });
  if (!list.data?.total) return null;
  return (
    <section className="panel panel-pad">
      <Head title={`${t('task.home')} (${list.data.total})`} to="/order-tracking" />
      {list.data.items.map((r) => (
        <Link className="news" key={r.id} to={`/orders?open=${r.documentId}&tab=tasks`}>
          <TitleCell mark title={r.title} sub={`${r.code} · ${r.customerName}`} />
          <span className="push">
            <DaysLeft date={r.dueDate} />
          </span>
        </Link>
      ))}
    </section>
  );
}

/** 快到期和已经到期的证书、合同。能改资料的人才提醒 */
function Expiring() {
  const { t } = useI18n();
  const can = useCan();
  const today = localToday();
  const list = useQuery({
    queryKey: ['certificates', 'due', today],
    queryFn: () => api<{ items: Row[]; total: number }>('GET', `/certificates/due?today=${today}`),
    enabled: can('customer.edit') || can('supplier.edit') || can('product.edit'),
  });
  if (!list.data?.total) return null;
  return (
    <section className="panel panel-pad">
      <h2>{`${t('cert.home')} (${list.data.total})`}</h2>
      {list.data.items.map((r) => (
        <Link className="news" key={r.id} to={`/${r.kind}?open=${r.ownerId}&tab=certificates`}>
          <TitleCell mark title={r.title} sub={`${r.code} · ${r.ownerName}`} />
          <span className="push">
            <DaysLeft date={r.expiresOn} />
          </span>
        </Link>
      ))}
    </section>
  );
}

/** 货可能赶不上交期的订单:到货比交期晚、采购过期了、快到交期还没安排。已经过了交期的在下面一块 */
function AtRisk() {
  const { t } = useI18n();
  const can = useCan();
  const today = localToday();
  const list = useQuery({
    queryKey: ['list', '/sales-tracking', 'home', today],
    queryFn: () => api<{ items: Row[]; total: number }>('GET', `/sales-tracking?status=RISK&pageSize=4&today=${today}`),
    enabled: can('order.view') && can('stock.view'),
  });
  if (!list.data?.total) return null;
  return (
    <section className="panel panel-pad">
      <Head title={`${t('tracking.status.RISK')} (${list.data.total})`} to="/order-tracking?status=RISK" />
      {list.data.items.map((r) => (
        <Link className="news" key={r.id} to={`/order-tracking?open=${r.id}`}>
          <TitleCell mark title={r.customerName} sub={`${r.code} · ${t(`tracking.risk.${r.risk as 'COMING_LATE'}`)}`} />
          <span className="push">
            <DaysLeft date={r.deliveryDate} />
          </span>
        </Link>
      ))}
    </section>
  );
}

/** 快过有效期还没成交的报价、快到交期还没完成的订单。只有能处理的人和看得到的客户 */
function SalesDue() {
  const { t } = useI18n();
  const can = useCan();
  const today = localToday();
  const kinds = SALES_KINDS.filter((k) => can(`${SALES_PERMISSION[k]}.view`));
  const lists = useQueries({
    queries: kinds.map((k) => ({
      queryKey: ['sales', k, 'list', 'home-due', today],
      queryFn: () => api<{ items: Row[]; total: number }>('GET', `/sales/${k}?status=DUE&pageSize=4&today=${today}`),
    })),
  });
  return kinds.map((k, i) => {
    const data = lists[i]?.data;
    if (!data?.total) return null;
    return (
      <section className="panel panel-pad" key={k}>
        <Head title={`${t(`sales.due.${k}`)} (${data.total})`} to={`/${k}?status=DUE`} />
        {data.items.map((r) => (
          <Link className="news" key={r.id} to={`/${k}?open=${r.id}`}>
            <TitleCell mark title={r.customerName} sub={`${r.code} · ${grouped(r.total)} ${r.currencyCode}`} />
            <span className="push">
              <DaysLeft date={k === 'quotations' ? r.validUntil : (r.nextDelivery ?? r.deliveryDate)} />
            </span>
          </Link>
        ))}
      </section>
    );
  });
}

/** 报价发出几天了还没动静,该去问问结果。点开是客户的跟进记录,联系完写一条就不再提醒 */
function Chase() {
  const { t } = useI18n();
  const can = useCan();
  const today = localToday();
  const list = useQuery({
    queryKey: ['sales', 'quotations', 'list', 'home-chase', today],
    queryFn: () => api<{ items: Row[]; total: number }>('GET', `/sales/quotations?status=CHASE&pageSize=4&today=${today}`),
    enabled: can('quotation.edit') && can('customer.view'),
  });
  if (!list.data?.total) return null;
  return (
    <section className="panel panel-pad">
      <Head title={`${t('chase.title')} (${list.data.total})`} to="/quotations?status=CHASE" />
      {list.data.items.map((r) => (
        <Link className="news" key={r.id} to={`/customers?open=${r.customerId}&tab=follow`}>
          <TitleCell mark title={r.customerName} sub={`${r.code} · ${grouped(r.total)} ${r.currencyCode}`} />
          <span className="push muted num nowrap">{t('chase.days', { n: daysBetween(r.date, today) })}</span>
        </Link>
      ))}
    </section>
  );
}

/** 报价以后汇率变差的,成交前可能要重新报 */
function RateDrops() {
  const { t } = useI18n();
  const can = useCan();
  const today = localToday();
  const list = useQuery({
    queryKey: ['sales', 'quotations', 'list', 'home-rate', today],
    queryFn: () => api<{ items: Row[]; total: number }>('GET', `/sales/quotations?status=RATE&pageSize=3&today=${today}`),
    enabled: can('quotation.edit'),
  });
  if (!list.data?.total) return null;
  return (
    <section className="panel panel-pad">
      <Head title={`${t('rateDrop.title')} (${list.data.total})`} to="/quotations?status=RATE" />
      {list.data.items.map((r) => (
        <Link className="news" key={r.id} to={`/quotations?open=${r.id}`}>
          <TitleCell mark title={r.customerName} sub={`${r.code} · ${grouped(r.total)} ${r.currencyCode}`} />
          <span className="push">
            <DaysLeft date={r.validUntil} />
          </span>
        </Link>
      ))}
    </section>
  );
}

/** 轮到自己处理的质量反馈:指派给我的、等人接手的、等我确认的 */
function QualityTodo() {
  const { t } = useI18n();
  const allowed = useCan()('quality.view');
  const today = localToday();
  const list = useQuery({
    queryKey: ['quality', 'list', 'home-todo'],
    queryFn: () => api<{ items: Row[]; total: number }>('GET', `/quality/cases?status=TODO&pageSize=4&today=${today}`),
    enabled: allowed,
  });
  if (!list.data?.total) return null;
  return (
    <section className="panel panel-pad">
      <Head title={`${t('home.quality')} (${list.data.total})`} to="/quality-cases?status=TODO" />
      {list.data.items.map((r) => (
        <Link className="news" key={r.id} to={`/quality-cases?open=${r.id}`}>
          <TitleCell mark title={r.title} sub={`${r.code} · ${t(`quality.status.${r.status}` as Key)}`} />
          <span className="push">
            <DueDate row={r} />
          </span>
        </Link>
      ))}
    </section>
  );
}

/** 分给自己、还没做好的整改事项 */
function QualityTasks() {
  const { t } = useI18n();
  const allowed = useCan()('quality.view');
  const list = useQuery({
    queryKey: ['quality', 'tasks', 'mine'],
    queryFn: () => api<{ items: Row[]; total: number }>('GET', '/quality/tasks/mine'),
    enabled: allowed,
  });
  if (!list.data?.total) return null;
  return (
    <section className="panel panel-pad">
      <Head title={`${t('qtask.home')} (${list.data.total})`} to="/quality-cases?status=ACTIONS" />
      {list.data.items.map((k) => (
        <Link className="news" key={k.id} to={`/quality-cases?open=${k.caseId}`}>
          <TitleCell mark title={k.title} sub={`${k.case.code} · ${k.case.title}`} />
          <span className="push">
            <DaysLeft date={k.dueDate} />
          </span>
        </Link>
      ))}
    </section>
  );
}

/** 草稿不生效就算不出用料,所以提醒能改 BOM 的人 */
/** 等审批的采购单,和过了交期还没收齐的 */
function PurchaseTodo() {
  const { t } = useI18n();
  const can = useCan();
  const kinds = [...(can('purchase.approve') ? ['PENDING'] : []), ...(can('purchase.view') ? ['LATE'] : [])];
  const lists = useQueries({
    queries: kinds.map((status) => ({
      queryKey: ['list', '/purchase/orders', 'home', status],
      queryFn: () => api<{ items: Row[]; total: number }>('GET', `/purchase/orders?status=${status}&pageSize=3`),
    })),
  });
  return kinds.map((status, i) => {
    const data = lists[i]?.data;
    if (!data?.total) return null;
    return (
      <section className="panel panel-pad" key={status}>
        <Head
          title={`${t(status === 'LATE' ? 'purchase.late' : 'home.approvals')} · ${t('purchase-orders')} (${data.total})`}
          to={`/purchase-orders?status=${status}`}
        />
        {data.items.map((r) => (
          <Link className="news" key={r.id} to={`/purchase-orders?open=${r.id}`}>
            <TitleCell mark title={r.supplierName} sub={`${r.code} · ${status === 'LATE' ? r.deliveryDate : `${grouped(r.total)} ${r.currencyCode}`}`} />
          </Link>
        ))}
      </section>
    );
  });
}

/** 等我批准的付款申请,和批准了等付款的 */
function PaymentTodo() {
  const { t } = useI18n();
  const can = useCan();
  const kinds = [...(can('payment.approve') ? ['PENDING'] : []), ...(can('payment.edit') && can('payment.request') ? ['APPROVED'] : [])];
  const lists = useQueries({
    queries: kinds.map((status) => ({
      queryKey: ['list', '/finance/requests', 'home', status],
      queryFn: () => api<{ items: Row[]; total: number }>('GET', `/finance/requests?status=${status}&pageSize=3`),
    })),
  });
  return kinds.map((status, i) => {
    const data = lists[i]?.data;
    if (!data?.total) return null;
    return (
      <section className="panel panel-pad" key={status}>
        <Head title={`${t(status === 'PENDING' ? 'payreq.homeApprove' : 'payreq.homePay')} (${data.total})`} to={`/payment-requests?status=${status}`} />
        {data.items.map((r) => (
          <Link className="news" key={r.id} to={`/payment-requests?open=${r.id}`}>
            <TitleCell mark title={r.payeeName} sub={`${r.code} · ${grouped(r.amount)} ${r.currencyCode}${r.payBy ? ` · ${r.payBy}` : ''}`} />
          </Link>
        ))}
      </section>
    );
  });
}

/** 报销:等我批准的,和自己被退回的 */
function ClaimTodo() {
  const { t } = useI18n();
  const can = useCan();
  const kinds = [...(can('claim.approve') ? (['PENDING'] as const) : []), ...(can('claim.edit') ? (['RETURNED'] as const) : [])];
  const lists = useQueries({
    queries: kinds.map((status) => ({
      queryKey: ['list', '/finance/claims', 'home', status],
      queryFn: () => api<{ items: Row[]; total: number }>('GET', `/finance/claims?status=${status}${status === 'RETURNED' ? '&mine=true' : ''}&pageSize=3`),
    })),
  });
  return kinds.map((status, i) => {
    const data = lists[i]?.data;
    if (!data?.total) return null;
    return (
      <section className="panel panel-pad" key={status}>
        <Head title={`${t(status === 'PENDING' ? 'bx.homeApprove' : 'bx.homeReturned')} (${data.total})`} to={`/expense-claims?status=${status}`} />
        {data.items.map((r) => (
          <Link className="news" key={r.id} to={`/expense-claims?open=${r.id}`}>
            <TitleCell mark title={`${r.personName} ${grouped(r.amount)} ${r.currencyCode}`} sub={status === 'RETURNED' ? `${r.code} · ${r.reason}` : `${r.code} · ${r.items.join('，')}`} />
          </Link>
        ))}
      </section>
    );
  });
}

/** 过了交期还没做完的生产单 */
function LateProduction() {
  const { t, locale } = useI18n();
  const allowed = useCan()('production.view');
  const list = useQuery({
    queryKey: ['list', '/production/orders', 'home-late'],
    queryFn: () => api<{ items: Row[]; total: number }>('GET', '/production/orders?status=LATE&pageSize=3'),
    enabled: allowed,
  });
  if (!list.data?.total) return null;
  return (
    <section className="panel panel-pad">
      <Head title={`${t('production.late')} (${list.data.total})`} to="/production-orders?status=LATE" />
      {list.data.items.map((r) => (
        <Link className="news" key={r.id} to={`/production-orders?open=${r.id}`}>
          <TitleCell mark={<ProductMark type={r.type} />} title={localName(locale, r)} sub={`${r.code} · ${r.dueDate} · ${grouped(r.finished)} / ${grouped(r.quantity)}`} />
        </Link>
      ))}
    </section>
  );
}

/** 过了到期日还没付的应付 */
function OverduePayables() {
  const { t } = useI18n();
  const allowed = useCan()('payment.view');
  const list = useQuery({
    queryKey: ['list', '/finance/payables', 'home'],
    queryFn: () => api<{ items: Row[]; total: number }>('GET', '/finance/payables?status=OVERDUE&pageSize=3'),
    enabled: allowed,
  });
  if (!list.data?.total) return null;
  return (
    <section className="panel panel-pad">
      <Head title={`${t('payables.OVERDUE')} (${list.data.total})`} to="/payables?status=OVERDUE" />
      {list.data.items.map((r) => (
        <Link className="news" key={r.id} to={`/payables?status=OVERDUE&q=${r.code}`}>
          <TitleCell mark title={r.payeeName} sub={`${r.dueDate} · ${grouped(r.owed)} ${r.currencyCode}`} />
        </Link>
      ))}
    </section>
  );
}

/** 等同意的客户退货和扣款 */
function ReturnApprovals() {
  const { t } = useI18n();
  const allowed = useCan()('return.approve');
  const list = useQuery({
    queryKey: ['customer-returns', 'home-pending'],
    queryFn: () => api<{ items: Row[]; total: number }>('GET', '/customer-returns?status=PENDING&pageSize=3'),
    enabled: allowed,
  });
  if (!list.data?.total) return null;
  return (
    <section className="panel panel-pad">
      <Head title={`${t('home.returns')} (${list.data.total})`} to="/customer-returns?status=PENDING" />
      {list.data.items.map((r) => (
        <Link className="news" key={r.id} to={`/customer-returns?open=${r.id}`}>
          <TitleCell mark title={r.customerName} sub={`${r.code} · ${grouped(r.total)} ${r.currencyCode}`} />
        </Link>
      ))}
    </section>
  );
}

/** 订舱、报关、单证和退税里快到期的、卡住的。每行点过去就是筛好的列表 */
function CustomsTodo() {
  const { t } = useI18n();
  const can = useCan();
  const today = localToday();
  const work = useQuery({ queryKey: ['trade-documents', 'home', today], queryFn: () => api<Row>('GET', `/trade-documents/summary?today=${today}`), enabled: can('customs.view') }).data;
  const refunds = useQuery({ queryKey: ['refund-claims', 'home', today], queryFn: () => api<Row>('GET', `/refund-claims/tracking?pageSize=1&today=${today}`), enabled: can('refund.view') }).data?.summary;
  const ready = refunds && refunds.todo - refunds.noInvoice - refunds.noRate;
  const rows = (
    [
      ['cutoff', work?.cutoff, '/bookings?status=SOON'],
      ['declare', work?.declare, '/shipments?status=SHIPPED'],
      ['late', work?.late, '/trade-documents?status=LATE'],
      ['send', work?.send, '/trade-documents?status=SEND'],
      ['lcShip', work?.lcShip, '/letters-of-credit?status=SHIP'],
      ['lcPresent', work?.lcPresent, '/letters-of-credit?status=PRESENT'],
      ['lcPay', work?.lcPay, '/letters-of-credit?status=PAY'],
      ['urgent', refunds?.urgent, '/refund-tracking'],
      ['ready', ready, '/refund-tracking?status=READY'],
      ['noInvoice', refunds?.noInvoice, '/refund-tracking?status=NO_INVOICE'],
      ['noRate', refunds?.noRate, '/refund-tracking?status=NO_RATE'],
    ] as const
  ).filter(([, n]) => n > 0);
  if (rows.length === 0) return null;
  return (
    <section className="panel panel-pad">
      <div className="home-head">
        <h2>{t('home.customs')}</h2>
      </div>
      {rows.map(([key, n, to]) => (
        <Link className="news count" key={key} to={to}>
          <span>{t(`home.customs.${key}`)}</span>
          <b className={`num push${key === 'late' || key === 'urgent' || key === 'declare' ? ' negative' : ''}`}>{n}</b>
        </Link>
      ))}
    </section>
  );
}

/** 仓库等着收的货和等着出的货,最急的在前 */
function WarehouseTodo() {
  const { t } = useI18n();
  const can = useCan();
  const kinds = [
    ...(can('shipment.ship') ? ([{ key: 'deliveries', path: '/deliveries', title: 'delivery.open' }] as const) : []),
    ...(can('shipment.ship') ? ([{ key: 'return-receiving', path: '/return-receiving', title: 'returnReceiving.open' }] as const) : []),
    ...(can('stock.edit') ? ([{ key: 'sample-stock', path: '/sample-stock', title: 'sampleStock.open' }] as const) : []),
    ...(can('purchase.receive') ? ([{ key: 'receiving', path: '/purchase/receiving', title: 'receiving.open' }] as const) : []),
  ];
  const lists = useQueries({
    queries: kinds.map((k) => ({
      queryKey: ['list', k.path, 'home'],
      queryFn: () => api<{ items: Row[]; total: number }>('GET', `${k.path}?pageSize=3`),
    })),
  });
  return kinds.map((k, i) => {
    const data = lists[i]?.data;
    if (!data?.total) return null;
    return (
      <section className="panel panel-pad" key={k.key}>
        <Head title={`${t(k.title)} (${data.total})`} to={`/${k.key}`} />
        {data.items.map((r) => (
          <Link className="news" key={r.id} to={`/${k.key}?open=${r.id}`}>
            <TitleCell mark title={r.customerName ?? r.supplierName} sub={`${r.code} · ${r.needBy ?? r.date ?? r.deliveryDate}`} />
          </Link>
        ))}
      </section>
    );
  });
}

function Drafts() {
  const { t, locale } = useI18n();
  const allowed = useCan()('bom.edit');
  const list = useQuery({
    queryKey: ['boms', 'list', 'home-drafts'],
    queryFn: () => api<{ items: Row[]; total: number }>('GET', '/boms?status=DRAFT&pageSize=3'),
    enabled: allowed,
  });
  if (!list.data?.total) return null;
  return (
    <section className="panel panel-pad">
      <Head title={`${t('home.drafts')} (${list.data.total})`} to="/boms?status=DRAFT" />
      {list.data.items.map((r) => (
        <Link className="news" key={r.id} to={`/boms?open=${r.id}`}>
          <TitleCell
            mark={<ProductMark type={r.product.type} imageId={r.product.imageId} />}
            title={localName(locale, r.product)}
            sub={`${r.product.code} V${r.revision}`}
          />
        </Link>
      ))}
    </section>
  );
}

/** 每种外币只显示最新的一条,并和上一条比较 */
function Rates() {
  const { t } = useI18n();
  const me = useMe().data!;
  const allowed = useCan()(`${RESOURCES['exchange-rates'].permission}.view`);
  const base = me.company.baseCurrencyCode;
  const rates = useQuery({
    queryKey: ['master', 'exchange-rates', 'home', base],
    queryFn: () => api<{ currencyCode: string; date: string; rate: string; previous: string | null }[]>('GET', '/current-rates'),
    enabled: allowed,
  }).data;
  if (!allowed) return null;
  return (
    <section className="panel panel-pad">
      <Head title={t('home.rates')} to="/exchange-rates" />
      {!rates && <Skeleton active />}
      {rates?.length === 0 && <p className="muted">{t('home.ratesEmpty')}</p>}
      {rates?.map(({ currencyCode: code, date, rate, previous }) => {
        const change = previous ? compareDecimal(rate, previous) : 0;
        const days = daysBetween(date, localToday());
        return (
          <Link className="news num" key={code} to={`/exchange-rates?currencyCode=${code}`}>
            <span className="code-chip">{code}</span>
            <span className="news-text">
              <small>{t('home.perUnit', { code, base })}</small>
              {days > STALE_DAYS ? <small className="rate-stale">{t('home.ratesStale', { n: days })}</small> : <small>{date}</small>}
            </span>
            <span className="rate-now">
              <b>
                {change !== 0 && <i aria-hidden>{change > 0 ? '▲' : '▼'}</i>}
                {rate}
              </b>
              {previous && <small>{t('home.previous', { rate: previous })}</small>}
            </span>
          </Link>
        );
      })}
    </section>
  );
}
