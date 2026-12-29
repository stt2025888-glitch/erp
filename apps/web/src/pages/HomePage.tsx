import {
  BankOutlined,
  CheckOutlined,
  EnvironmentOutlined,
  InboxOutlined,
  PlusOutlined,
  ShopOutlined,
  TeamOutlined,
} from '@ant-design/icons';
import { Progress, Skeleton } from 'antd';
import { useQueries, useQuery } from '@tanstack/react-query';
import { Link } from 'react-router';
import { RESOURCES, type ResourceKey } from '@erp/shared';
import { api, useCan, useMe, type Row } from '../api';
import { useI18n, type Key } from '../i18n';
import { RouteLines } from '../ui';

const ICONS: Partial<Record<ResourceKey, React.ReactNode>> = {
  customers: <TeamOutlined />,
  suppliers: <ShopOutlined />,
  products: <InboxOutlined />,
  locations: <EnvironmentOutlined />,
  'bank-accounts': <BankOutlined />,
};
const COUNTED = Object.keys(ICONS) as ResourceKey[];

export function HomePage() {
  const { t, locale } = useI18n();
  const me = useMe().data!;
  const can = useCan();
  const canView = (r: ResourceKey) => can(`${RESOURCES[r].permission}.view`);
  const counted = COUNTED.filter(canView);

  const counts = useQueries({
    queries: counted.map((r) => ({
      queryKey: ['master', r, 'count'],
      queryFn: () => api<{ total: number }>('GET', `/master/${r}?pageSize=1`),
    })),
  });
  const total = Object.fromEntries(counted.map((r, i) => [r, counts[i]?.data?.total])) as Partial<
    Record<ResourceKey, number>
  >;
  const rates = useQuery({
    queryKey: ['master', 'exchange-rates', 'recent', me.company.baseCurrencyCode],
    queryFn: () =>
      api<{ items: Row[] }>(
        'GET',
        `/master/exchange-rates?pageSize=6&baseCurrencyCode=${me.company.baseCurrencyCode}`,
      ),
    enabled: canView('exchange-rates'),
  });
  // 准备清单只给老板看,其他人不负责这些设置
  const company = useQuery({ queryKey: ['company'], queryFn: () => api('GET', '/company'), enabled: me.isBoss });
  const users = useQuery({ queryKey: ['users'], queryFn: () => api<Row[]>('GET', '/users'), enabled: me.isBoss });
  const ownLocations = useQuery({
    queryKey: ['lookups', 'own-locations'],
    queryFn: async () => {
      const { items } = await api<{ items: Row[] }>('GET', '/master/warehouses?pageSize=100');
      return items.some((w) => w.type === 'OWN' && w._count.locations > 0);
    },
    enabled: me.isBoss,
  });

  const ready = Boolean(company.data && users.data && rates.data && ownLocations.data !== undefined);
  const steps: { key: Key; to: string; done: boolean }[] = [
    { key: 'home.step.company', to: '/company', done: Boolean(company.data?.nameEn && company.data.addressEn) },
    { key: 'home.step.bank', to: '/bank-accounts', done: (total['bank-accounts'] ?? 0) > 0 },
    { key: 'home.step.rates', to: '/exchange-rates', done: (rates.data?.items.length ?? 0) > 0 },
    { key: 'home.step.users', to: '/users', done: (users.data?.length ?? 0) > 1 },
    { key: 'home.step.locations', to: '/warehouses', done: ownLocations.data ?? false },
    { key: 'home.step.products', to: '/products', done: (total.products ?? 0) > 0 },
  ];
  const showSteps = me.isBoss && (!ready || steps.some((s) => !s.done));

  const shortcuts = [
    { key: 'customers', permission: 'customer.edit' },
    { key: 'products', permission: 'product.edit' },
    { key: 'boms', permission: 'bom.edit' },
  ] as const;
  const finished = steps.filter((x) => x.done).length;

  return (
    <>
      <section className="hero">
        <RouteLines />
        <div>
          <h1>{t('home.hello', { name: me.name })}</h1>
          <p>{new Intl.DateTimeFormat(locale === 'zh' ? 'zh-CN' : 'en-GB', { dateStyle: 'full' }).format(new Date())}</p>
        </div>
        <div className="hero-actions">
          {shortcuts
            .filter((s) => can(s.permission))
            .map((s) => (
              <Link key={s.key} to={`/${s.key}?open=new`}>
                <PlusOutlined /> {t('home.new', { name: t(s.key) })}
              </Link>
            ))}
        </div>
      </section>
      {counted.length > 0 && (
        <div className="counts">
          {counted.map((r, i) => (
            <Link to={`/${r}`} key={r}>
              <span className={`icon tone-${i}`}>{ICONS[r]}</span>
              <span>
                <b>{total[r] ?? '–'}</b>
                {t(r)}
              </span>
            </Link>
          ))}
        </div>
      )}
      <div className="home-grid">
        {showSteps && (
          <section className="panel panel-pad">
            <h2>{t('home.start')}</h2>
            <span className="muted">{t('home.startText')}</span>
            {!ready ? (
              <Skeleton active style={{ marginTop: 16 }} />
            ) : (
              <>
                <Progress
                  percent={(finished / steps.length) * 100}
                  format={() => t('home.progress', { done: finished, total: steps.length })}
                  style={{ margin: '14px 0' }}
                />
                {steps.map((s, i) => (
                  <div className={`step${s.done ? ' done' : ''}`} key={s.key}>
                    <span className="tick">{s.done ? <CheckOutlined /> : i + 1}</span>
                    <span>{t(s.key)}</span>
                    {s.done ? <span className="muted">{t('home.done')}</span> : <Link to={s.to}>{t('home.go')}</Link>}
                  </div>
                ))}
              </>
            )}
          </section>
        )}
        {canView('exchange-rates') && (
          <section className="panel panel-pad">
            <h2 style={{ marginBottom: 14 }}>{t('home.rates')}</h2>
            {rates.data?.items.length === 0 && <span className="muted">{t('ui.empty')}</span>}
            {rates.data?.items.map((r) => (
              <div className="quote num" key={r.id}>
                <span className="code-chip">{r.currencyCode}</span>
                <span>
                  <small className="muted">{t('home.perUnit', { code: r.currencyCode, base: r.baseCurrencyCode })}</small>
                  <br />
                  <small className="muted">{r.date}</small>
                </span>
                <b>{r.rate}</b>
              </div>
            ))}
          </section>
        )}
      </div>
    </>
  );
}
