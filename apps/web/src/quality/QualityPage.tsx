import { useEffect, useMemo, useState } from 'react';
import { PlusOutlined, SearchOutlined } from '@ant-design/icons';
import { Button, Grid, Input, Pagination, Result, Select, Table } from 'antd';
import { keepPreviousData, useQueries, useQuery } from '@tanstack/react-query';
import { useSearchParams } from 'react-router';
import { CAUSE_TYPES, SEVERITIES } from '@erp/shared';
import { api, useCan, useLookups, type Row } from '../api';
import { errorText, localName, useI18n, type Key } from '../i18n';
import { EmptyList, PageHead, Person, TitleCell } from '../ui';
import { CustomerSelect, DueDate, localToday, ProductSelect, QualityStatusTag, SeverityTag, SolverSelect } from './common';
import { NewCase, QualityDrawer } from './QualityDrawer';

const PAGE_SIZE = 20;
const FILTERS = ['q', 'status', 'customerId', 'productId', 'orderId', 'defectTypeId', 'assigneeId', 'severity', 'causeType', 'from', 'to'];

/** 列表上方的分类。'' 是全部(不含作废) */
const TABS = ['', 'TODO', 'OPEN', 'PROCESSING', 'REVIEW', 'OVERDUE', 'CLOSED', 'VOID'] as const;
const tabName = (tab: string) => (tab === '' ? 'ui.all' : tab in { TODO: 1, OVERDUE: 1, UNFINISHED: 1 } ? `quality.filter.${tab}` : `quality.status.${tab}`) as Key;

/** 质量反馈列表。搜索条件和打开的反馈都记在网址里 */
export function QualityPage() {
  const { t, locale } = useI18n();
  const canEdit = useCan()('quality.edit');
  const defectTypes = useLookups().data?.defectTypes ?? [];
  const [params, setParams] = useSearchParams();
  const today = localToday();
  const open = params.get('open');
  const query = useMemo(() => {
    const q = new URLSearchParams();
    for (const name of [...FILTERS, 'page']) if (params.get(name) && !(open === 'new' && name === 'orderId')) q.set(name, params.get(name)!);
    q.set('pageSize', String(PAGE_SIZE));
    q.set('today', today);
    return q.toString();
  }, [params, today, open]);
  const list = useQuery({
    queryKey: ['quality', 'list', query],
    queryFn: () => api<{ items: Row[]; total: number }>('GET', `/quality/cases?${query}`),
    placeholderData: keepPreviousData,
  });
  const status = params.get('status') ?? '';
  // 从汇总页点“未结案”进来时,多显示一个分类
  const tabs: string[] = (TABS as readonly string[]).includes(status) || status === 'all' ? [...TABS] : [...TABS, status];
  const counts = useQueries({
    queries: tabs.map((tab) => {
      const q = new URLSearchParams(query);
      q.delete('page');
      q.delete('status');
      if (tab) q.set('status', tab);
      q.set('pageSize', '1');
      return {
        queryKey: ['quality', 'count', q.toString()],
        queryFn: () => api<{ total: number }>('GET', `/quality/cases?${q}`),
        placeholderData: keepPreviousData,
      };
    }),
  });
  const wide = Grid.useBreakpoint().md !== false;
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

  const clear = () => {
    setSearch('');
    setParams({});
  };
  const filtered = FILTERS.some((name) => params.get(name));
  const create = canEdit ? () => change({ open: 'new' }, false) : undefined;
  const range = [params.get('from'), params.get('to')].map((d) => d ?? '…').join(' ~ ');

  return (
    <>
      <PageHead title={t('quality-cases')} note={list.data && t('ui.total', { n: list.data.total })}>
        {create && (
          <Button type="primary" icon={<PlusOutlined />} onClick={create}>
            {t('quality.new')}
          </Button>
        )}
      </PageHead>
      <div className="panel">
        <nav className="case-tabs" aria-label={t('ui.status')}>
          {tabs.map((tab, i) => {
            const n = counts[i]?.data?.total;
            // 作废的很少看,没有就不占地方
            if (tab === 'VOID' && !n && status !== tab) return null;
            return (
              <button
                type="button"
                key={tab}
                className={`${tab === 'OVERDUE' && n ? 'late' : ''}${tab === 'TODO' && n ? 'todo' : ''}`}
                aria-current={status === tab ? 'true' : undefined}
                onClick={() => change({ status: tab })}
              >
                {t(tabName(tab))}
                <span className="num">{n ?? '–'}</span>
              </button>
            );
          })}
        </nav>
        <div className="panel-tools">
          <Input
            allowClear
            prefix={<SearchOutlined style={{ color: '#a3b0be' }} />}
            placeholder={t('quality.search')}
            aria-label={t('ui.search')}
            style={{ width: 300 }}
            value={search}
            onChange={(e) => setSearch(e.target.value)}
          />
          <CustomerSelect
            allowClear
            aria-label={t('f.customer')}
            placeholder={t('f.customer')}
            style={{ width: 180 }}
            value={params.get('customerId')}
            onChange={(customerId) => change({ customerId })}
          />
          <ProductSelect
            allowClear
            aria-label={t('f.product')}
            placeholder={t('f.product')}
            style={{ width: 180 }}
            value={params.get('productId')}
            onChange={(productId) => change({ productId })}
          />
          <Select
            allowClear
            aria-label={t('f.defectTypeId')}
            placeholder={t('f.defectTypeId')}
            style={{ width: 150 }}
            value={params.get('defectTypeId')}
            onChange={(v?: string) => change({ defectTypeId: v ?? null })}
            options={defectTypes.map((d) => ({ value: d.id, label: localName(locale, d) }))}
          />
          <SolverSelect
            allowClear
            aria-label={t('f.assigneeId')}
            placeholder={t('f.assigneeId')}
            style={{ width: 140 }}
            value={params.get('assigneeId')}
            onChange={(assigneeId) => change({ assigneeId })}
          />
          {/* 从汇总页点进来带的条件 */}
          {params.get('severity') && (
            <Select
              allowClear
              aria-label={t('f.severity')}
              style={{ width: 110 }}
              value={params.get('severity')}
              onChange={(v?: string) => change({ severity: v ?? null })}
              options={SEVERITIES.map((s) => ({ value: s, label: t(`quality.severity.${s}`) }))}
            />
          )}
          {params.get('causeType') && (
            <Select
              allowClear
              aria-label={t('f.causeType')}
              style={{ width: 130 }}
              value={params.get('causeType')}
              onChange={(v?: string) => change({ causeType: v ?? null })}
              options={CAUSE_TYPES.map((c) => ({ value: c, label: t(`quality.cause.${c}`) }))}
            />
          )}
          {(params.get('from') || params.get('to')) && (
            <Button onClick={() => change({ from: null, to: null })}>
              <span className="num">{range}</span> ×
            </Button>
          )}
        </div>
        {list.error ? (
          <Result
            status="warning"
            title={t('ui.loadFailed')}
            subTitle={errorText(t, list.error.message)}
            extra={<Button onClick={() => void list.refetch()}>{t('act.retry')}</Button>}
          />
        ) : !wide && list.data?.items.length ? (
          <>
            <div className="case-cards">
              {list.data.items.map((r) => (
                <a
                  key={r.id}
                  className={`case-card severity-edge-${r.severity}`}
                  href={`?open=${r.id}`}
                  onClick={(e) => {
                    e.preventDefault();
                    change({ open: r.id }, false);
                  }}
                >
                  <span className="case-card-top">
                    <b>{r.title}</b>
                    <QualityStatusTag status={r.status} />
                  </span>
                  <small>{[r.customerName, localName(locale, { nameZh: r.productNameZh, nameEn: r.productNameEn })].filter(Boolean).join(' · ')}</small>
                  <span className="case-card-top">
                    <small className="num">{[r.code, r.assigneeName].filter(Boolean).join(' · ')}</small>
                    <DueDate row={r} />
                  </span>
                </a>
              ))}
            </div>
            <Pagination
              align="center"
              style={{ padding: 14 }}
              current={Number(params.get('page') ?? 1)}
              pageSize={PAGE_SIZE}
              total={list.data.total}
              showSizeChanger={false}
              hideOnSinglePage
              onChange={(p) => change({ page: p === 1 ? null : String(p) }, false)}
            />
          </>
        ) : (
          <Table<Row>
            className="clickable case-table"
            rowClassName={(r) => `severity-edge-${r.severity}`}
            rowKey="id"
            loading={list.isPending || list.isPlaceholderData}
            sticky={{ offsetHeader: 60 }}
            dataSource={list.data?.items}
            scroll={{ x: 'max-content' }}
            onRow={(row) => ({ onClick: () => change({ open: row.id }, false) })}
            locale={{ emptyText: list.data && <EmptyList name={t('quality.kind')} filtered={filtered} onNew={create} onClear={clear} /> }}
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
                title: t('f.caseTitle'),
                render: (_, r) => (
                  <a
                    href={`?open=${r.id}`}
                    onClick={(e) => {
                      if (e.metaKey || e.ctrlKey) return e.stopPropagation();
                      e.preventDefault();
                    }}
                  >
                    <TitleCell title={r.title} sub={`${r.code} · ${r.date}`} />
                  </a>
                ),
              },
              { title: t('f.customer'), render: (_, r) => <TitleCell title={r.customerName} sub={r.orderCode} /> },
              { title: t('f.product'), render: (_, r) => r.productCode && <TitleCell title={localName(locale, { nameZh: r.productNameZh, nameEn: r.productNameEn })} sub={r.productCode} /> },
              {
                title: t('f.defectTypeId'),
                render: (_, r) => (
                  <span className="tags">
                    {localName(locale, { nameZh: r.defectTypeZh, nameEn: r.defectTypeEn })}
                    <SeverityTag severity={r.severity} />
                  </span>
                ),
              },
              { title: t('f.assigneeId'), width: 130, render: (_, r) => (r.assigneeName ? <Person name={r.assigneeName} /> : <span className="muted">{t('quality.nobody')}</span>) },
              { title: t('f.dueDate'), width: 110, render: (_, r) => <DueDate row={r} /> },
              { title: t('ui.status'), width: 120, render: (_, r) => <QualityStatusTag status={r.status} /> },
            ]}
          />
        )}
      </div>
      {open === 'new' && canEdit && (
        <NewCase
          orderId={params.get('orderId')}
          onOpen={(id) => change({ open: id, orderId: null }, false)}
          onClose={() => change({ open: null, orderId: null }, false)}
        />
      )}
      {open && open !== 'new' && <QualityDrawer key={open} id={open} onClose={() => change({ open: null }, false)} />}
    </>
  );
}
