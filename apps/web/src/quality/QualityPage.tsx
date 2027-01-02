import { useEffect, useMemo, useState } from 'react';
import { PlusOutlined, ProjectOutlined, SearchOutlined, UnorderedListOutlined } from '@ant-design/icons';
import { Button, Grid, Input, Pagination, Result, Segmented, Select, Table } from 'antd';
import { keepPreviousData, useQueries, useQuery } from '@tanstack/react-query';
import { useSearchParams } from 'react-router';
import { CAUSE_TYPES, SEVERITIES } from '@erp/shared';
import { api, useCan, useLookups, type Row } from '../api';
import { errorText, localName, useI18n, type Key } from '../i18n';
import { ExportButton } from '../ExportButton';
import { EmptyList, PageHead, Person, TitleCell } from '../ui';
import { Board } from './Board';
import { CustomerSelect, DueDate, localToday, ProductSelect, QualityStatusTag, SeverityTag, SolverSelect } from './common';
import { NewCase, QualityDrawer } from './QualityDrawer';

const PAGE_SIZE = 20;
const FILTERS = ['q', 'status', 'customerId', 'productId', 'orderId', 'defectTypeId', 'assigneeId', 'severity', 'causeType', 'from', 'to'];

/** 列表上方的分类。'' 是全部(不含作废) */
const TABS = ['', 'TODO', 'OPEN', 'PROCESSING', 'REVIEW', 'OVERDUE', 'ACTIONS', 'CLOSED', 'VOID'] as const;
/** 看板已经按状态分栏,上方只留这几个 */
const BOARD_TABS = ['', 'TODO', 'OVERDUE'] as const;
const VIEW_KEY = 'quality-view';
const tabName = (tab: string) => (tab === '' ? 'ui.all' : tab in { TODO: 1, OVERDUE: 1, UNFINISHED: 1, ACTIONS: 1 } ? `quality.filter.${tab}` : `quality.status.${tab}`) as Key;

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
  const status = params.get('status') ?? '';
  const screen = Grid.useBreakpoint();
  const wide = screen.lg !== false;
  // 窗口不够宽时把产品、问题类型并到前两格,不用左右滚动
  const roomy = screen.xl !== false;
  // 看板放不下的窗口、按某个状态查看时用列表。上次选的记在浏览器里
  const [view, setView] = useState(() => (localStorage.getItem(VIEW_KEY) === 'list' ? 'list' : 'board'));
  const canBoard = (BOARD_TABS as readonly string[]).includes(status);
  const board = wide && view === 'board' && canBoard;
  // 打开一条时记下前后有哪些,方便一条接一条处理
  const [around, setAround] = useState<string[]>([]);
  const [still, setStill] = useState(false);
  const list = useQuery({
    queryKey: ['quality', 'list', query],
    queryFn: () => api<{ items: Row[]; total: number }>('GET', `/quality/cases?${query}`),
    placeholderData: keepPreviousData,
    enabled: !board,
  });
  // 从汇总页点“未结案”进来时,多显示一个分类
  const tabs: string[] = board ? [...BOARD_TABS, 'ACTIONS'] : (TABS as readonly string[]).includes(status) || status === 'all' ? [...TABS] : [...TABS, status];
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

  const choose = (next: string) => {
    localStorage.setItem(VIEW_KEY, next);
    setView(next);
    if (next === 'board' && !canBoard) change({ status: null });
  };
  const openCase = (id: string, all: string[]) => {
    setAround(all);
    setStill(false);
    change({ open: id }, false);
  };
  const base = new URLSearchParams(query);
  for (const name of ['page', 'status', 'pageSize']) base.delete(name);
  const exported = new URLSearchParams(query);
  exported.delete('page');
  const total = board ? counts[tabs.indexOf(status)]?.data?.total : list.data?.total;
  const listed = list.data?.items.map((r) => r.id as string) ?? [];
  const clear = () => {
    setSearch('');
    setParams({});
  };
  const typeName = (r: Row) => localName(locale, { nameZh: r.defectTypeZh, nameEn: r.defectTypeEn });
  const productName = (r: Row) => localName(locale, { nameZh: r.productNameZh, nameEn: r.productNameEn });
  const filtered = FILTERS.some((name) => params.get(name));
  const create = canEdit ? () => change({ open: 'new' }, false) : undefined;
  const range = [params.get('from'), params.get('to')].map((d) => d ?? '…').join(' ~ ');

  return (
    <>
      <PageHead title={t('quality-cases')} note={total !== undefined && t('ui.total', { n: total })}>
        <span className="tags">
          {wide && (
            <Segmented
              aria-label={t('quality.view')}
              value={board ? 'board' : 'list'}
              onChange={choose}
              options={[
                { value: 'board', label: t('quality.view.board'), icon: <ProjectOutlined /> },
                { value: 'list', label: t('quality.view.list'), icon: <UnorderedListOutlined /> },
              ]}
            />
          )}
          <ExportButton name="quality-cases" query={exported.toString()} />
          {create && (
            <Button type="primary" icon={<PlusOutlined />} onClick={create}>
              {t('quality.new')}
            </Button>
          )}
        </span>
      </PageHead>
      <div className={board ? 'panel board-tools' : 'panel'}>
        <nav className="case-tabs" aria-label={t('ui.status')}>
          {tabs.map((tab, i) => {
            const n = counts[i]?.data?.total;
            // 作废和整改未完成的,没有就不占地方
            if ((tab === 'VOID' || tab === 'ACTIONS') && !n && status !== tab) return null;
            return (
              <button
                type="button"
                key={tab}
                className={!n ? 'zero' : tab === 'OVERDUE' ? 'late' : tab === 'TODO' ? 'todo' : undefined}
                aria-current={status === tab ? 'true' : undefined}
                onClick={() => change({ status: tab })}
              >
                {t(tabName(tab))}
                <span className="num">{n ?? '–'}</span>
              </button>
            );
          })}
        </nav>
        <div className="panel-tools case-filters">
          <Input
            allowClear
            prefix={<SearchOutlined style={{ color: '#a3b0be' }} />}
            placeholder={t('quality.search')}
            aria-label={t('ui.search')}
            value={search}
            onChange={(e) => setSearch(e.target.value)}
          />
          <CustomerSelect
            allowClear
            aria-label={t('f.customer')}
            placeholder={t('f.customer')}
            value={params.get('customerId')}
            onChange={(customerId) => change({ customerId })}
          />
          <ProductSelect
            allowClear
            aria-label={t('f.product')}
            placeholder={t('f.product')}
            value={params.get('productId')}
            onChange={(productId) => change({ productId })}
          />
          <Select
            allowClear
            aria-label={t('f.defectTypeId')}
            placeholder={t('f.defectTypeId')}
            value={params.get('defectTypeId')}
            onChange={(v?: string) => change({ defectTypeId: v ?? null })}
            options={defectTypes.map((d) => ({ value: d.id, label: localName(locale, d) }))}
          />
          <SolverSelect
            allowClear
            aria-label={t('f.assigneeId')}
            placeholder={t('f.assigneeId')}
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
        {board ? (
          <Board
            query={base.toString()}
            only={status as '' | 'TODO' | 'OVERDUE'}
            onOpen={openCase}
            onMore={(s) => change({ status: s })}
            empty={<EmptyList name={t('quality.kind')} filtered={filtered} onNew={create} onClear={clear} />}
          />
        ) : list.error ? (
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
                    openCase(r.id, listed);
                  }}
                >
                  <span className="case-card-top">
                    <b>{r.title}</b>
                    <QualityStatusTag status={r.status} />
                  </span>
                  <small>{[r.customerName, productName(r)].filter(Boolean).join(' · ')}</small>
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
            onRow={(row) => ({ onClick: () => openCase(row.id, listed) })}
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
                width: roomy ? '22%' : '38%',
                render: (_, r) => (
                  <a
                    className="case-link"
                    href={`?open=${r.id}`}
                    onClick={(e) => {
                      if (e.metaKey || e.ctrlKey) return e.stopPropagation();
                      e.preventDefault();
                    }}
                  >
                    <TitleCell title={r.title} sub={`${r.code} · ${roomy ? r.date : typeName(r)}`} />
                    {!roomy && <SeverityTag severity={r.severity} />}
                  </a>
                ),
              },
              { title: t('f.customer'), render: (_, r) => <TitleCell title={r.customerName} sub={roomy ? r.orderCode : productName(r)} /> },
              ...(roomy
                ? [
                    { title: t('f.product'), width: '15%', render: (_: unknown, r: Row) => r.productCode && <TitleCell title={productName(r)} sub={r.productCode} /> },
                    {
                      title: t('f.defectTypeId'),
                      width: '17%',
                      render: (_: unknown, r: Row) => (
                        <span className="tags">
                          {typeName(r)}
                          <SeverityTag severity={r.severity} />
                        </span>
                      ),
                    },
                  ]
                : []),
              { title: t('f.assigneeId'), width: 126, render: (_, r) => (r.assigneeName ? <Person name={r.assigneeName} /> : <span className="muted">{t('quality.nobody')}</span>) },
              {
                title: t('quality.progress'),
                width: 152,
                render: (_, r) => (
                  <span className="case-state">
                    <QualityStatusTag status={r.status} />
                    <DueDate row={r} />
                  </span>
                ),
              },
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
      {open && open !== 'new' && <QualityDrawer key={open} id={open} around={around} still={still} onGo={(id) => { setStill(true); change({ open: id }, false); }} onClose={() => change({ open: null }, false)} />}
    </>
  );
}
