import { useEffect, useMemo, useState } from 'react';
import { PlusOutlined, SearchOutlined } from '@ant-design/icons';
import { Button, Input, Result, Select, Table, type TableProps } from 'antd';
import { keepPreviousData, useQuery } from '@tanstack/react-query';
import { useSearchParams } from 'react-router';
import type { ExportName } from '@erp/shared';
import { api, type Row } from './api';
import { ExportButton } from './ExportButton';
import { errorText, useI18n } from './i18n';
import { EmptyList, PageHead } from './ui';

const PAGE_SIZE = 20;

export interface ListTools {
  params: URLSearchParams;
  /** 改网址里的条件;值为空就去掉。默认回到第一页 */
  change: (values: Record<string, string | null>, resetPage?: boolean) => void;
  data?: { items: Row[]; total: number } & Row;
}

/** 单据列表共用的页面:搜索、筛选、分页和打开的单据都记在网址里。新模块的列表都用它 */
export function ListPage({
  title,
  name,
  url,
  search,
  status,
  filters,
  tools,
  columns,
  emptyTitle,
  emptyText,
  newLabel,
  onNew,
  rowId = (r) => r.id,
  exportAs,
  summary,
  top,
  children,
}: {
  title: string;
  /** 列表为空时显示“还没有……” */
  name: string;
  url: string;
  search: string;
  status?: { label: string; options: { value: string; label: string }[] };
  /** 搜索框右边的其他筛选 */
  filters?: (tools: ListTools) => React.ReactNode;
  /** 标题右边的按钮;不传就是“新建” */
  tools?: (tools: ListTools) => React.ReactNode;
  columns: (tools: ListTools) => TableProps<Row>['columns'];
  emptyTitle?: string;
  emptyText?: string;
  newLabel?: string;
  /** 没有新建权限时不传 newLabel */
  onNew?: (tools: ListTools) => void;
  rowId?: (row: Row) => string;
  /** 能导出到 Excel 的列表,按现在的筛选条件导出 */
  exportAs?: ExportName;
  /** 表格上面的合计。整个筛选结果的,不只是这一页 */
  summary?: (data: Row) => React.ReactNode;
  /** 标题和列表之间的内容,例如图表 */
  top?: (tools: ListTools) => React.ReactNode;
  /** 打开的单据。id 是网址里的 open,新建时是 new */
  children?: (id: string, tools: ListTools & { open: (id: string) => void; close: () => void }) => React.ReactNode;
}) {
  const { t } = useI18n();
  const [params, setParams] = useSearchParams();
  const query = useMemo(() => {
    const q = new URLSearchParams(params);
    q.delete('open');
    q.set('pageSize', String(PAGE_SIZE));
    return q.toString();
  }, [params]);
  const list = useQuery({
    queryKey: ['list', url, query],
    queryFn: () => api<{ items: Row[]; total: number } & Row>('GET', `${url}?${query}`),
    placeholderData: keepPreviousData,
  });
  const change: ListTools['change'] = (values, resetPage = true) =>
    setParams((previous) => {
      const next = new URLSearchParams(previous);
      if (resetPage) next.delete('page');
      for (const [key, value] of Object.entries(values)) {
        if (value) next.set(key, value);
        else next.delete(key);
      }
      return next;
    });
  const [typed, setTyped] = useState(params.get('q') ?? '');
  useEffect(() => {
    if (typed.trim() === (params.get('q') ?? '')) return;
    const timer = setTimeout(() => change({ q: typed.trim() }), 300);
    return () => clearTimeout(timer);
    // 只在输入变化时重新计时
  }, [typed]);

  const shared: ListTools = { params, change, data: list.data };
  const open = params.get('open');
  const filtered = [...params.keys()].some((key) => key !== 'open' && key !== 'page');
  const create = newLabel ? () => (onNew ? onNew(shared) : change({ open: 'new' }, false)) : undefined;
  return (
    <>
      <PageHead title={title} note={list.data && t('ui.total', { n: list.data.total })}>
        {exportAs && <ExportButton name={exportAs} query={query} />}
        {tools
          ? tools(shared)
          : create && (
              <Button type="primary" icon={<PlusOutlined />} onClick={create}>
                {newLabel}
              </Button>
            )}
      </PageHead>
      {top?.(shared)}
      <div className="panel">
        <div className="panel-tools">
          <Input
            allowClear
            prefix={<SearchOutlined style={{ color: '#a3b0be' }} />}
            placeholder={search}
            aria-label={t('ui.search')}
            style={{ width: 300 }}
            value={typed}
            onChange={(e) => setTyped(e.target.value)}
          />
          {filters?.(shared)}
          {status && (
            <Select
              className="push"
              aria-label={t('ui.status')}
              style={{ minWidth: 160 }}
              value={params.get('status') ?? ''}
              onChange={(value) => change({ status: value })}
              options={[{ value: '', label: status.label }, ...status.options]}
              popupMatchSelectWidth={false}
            />
          )}
        </div>
        {summary && list.data && list.data.total > 0 && <div className="list-summary">{summary(list.data)}</div>}
        {list.error ? (
          <Result
            status="warning"
            title={t('ui.loadFailed')}
            subTitle={errorText(t, list.error.message)}
            extra={<Button onClick={() => void list.refetch()}>{t('act.retry')}</Button>}
          />
        ) : (
          <Table<Row>
            className={children ? 'clickable' : undefined}
            rowKey={rowId}
            loading={list.isPending || list.isPlaceholderData}
            sticky={{ offsetHeader: 60 }}
            dataSource={list.data?.items}
            scroll={{ x: 'max-content' }}
            onRow={children ? (row) => ({ onClick: () => change({ open: rowId(row) }, false) }) : undefined}
            locale={{
              emptyText: list.data && (
                <EmptyList
                  name={name}
                  title={emptyTitle}
                  text={emptyText}
                  filtered={filtered}
                  onNew={create}
                  onClear={() => {
                    setTyped('');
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
            columns={columns(shared)}
          />
        )}
      </div>
      {open && children?.(open, { ...shared, open: (id) => change({ open: id }, false), close: () => change({ open: null }, false) })}
    </>
  );
}

/** 列表第一栏的链接:普通点击打开抽屉,按住 Ctrl 点在新标签页打开 */
export function OpenLink({ id, children }: { id: string; children: React.ReactNode }) {
  return (
    <a
      href={`?open=${id}`}
      onClick={(e) => {
        if (e.metaKey || e.ctrlKey) return e.stopPropagation();
        e.preventDefault();
      }}
    >
      {children}
    </a>
  );
}
