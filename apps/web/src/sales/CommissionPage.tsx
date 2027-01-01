import { useState } from 'react';
import { LeftOutlined, RightOutlined } from '@ant-design/icons';
import { Button, DatePicker, InputNumber, Result, Table } from 'antd';
import { keepPreviousData, useQuery } from '@tanstack/react-query';
import dayjs from 'dayjs';
import { Link, useSearchParams } from 'react-router';
import { commissionRateSchema } from '@erp/shared';
import { api, type Row } from '../api';
import { useAction } from '../forms';
import { errorText, useI18n } from '../i18n';
import { grouped, PageHead, Person, TitleCell } from '../ui';

/** 每个业务员当月的提成。有 sales.commission 权限的人看全部、改比例,其他人只看到自己的 */
export function CommissionPage() {
  const { t } = useI18n();
  const [params, setParams] = useSearchParams();
  const month = params.get('month') ?? dayjs().format('YYYY-MM');
  const list = useQuery({ queryKey: ['sales', 'commission', month], queryFn: () => api('GET', `/sales-commission?month=${month}`), placeholderData: keepPreviousData });
  const data = list.data;
  const base = data?.baseCurrencyCode ?? '';
  const go = (step: number) => setParams({ month: dayjs(`${month}-01`).add(step, 'month').format('YYYY-MM') });
  const money = (v: string) => `${v.startsWith('-') ? '−' : ''}${grouped(v.replace('-', ''))}`;
  return (
    <>
      <PageHead title={t('sales-commission')} note={<span className="hide-small">{t('commission.note', { base })}</span>} />
      <div className="panel">
        <div className="panel-tools">
          <span className="tags">
            <Button icon={<LeftOutlined />} aria-label={t('target.previous')} onClick={() => go(-1)} />
            <DatePicker picker="month" allowClear={false} aria-label={t('target.month')} value={dayjs(`${month}-01`)} onChange={(d) => d && setParams({ month: d.format('YYYY-MM') })} />
            <Button icon={<RightOutlined />} aria-label={t('target.next')} onClick={() => go(1)} />
          </span>
          {data?.canSet && <span className="muted">{t('commission.hint', { month })}</span>}
        </div>
        {list.error ? (
          <Result status="warning" title={errorText(t, list.error.message)} />
        ) : (
          <Table<Row>
            rowKey="id"
            loading={list.isPending || list.isPlaceholderData}
            pagination={false}
            scroll={{ x: 'max-content' }}
            dataSource={data?.rows}
            expandable={{
              rowExpandable: (r) => r.items.length > 0,
              expandedRowRender: (r) => (
                <Table<Row>
                  size="small"
                  rowKey="id"
                  pagination={false}
                  dataSource={r.items}
                  columns={[
                    { title: t('receipt.date'), width: 130, render: (_, x) => <span className="num">{x.date}</span> },
                    { title: t('orders'), render: (_, x) => <Link to={`/orders?open=${x.documentId}&tab=receipts`}><TitleCell title={x.customerName} sub={x.code} /></Link> },
                    { title: `${t('f.amount')} (${base})`, align: 'right', render: (_, x) => <span className={`num${x.amount.startsWith('-') ? ' negative' : ''}`}>{money(x.amount)}</span> },
                  ]}
                />
              ),
            }}
            columns={[
              { title: t('f.owner'), render: (_, r) => <Person name={r.name} /> },
              { title: `${t('commission.received')} (${base})`, align: 'right', render: (_, r) => <span className="num">{money(r.received)}</span> },
              {
                title: t('commission.percent'),
                width: 260,
                align: 'right',
                render: (_, r) =>
                  data!.canSet ? <Rate key={`${month}-${r.version}-${r.percent}`} month={month} row={r} /> : <span className="num">{r.percent ?? '–'}</span>,
              },
              { title: `${t('commission.amount')} (${base})`, align: 'right', render: (_, r) => (r.commission === null ? <span className="muted">{t('commission.unset')}</span> : <b className="num">{money(r.commission)}</b>) },
            ]}
            summary={() =>
              data && data.rows.length > 1 && (
                <Table.Summary.Row className="sum-row">
                  <Table.Summary.Cell index={0} />
                  <Table.Summary.Cell index={1}>{t('target.sum')}</Table.Summary.Cell>
                  <Table.Summary.Cell index={2} align="right"><span className="num">{money(data.received)}</span></Table.Summary.Cell>
                  <Table.Summary.Cell index={3} />
                  <Table.Summary.Cell index={4} align="right"><b className="num">{money(data.commission)}</b></Table.Summary.Cell>
                </Table.Summary.Row>
              )
            }
          />
        )}
      </div>
    </>
  );
}

function Rate({ month, row }: { month: string; row: Row }) {
  const { t } = useI18n();
  const act = useAction();
  const [value, setValue] = useState<string | null>(row.percent);
  const checked = commissionRateSchema.safeParse({ percent: value });
  const changed = (value ?? '') !== (row.percent ?? '');
  const save = () => checked.success && act(() => api('PATCH', `/sales-commission/${month}/${row.id}`, { percent: checked.data.percent, version: row.version }));
  return (
    <>
      <span className="tags target-amount">
        {changed && (
          <Button type="primary" disabled={!checked.success} onClick={save}>
            {t('act.save')}
          </Button>
        )}
        <InputNumber
          stringMode
          controls={false}
          aria-label={`${t('commission.percent')} ${row.name}`}
          status={checked.success || !changed ? undefined : 'error'}
          style={{ width: 110 }}
          value={value}
          onChange={(v) => setValue(v === null ? null : String(v))}
          onPressEnter={() => void (changed && save())}
        />
      </span>
      {row.since && !changed && <small className="muted block">{t('commission.since', { month: row.since })}</small>}
    </>
  );
}
