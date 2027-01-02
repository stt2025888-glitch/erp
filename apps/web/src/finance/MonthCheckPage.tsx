import { useState } from 'react';
import { CheckCircleFilled, LockOutlined } from '@ant-design/icons';
import { Alert, Button, DatePicker, Result, Skeleton } from 'antd';
import { useQuery } from '@tanstack/react-query';
import dayjs from 'dayjs';
import { Link, useSearchParams } from 'react-router';
import { api, type Row } from '../api';
import { errorText, useI18n, type Key } from '../i18n';
import { localToday } from '../sales/common';
import { PageHead } from '../ui';
import { PeriodModal } from './PaymentsPage';

/** 每一项去哪里处理,单号点开去哪里 */
const LINKS: Record<string, { to: string; one: (id: string) => string }> = {
  shipments: { to: '/shipments?status=READY', one: (id) => `/shipments?open=${id}` },
  shipmentCosts: { to: '/expenses', one: (id) => `/expenses?open=new&shipmentId=${id}` },
  processing: { to: '/production-orders', one: (id) => `/production-orders?open=${id}` },
  production: { to: '/production-orders', one: (id) => `/production-orders?open=${id}` },
  batches: { to: '/stock', one: (id) => `/stock?open=${id}` },
  costs: { to: '/stock', one: (id) => `/stock?open=${id}` },
  bank: { to: '/bank-reconcile', one: (id) => `/bank-reconcile?accountId=${id}` },
  requests: { to: '/payment-requests?status=APPROVED', one: (id) => `/payment-requests?open=${id}` },
  wages: { to: '/wages', one: (id) => `/production-orders?open=${id}` },
  rates: { to: '/exchange-rates', one: () => '/exchange-rates?open=new' },
};

/** 月结检查:锁账以前看看还有什么没做完 */
export function MonthCheckPage() {
  const { t } = useI18n();
  const [params, setParams] = useSearchParams();
  const [locking, setLocking] = useState(false);
  // 月初先看上个月
  const month = params.get('month') ?? dayjs().subtract(dayjs().date() <= 20 ? 1 : 0, 'month').format('YYYY-MM');
  const found = useQuery({ queryKey: ['finance', 'month-check', month], queryFn: () => api('GET', `/finance/month-check?month=${month}`), staleTime: 0 });
  const data = found.data;
  const open = (data?.items ?? []).filter((i: Row) => i.count > 0) as Row[];
  const done = (data?.items ?? []).filter((i: Row) => i.count === 0) as Row[];
  const locked = data?.lockedThrough && data.lockedThrough >= data.lastDay;
  return (
    <>
      <PageHead title={t('month-check')} note={t('month.note')}>
        <DatePicker picker="month" allowClear={false} aria-label={t('target.month')} value={dayjs(`${month}-01`)} onChange={(d) => d && setParams({ month: d.format('YYYY-MM') }, { replace: true })} />
        <Button type="primary" icon={<LockOutlined />} disabled={!data || locked || data.lastDay >= localToday()} title={data && data.lastDay >= localToday() ? t('month.notOver') : undefined} onClick={() => setLocking(true)}>
          {t('month.lock', { date: data?.lastDay ?? '' })}
        </Button>
      </PageHead>
      {found.error ? (
        <Result status="warning" title={errorText(t, found.error.message)} />
      ) : !data ? (
        <Skeleton active />
      ) : (
        <>
          {locked ? (
            <Alert type="success" showIcon style={{ marginBottom: 16 }} title={t('month.locked', { date: data.lockedThrough })} />
          ) : (
            open.length === 0 && <Alert type="success" showIcon style={{ marginBottom: 16 }} title={t('month.ready')} />
          )}
          <div className="panel month-check">
            {open.map((i) => (
              <div key={i.key}>
                <b className="count num">{i.count}</b>
                <span className="what">
                  <b>{t(`month.${i.key}` as Key)}</b>
                  <small>{t(`month.${i.key}.why` as Key)}</small>
                  <span className="tags">
                    {i.samples.map((s: Row) => (
                      <Link key={s.id + s.code} className="code-chip" to={LINKS[i.key]!.one(s.id)}>
                        {s.code}
                      </Link>
                    ))}
                    {i.count > i.samples.length && <span className="muted">{t('month.more', { n: i.count - i.samples.length })}</span>}
                  </span>
                </span>
                <Link to={LINKS[i.key]!.to}>{t('month.go')}</Link>
              </div>
            ))}
            {done.map((i) => (
              <div key={i.key} className="ok">
                <CheckCircleFilled className="count" />
                <span className="what">{t(`month.${i.key}` as Key)}</span>
                <span className="muted">{t('month.none')}</span>
              </div>
            ))}
          </div>
        </>
      )}
      {locking && <PeriodModal suggest={data!.lastDay} onClose={() => setLocking(false)} />}
    </>
  );
}
