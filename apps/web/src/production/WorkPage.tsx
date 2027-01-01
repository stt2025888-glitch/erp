import { Result, Segmented, Skeleton, Table } from 'antd';
import { useQuery } from '@tanstack/react-query';
import dayjs from 'dayjs';
import { useSearchParams } from 'react-router';
import { api, type Row } from '../api';
import { DateRange } from '../finance/common';
import { errorText, useI18n } from '../i18n';
import { Quantity } from '../stock/common';
import { PageHead, Person } from '../ui';

/** 报工汇总:每个人、每道工序做了多少,用了多少工时 */
export function WorkPage() {
  const { t } = useI18n();
  const [params, setParams] = useSearchParams();
  const from = params.get('from') ?? dayjs().startOf('month').format('YYYY-MM-DD');
  const to = params.get('to') ?? dayjs().endOf('month').format('YYYY-MM-DD');
  const byOperation = params.get('by') === 'operation';
  const change = (values: Record<string, string | null>) =>
    setParams(
      (old) => {
        const next = new URLSearchParams(old);
        for (const [k, v] of Object.entries(values)) v ? next.set(k, v) : next.delete(k);
        return next;
      },
      { replace: true },
    );
  const found = useQuery({ queryKey: ['production', 'work', from, to], queryFn: () => api('GET', `/production/work?from=${from}&to=${to}`), staleTime: 0 });
  const rows = (byOperation ? found.data?.operations : found.data?.workers) as Row[] | undefined;
  const shown = new URLSearchParams({ from, to });
  return (
    <>
      <PageHead title={t('production-work')}>
        <Segmented
          value={byOperation ? 'operation' : 'worker'}
          onChange={(v) => change({ by: v === 'operation' ? v : null })}
          options={[
            { value: 'worker', label: t('work.worker') },
            { value: 'operation', label: t('work.operation') },
          ]}
        />
      </PageHead>
      {found.error ? (
        <Result status="warning" title={errorText(t, found.error.message)} />
      ) : (
        <div className="panel">
          <div className="panel-tools">
            <DateRange params={shown} change={change} />
          </div>
          {!rows ? (
            <Skeleton active className="panel-pad" />
          ) : (
            <Table<Row>
              size="small"
              rowKey="name"
              pagination={false}
              dataSource={rows}
              locale={{ emptyText: t('work.none') }}
              scroll={{ x: 'max-content' }}
              columns={[
                { title: t(byOperation ? 'f.operationName' : 'f.worker'), render: (_, r) => (byOperation ? <b>{r.name}</b> : r.name ? <Person name={r.name} /> : <span className="muted">{t('work.noName')}</span>) },
                { title: t('work.reports'), align: 'right', dataIndex: 'reports' },
                { title: t('f.goodQuantity'), align: 'right', render: (_, r) => <Quantity value={r.quantity} strong /> },
                { title: t('f.scrapQuantity'), align: 'right', render: (_, r) => <Quantity value={r.scrap} /> },
                { title: t('work.scrapRate'), align: 'right', render: (_, r) => <span className={`num${Number(r.scrapRate) >= 5 ? ' negative' : ''}`}>{`${r.scrapRate}%`}</span> },
                { title: t('f.hours'), align: 'right', render: (_, r) => r.hours && <Quantity value={r.hours} /> },
                { title: t('work.standard'), align: 'right', render: (_, r) => r.standard && <Quantity value={r.standard} /> },
                { title: t('work.rate'), align: 'right', render: (_, r) => r.efficiency && <b className="num">{`${r.efficiency}%`}</b> },
              ]}
            />
          )}
          <p className="muted plan-hint">{t('work.hint')}</p>
        </div>
      )}
    </>
  );
}
