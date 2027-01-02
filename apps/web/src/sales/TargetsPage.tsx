import { useState } from 'react';
import { LeftOutlined, RightOutlined } from '@ant-design/icons';
import { Button, DatePicker, InputNumber, Popconfirm, Result, Table } from 'antd';
import { keepPreviousData, useQuery } from '@tanstack/react-query';
import dayjs from 'dayjs';
import { Link, useSearchParams } from 'react-router';
import { salesTargetSchema } from '@erp/shared';
import { api, useCan, type Row } from '../api';
import { useAction } from '../forms';
import { errorText, useI18n } from '../i18n';
import { grouped, PageHead, Person } from '../ui';

export interface Targets {
  month: string;
  baseCurrencyCode: string;
  rows: { id: string; name: string; target: string | null; version: number; count: number; done: string; percent: string | null }[];
  target: string;
  done: string;
  percent: string | null;
}

export const useTargets = (month: string, enabled = true) =>
  useQuery({
    queryKey: ['sales', 'targets', month],
    queryFn: () => api<Targets>('GET', `/sales-targets?month=${month}`),
    placeholderData: keepPreviousData,
    enabled,
  });

/** 完成了百分之几。超过 100% 时填满,换成绿色 */
export function TargetBar({ percent }: { percent: string | null }) {
  const { t } = useI18n();
  if (percent === null) return <span className="muted">{t('target.none')}</span>;
  const reached = Number(percent) >= 100;
  return (
    <span className={`target-bar${reached ? ' reached' : ''}`}>
      <span className="bar-track">
        <i style={{ width: `${Math.min(100, Number(percent))}%` }} />
      </span>
      <b className="num">{percent}%</b>
    </span>
  );
}

/** 每个业务员的月目标和已经生效的订单。有 sales.target 权限的人直接在表里改 */
export function TargetsPage() {
  const { t } = useI18n();
  const canSet = useCan()('sales.target');
  const act = useAction();
  const [params, setParams] = useSearchParams();
  const month = params.get('month') ?? dayjs().format('YYYY-MM');
  const targets = useTargets(month);
  const previous = dayjs(`${month}-01`).subtract(1, 'month').format('YYYY-MM');
  const go = (m: string) => setParams({ month: m });
  const data = targets.data;
  const base = data?.baseCurrencyCode ?? '';

  /** 只填还没设的人 */
  const copyLast = () =>
    act(async () => {
      const last = await api<Targets>('GET', `/sales-targets?month=${previous}`);
      for (const r of data!.rows) {
        const amount = last.rows.find((x) => x.id === r.id)?.target;
        if (r.target === null && amount) await api('PATCH', `/sales-targets/${month}/${r.id}`, { amount, version: r.version });
      }
    });

  return (
    <>
      <PageHead title={t('sales-targets')} note={<span className="hide-small">{t('target.note', { base })}</span>}>
        <Link to={`/sales-commission?month=${month}`}>
          <Button>{t('sales-commission')}</Button>
        </Link>
        {canSet && data?.rows.some((r) => r.target === null) && (
          <Popconfirm title={t('target.copyTitle', { month: previous })} onConfirm={copyLast}>
            <Button>{t('target.copy')}</Button>
          </Popconfirm>
        )}
      </PageHead>
      <div className="panel">
        <div className="panel-tools">
          <span className="tags">
            <Button icon={<LeftOutlined />} aria-label={t('target.previous')} onClick={() => go(previous)} />
            <DatePicker picker="month" allowClear={false} aria-label={t('target.month')} value={dayjs(`${month}-01`)} onChange={(d) => d && go(d.format('YYYY-MM'))} />
            <Button icon={<RightOutlined />} aria-label={t('target.next')} onClick={() => go(dayjs(`${month}-01`).add(1, 'month').format('YYYY-MM'))} />
          </span>
        </div>
        {targets.error ? (
          <Result status="warning" title={errorText(t, targets.error.message)} />
        ) : (
          <Table<Targets['rows'][number]>
            rowKey="id"
            loading={targets.isPending || targets.isPlaceholderData}
            pagination={false}
            scroll={{ x: 'max-content' }}
            dataSource={data?.rows}
            columns={[
              { title: t('f.owner'), render: (_, r) => <Person name={r.name} /> },
              {
                title: `${t('target.amount')} (${base})`,
                width: 260,
                align: 'right',
                render: (_, r) =>
                  canSet ? <Amount key={`${month}-${r.version}`} month={month} row={r} /> : <span className="num">{r.target === null ? '–' : grouped(r.target)}</span>,
              },
              { title: `${t('target.done')} (${base})`, width: 170, align: 'right', render: (_, r) => <span className="num">{grouped(r.done)}</span> },
              { title: t('sales.stat.count'), width: 100, align: 'right', render: (_, r) => <span className="num">{r.count}</span> },
              { title: t('target.progress'), width: 280, render: (_, r) => <TargetBar percent={r.percent} /> },
            ]}
            summary={() =>
              data && data.rows.length > 1 && (
                <Table.Summary.Row className="sum-row">
                  <Table.Summary.Cell index={0}>{t('target.sum')}</Table.Summary.Cell>
                  <Table.Summary.Cell index={1} align="right"><span className="num">{grouped(data.target)}</span></Table.Summary.Cell>
                  <Table.Summary.Cell index={2} align="right"><span className="num">{grouped(data.done)}</span></Table.Summary.Cell>
                  <Table.Summary.Cell index={3} align="right"><span className="num">{data.rows.reduce((n, r) => n + r.count, 0)}</span></Table.Summary.Cell>
                  <Table.Summary.Cell index={4}><TargetBar percent={data.percent} /></Table.Summary.Cell>
                </Table.Summary.Row>
              )
            }
          />
        )}
      </div>
    </>
  );
}

function Amount({ month, row }: { month: string; row: Row }) {
  const { t } = useI18n();
  const act = useAction();
  const [value, setValue] = useState<string | null>(row.target);
  const checked = salesTargetSchema.safeParse({ amount: value });
  const changed = (value ?? '') !== (row.target ?? '');
  const save = () => checked.success && act(() => api('PATCH', `/sales-targets/${month}/${row.id}`, { amount: checked.data.amount, version: row.version }));
  return (
    <span className="tags target-amount">
      {changed && (
        <Button type="primary" disabled={!checked.success} onClick={save}>
          {t('act.save')}
        </Button>
      )}
      <InputNumber
        stringMode
        controls={false}
        aria-label={`${t('target.amount')} ${row.name}`}
        status={checked.success ? undefined : 'error'}
        style={{ width: 150 }}
        value={value}
        formatter={(v) => grouped(String(v ?? ''))}
        parser={(v) => (v ?? '').replaceAll(',', '')}
        onChange={(v) => setValue(v === null ? null : String(v))}
        onPressEnter={() => void (changed && save())}
      />
    </span>
  );
}
