import { useEffect, useState } from 'react';
import { ClockCircleOutlined, FileTextOutlined, PlusOutlined, SearchOutlined } from '@ant-design/icons';
import { Button, Input, Result, Segmented, Table } from 'antd';
import { keepPreviousData, useQuery } from '@tanstack/react-query';
import { Link, useNavigate, useSearchParams } from 'react-router';
import { compareDecimal, RECEIVABLE_FILTERS } from '@erp/shared';
import { api, useCan, type Row } from '../api';
import { ExportButton } from '../ExportButton';
import { errorText, useI18n } from '../i18n';
import { EmptyList, grouped, PageHead, TitleCell } from '../ui';
import { CustomerSelect, localToday, SalesStatusTag } from './common';
import { SplitReceipt } from './SplitReceipt';

const PAGE_SIZE = 20;

/** 每张订单应收、已收、还差多少。点一行打开订单的收款页 */
export function ReceivablesPage() {
  const { t } = useI18n();
  const navigate = useNavigate();
  const [params, setParams] = useSearchParams();
  const today = localToday();
  const query = new URLSearchParams([...params, ['pageSize', String(PAGE_SIZE)]]).toString();
  const list = useQuery({
    queryKey: ['sales', 'receivables', query, today],
    queryFn: () => api<{ items: Row[]; total: number; totals: { currencyCode: string; outstanding: string; overdue: string }[] }>('GET', `/sales-receipts?${query}&today=${today}`),
    placeholderData: keepPreviousData,
  });
  const change = (values: Record<string, string | null>) =>
    setParams((previous) => {
      const next = new URLSearchParams(previous);
      next.delete('page');
      for (const [name, value] of Object.entries(values)) {
        if (value) next.set(name, value);
        else next.delete(name);
      }
      return next;
    });
  const [search, setSearch] = useState(params.get('q') ?? '');
  useEffect(() => {
    if (search.trim() === (params.get('q') ?? '')) return;
    const timer = setTimeout(() => change({ q: search.trim() }), 300);
    return () => clearTimeout(timer);
    // 只在输入变化时重新计时
  }, [search]);
  const canReceive = useCan()('order.receipt');
  const [paying, setPaying] = useState(false);
  const status = params.get('status') ?? 'OPEN';
  const owed = (list.data?.totals ?? []).filter((x) => x.outstanding !== '0');
  const late = (list.data?.totals ?? []).filter((x) => x.overdue !== '0');
  const to = (r: Row) => `/orders?open=${r.id}&tab=receipts`;

  return (
    <>
      <PageHead
        title={t('receivables')}
        note={
          list.data && (
            <span className="num">
              {t('ui.total', { n: list.data.total })}
              {owed.length > 0 && ` · ${t('receipt.outstanding')} ${owed.map((x) => `${grouped(x.outstanding)} ${x.currencyCode}`).join(' + ')}`}
              {late.length > 0 && <b className="negative">{` · ${t('receipt.late', { amount: late.map((x) => `${grouped(x.overdue)} ${x.currencyCode}`).join(' + ') })}`}</b>}
            </span>
          )
        }
      >
        {params.get('customerId') && (
          <Button icon={<FileTextOutlined />} href={`/print/statement/${params.get('customerId')}`} target="_blank">
            {t('statement')}
          </Button>
        )}
        <Link to="/receivable-aging">
          <Button icon={<ClockCircleOutlined />}>{t('aging.button')}</Button>
        </Link>
        <ExportButton name="receivables" query={query} />
        {canReceive && (
          <Button type="primary" icon={<PlusOutlined />} onClick={() => setPaying(true)}>
            {t('receipt.new')}
          </Button>
        )}
      </PageHead>
      <div className="panel">
        <div className="panel-tools">
          <Input
            allowClear
            prefix={<SearchOutlined style={{ color: '#a3b0be' }} />}
            placeholder={t('receipt.search')}
            aria-label={t('ui.search')}
            style={{ width: 280 }}
            value={search}
            onChange={(e) => setSearch(e.target.value)}
          />
          <CustomerSelect
            kind="orders"
            allowClear
            aria-label={t('f.customer')}
            placeholder={t('f.customer')}
            style={{ width: 240 }}
            value={params.get('customerId')}
            onChange={(customerId) => change({ customerId })}
          />
          <Segmented
            className="push"
            aria-label={t('ui.status')}
            value={status}
            onChange={(v) => change({ status: v === 'OPEN' ? null : v })}
            options={RECEIVABLE_FILTERS.map((v) => ({ value: v as string, label: t(`receipt.filter.${v}`) }))}
          />
        </div>
        {list.error ? (
          <Result
            status="warning"
            title={t('ui.loadFailed')}
            subTitle={errorText(t, list.error.message)}
            extra={<Button onClick={() => void list.refetch()}>{t('act.retry')}</Button>}
          />
        ) : (
          <Table<Row>
            className="clickable"
            rowKey="id"
            loading={list.isPending || list.isPlaceholderData}
            sticky={{ offsetHeader: 60 }}
            dataSource={list.data?.items}
            scroll={{ x: 'max-content' }}
            onRow={(r) => ({ onClick: () => void navigate(to(r)) })}
            locale={{
              emptyText: list.data && (
                <EmptyList
                  name={t('receivables')}
                  filtered
                  onClear={() => {
                    setSearch('');
                    setParams({ status: 'ALL' });
                  }}
                />
              ),
            }}
            pagination={{
              current: Number(params.get('page') ?? 1),
              pageSize: PAGE_SIZE,
              total: list.data?.total ?? 0,
              showSizeChanger: false,
              hideOnSinglePage: true,
              onChange: (p) => change({ page: String(p) }),
            }}
            columns={[
              {
                title: t('f.customer'),
                render: (_, r) => (
                  <a href={to(r)} onClick={(e) => (e.metaKey || e.ctrlKey ? e.stopPropagation() : e.preventDefault())}>
                    <TitleCell mark title={r.customerName} sub={r.code} />
                  </a>
                ),
              },
              {
                title: t('receipt.dueDate'),
                width: 130,
                render: (_, r) =>
                  r.dueDate ? (
                    <span className="num nowrap">
                      {r.dueDate}
                      {r.overdue !== '0' && <small className="block negative">{t('receipt.late', { amount: grouped(r.overdue) })}</small>}
                    </span>
                  ) : (
                    <small className="muted nowrap">{r.outstanding !== '0' && !r.outstanding.startsWith('-') && t('receipt.notShipped', { date: r.deliveryDate })}</small>
                  ),
              },
              {
                title: t('receipt.payable'),
                align: 'right',
                render: (_, r) => (
                  <span className="num nowrap">
                    {`${grouped(r.payable)} ${r.currencyCode}`}
                    {r.payable !== r.total && <small className="muted block">{t('receipt.ordered', { amount: grouped(r.total) })}</small>}
                  </span>
                ),
              },
              {
                title: t('receipt.received'),
                align: 'right',
                render: (_, r) => (
                  <span className="num nowrap">
                    {grouped(r.received)}
                    {r.lastDate && <small className="muted block">{r.lastDate}</small>}
                    {r.credited !== '0' && <small className="muted block">{t('return.credited', { amount: grouped(r.credited) })}</small>}
                  </span>
                ),
              },
              {
                title: t('receipt.outstanding'),
                align: 'right',
                render: (_, r) =>
                  r.outstanding.startsWith('-') ? (
                    <span className="num nowrap muted">{`${t('receipt.over')} ${grouped(r.outstanding.slice(1))}`}</span>
                  ) : (
                    <b className="num nowrap">{grouped(r.outstanding)}</b>
                  ),
              },
              { title: t('f.owner'), width: 110, dataIndex: 'ownerName' },
              {
                title: t('ui.status'),
                width: 200,
                render: (_, r) => (
                  <span className="tags">
                    <SalesStatusTag status={r.status} />
                    {compareDecimal(r.received, r.deposit) < 0 && <span className="code-chip warn">{t('receipt.depositDue')}</span>}
                    {r.status === 'DONE' && !r.outstanding.startsWith('-') && r.outstanding !== '0' && (
                      <span className="code-chip warn">{t('receipt.doneUnpaid')}</span>
                    )}
                  </span>
                ),
              },
            ]}
          />
        )}
      </div>
      {paying && <SplitReceipt customerId={params.get('customerId')} onClose={() => setPaying(false)} />}
    </>
  );
}
