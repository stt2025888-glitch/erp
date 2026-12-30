import { useEffect, useMemo, useState } from 'react';
import { PlusOutlined, SearchOutlined } from '@ant-design/icons';
import { Button, Input, Result, Select, Table } from 'antd';
import { keepPreviousData, useQuery } from '@tanstack/react-query';
import { useSearchParams } from 'react-router';
import { CAUSE_TYPES, QUALITY_STATUSES, SEVERITIES } from '@erp/shared';
import { api, useCan, useLookups, type Row } from '../api';
import { errorText, localName, useI18n } from '../i18n';
import { EmptyList, PageHead, Person, TitleCell } from '../ui';
import { CustomerSelect, DueDate, localToday, ProductSelect, QualityStatusTag, SeverityTag, SolverSelect } from './common';
import { NewCase, QualityDrawer } from './QualityDrawer';

const PAGE_SIZE = 20;
const FILTERS = ['q', 'status', 'customerId', 'productId', 'orderId', 'defectTypeId', 'assigneeId', 'severity', 'causeType', 'from', 'to'];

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
        <div className="panel-tools">
          <Input
            allowClear
            prefix={<SearchOutlined style={{ color: '#a3b0be' }} />}
            placeholder={t('quality.search')}
            aria-label={t('ui.search')}
            style={{ width: 290 }}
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
          <Select
            className="push"
            aria-label={t('ui.status')}
            style={{ minWidth: 150 }}
            value={params.get('status') ?? ''}
            onChange={(status) => change({ status })}
            options={[
              { value: '', label: t('sales.notVoid') },
              ...(['TODO', 'UNFINISHED', 'OVERDUE'] as const).map((s) => ({ value: s, label: t(`quality.filter.${s}`) })),
              ...QUALITY_STATUSES.map((s) => ({ value: s, label: t(`quality.status.${s}`) })),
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
              { title: t('f.assigneeId'), width: 120, render: (_, r) => <Person name={r.assigneeName} /> },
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
