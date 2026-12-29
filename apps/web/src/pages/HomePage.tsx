import { CheckCircleFilled, ClockCircleOutlined } from '@ant-design/icons';
import { Skeleton } from 'antd';
import { useQueries, useQuery } from '@tanstack/react-query';
import { Link } from 'react-router';
import { RESOURCES, type ResourceKey } from '@erp/shared';
import { api, useCan, useMe, type Row } from '../api';
import { useI18n, type Key } from '../i18n';

const COUNTED: ResourceKey[] = ['customers', 'suppliers', 'products', 'locations', 'bank-accounts'];

export function HomePage() {
  const { t } = useI18n();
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

  return (
    <>
      <div className="page-head">
        <h1>{t('home.hello', { name: me.name })}</h1>
      </div>
      <div className="home-grid">
        <div style={{ display: 'grid', gap: 16 }}>
          {showSteps && (
            <section className="panel panel-pad">
              <h2>{t('home.start')}</h2>
              <span className="muted">{t('home.startText')}</span>
              {!ready ? (
                <Skeleton active style={{ marginTop: 16 }} />
              ) : (
                steps.map((s) => (
                  <div className="step" key={s.key}>
                    {s.done ? (
                      <CheckCircleFilled style={{ color: '#2e7d5b' }} />
                    ) : (
                      <ClockCircleOutlined style={{ color: '#c77d14' }} />
                    )}
                    <span>{t(s.key)}</span>
                    {s.done ? <span className="muted">{t('home.done')}</span> : <Link to={s.to}>{t('home.go')}</Link>}
                  </div>
                ))
              )}
            </section>
          )}
          {counted.length > 0 && (
            <section className="panel panel-pad">
              <h2>{t('home.records')}</h2>
              <div className="counts">
                {counted.map((r) => (
                  <Link to={`/${r}`} key={r}>
                    <b>{total[r] ?? '–'}</b>
                    {t(r)}
                  </Link>
                ))}
              </div>
            </section>
          )}
        </div>
        {canView('exchange-rates') && (
          <section className="panel panel-pad">
            <h2>{t('home.rates')}</h2>
            {rates.data?.items.length === 0 && <span className="muted">{t('ui.empty')}</span>}
            {rates.data?.items.map((r) => (
              <div className="step num" key={r.id}>
                <strong>{r.currencyCode}</strong>
                <span>{`${r.rate} ${r.baseCurrencyCode}`}</span>
                <span className="muted">{r.date}</span>
              </div>
            ))}
          </section>
        )}
      </div>
    </>
  );
}
