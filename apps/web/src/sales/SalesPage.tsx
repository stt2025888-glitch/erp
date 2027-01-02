import { useEffect, useMemo, useState } from 'react';
import { PlusOutlined, SearchOutlined } from '@ant-design/icons';
import dayjs from 'dayjs';
import { Button, DatePicker, Input, Result, Select, Table } from 'antd';
import { keepPreviousData, useQuery } from '@tanstack/react-query';
import { Link, useSearchParams } from 'react-router';
import { SALES_PERMISSION, SALES_STATUSES, type SalesKind } from '@erp/shared';
import { api, useCan, type Row } from '../api';
import { ExportButton } from '../ExportButton';
import { errorText, useI18n, type Key } from '../i18n';
import { EmptyList, grouped, PageHead, TitleCell } from '../ui';
import { CustomerSelect, localToday, SalesStatusTag } from './common';
import { SalesDrawer } from './SalesDrawer';

const PAGE_SIZE = 20;

/** 报价单和销售订单共用的列表。搜索条件和打开的单据都记在网址里 */
export function SalesPage({ kind }: { kind: SalesKind }) {
  const { t } = useI18n();
  const can = useCan();
  const canEdit = can(`${SALES_PERMISSION[kind]}.edit`);
  const [params, setParams] = useSearchParams();
  const query = useMemo(() => {
    const q = new URLSearchParams(params);
    q.delete('open');
    q.delete('tab');
    if (['DUE', 'CHASE', 'RATE'].includes(q.get('status') ?? '')) q.set('today', localToday());
    q.set('pageSize', String(PAGE_SIZE));
    return q.toString();
  }, [params]);
  const list = useQuery({
    queryKey: ['sales', kind, 'list', query],
    queryFn: () => api<{ items: Row[]; total: number }>('GET', `/sales/${kind}?${query}`),
    placeholderData: keepPreviousData,
  });
  const change = (values: Record<string, string | null>, resetPage = true) =>
    setParams((previous) => {
      const next = new URLSearchParams(previous);
      if (resetPage) next.delete('page');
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

  const open = params.get('open');
  const filtered = ['q', 'status', 'customerId', 'from', 'to'].some((name) => params.get(name));
  const until = kind === 'quotations' ? 'validUntil' : 'deliveryDate';
  const today = localToday();

  return (
    <>
      <PageHead title={t(kind)} note={list.data && t('ui.total', { n: list.data.total })}>
        {kind === 'orders' && can('stock.view') && (
          <Link to="/order-tracking">
            <Button>{t('order-tracking')}</Button>
          </Link>
        )}
        <ExportButton name={kind} query={query} />
        {canEdit && (
          <Button type="primary" icon={<PlusOutlined />} onClick={() => change({ open: 'new' }, false)}>
            {t(`sales.new.${kind}`)}
          </Button>
        )}
      </PageHead>
      <div className="panel">
        <div className="panel-tools">
          <Input
            allowClear
            prefix={<SearchOutlined style={{ color: '#a3b0be' }} />}
            placeholder={t('sales.search')}
            aria-label={t('ui.search')}
            style={{ width: 280 }}
            value={search}
            onChange={(e) => setSearch(e.target.value)}
          />
          <CustomerSelect
            kind={kind}
            allowClear
            aria-label={t('f.customer')}
            placeholder={t('f.customer')}
            style={{ width: 240 }}
            value={params.get('customerId')}
            onChange={(customerId) => change({ customerId })}
          />
          <DatePicker.RangePicker
            className="range"
            style={{ width: 250 }}
            allowEmpty={[true, true]}
            value={[params.get('from'), params.get('to')].map((d) => (d ? dayjs(d) : null)) as [dayjs.Dayjs | null, dayjs.Dayjs | null]}
            onChange={(v) => change({ from: v?.[0]?.format('YYYY-MM-DD') ?? null, to: v?.[1]?.format('YYYY-MM-DD') ?? null })}
          />
          <Select
            className="push"
            aria-label={t('ui.status')}
            style={{ minWidth: 160 }}
            value={params.get('status') ?? ''}
            onChange={(status) => change({ status })}
            options={[
              { value: '', label: t('sales.notVoid') },
              { value: 'DUE', label: t(`sales.due.${kind}`) },
              ...(kind === 'orders'
                ? [{ value: 'SHIPPED', label: t('sales.status.SHIPPED') }, { value: 'CONFIRMED', label: t('sales.status.CONFIRMED') }]
                : [{ value: 'CHASE', label: t('chase.title') }, { value: 'RATE', label: t('rateDrop.title') }, { value: 'LOST', label: t('loss.mark') }]),
              ...SALES_STATUSES.filter((s) => s !== 'DONE' || kind === 'orders').map((s) => ({
                value: s,
                label: t(`sales.status.${s}`),
              })),
              { value: 'all', label: t('ui.all') },
            ]}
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
            onRow={(row) => ({ onClick: () => change({ open: row.id }, false) })}
            locale={{
              emptyText: list.data && (
                <EmptyList
                  name={t(`sales.kind.${kind}`)}
                  filtered={filtered}
                  onNew={canEdit ? () => change({ open: 'new' }, false) : undefined}
                  onClear={() => {
                    setSearch('');
                    setParams({});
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
              onChange: (p) => change({ page: p === 1 ? null : String(p) }, false),
            }}
            columns={[
              {
                title: t('f.customer'),
                render: (_, r) => (
                  <a
                    href={`?open=${r.id}`}
                    onClick={(e) => {
                      if (e.metaKey || e.ctrlKey) return e.stopPropagation();
                      e.preventDefault();
                    }}
                  >
                    <TitleCell mark title={r.customerName} sub={r.code + (r.revision > 1 ? ` · V${r.revision}` : '')} />
                  </a>
                ),
              },
              { title: t('f.date'), width: 120, render: (_, r) => <span className="num nowrap">{r.date}</span> },
              {
                title: t('f.total'),
                width: 170,
                align: 'right',
                render: (_, r) => (
                  <span className="num nowrap">
                    <b>{grouped(r.total)}</b> {r.currencyCode}
                  </span>
                ),
              },
              {
                title: t(`f.${until}`),
                width: 130,
                render: (_, r) => <span className="num nowrap">{r[until]}</span>,
              },
              { title: t('f.owner'), width: 120, dataIndex: 'ownerName' },
              {
                title: t('ui.status'),
                width: 210,
                render: (_, r) => (
                  <span className="tags">
                    <SalesStatusTag status={r.status} />
                    {r.lossReason && <span className="code-chip">{`${t('loss.mark')} · ${t(`loss.${r.lossReason}` as Key)}`}</span>}
                    {r.changePending && <span className="code-chip warn">{t('sales.changePending')}</span>}
                    {r.orderCount > 0 && <span className="code-chip">{t('sales.ordered', { n: r.orderCount })}</span>}
                    {kind === 'quotations' && r.status === 'EFFECTIVE' && r.orderCount === 0 && !r.lossReason && r.validUntil < today && (
                      <span className="code-chip">{t('sales.expired')}</span>
                    )}
                    {r.allShipped && <span className="code-chip kind-in">{t('sales.allShipped')}</span>}
                    {kind === 'orders' && r.status === 'EFFECTIVE' && !r.allShipped && r.nextDelivery && r.nextDelivery < today && (
                      <span className="code-chip warn">{t('sales.late')}</span>
                    )}
                  </span>
                ),
              },
            ]}
          />
        )}
      </div>
      {open && (
        <SalesDrawer
          key={open}
          kind={kind}
          id={open === 'new' ? null : open}
          tab={params.get('tab') ?? undefined}
          canEdit={canEdit}
          onOpen={(id) => change({ open: id, tab: null }, false)}
          onClose={() => change({ open: null, tab: null }, false)}
        />
      )}
    </>
  );
}
