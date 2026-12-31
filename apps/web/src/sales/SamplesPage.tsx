import { useEffect, useState } from 'react';
import { PlusOutlined, SearchOutlined } from '@ant-design/icons';
import { Button, Input, Result, Table } from 'antd';
import { keepPreviousData, useQueries, useQuery } from '@tanstack/react-query';
import { useSearchParams } from 'react-router';
import { SAMPLE_VIEWS, SAMPLE_WAITING_DAYS, type SampleStatus } from '@erp/shared';
import { api, useCan, type Row } from '../api';
import { ExportButton } from '../ExportButton';
import { errorText, useI18n } from '../i18n';
import { EmptyList, grouped, PageHead, Person, TitleCell } from '../ui';
import { localToday } from './common';
import { SampleDrawer } from './SampleDrawer';

const PAGE_SIZE = 20;
const TABS = SAMPLE_VIEWS.filter((v) => v !== 'ALL');

export function SampleStatusTag({ status }: { status: SampleStatus }) {
  const { t } = useI18n();
  const tone = { PREPARING: 'draft', SENT: 'wait', CLOSED: 'on', VOID: 'off' }[status];
  return <span className={`status ${tone}`}>{t(`sample.status.${status}`)}</span>;
}
/** 样品内容写成一行 */
/** 没有产品资料的新样品只有一个名称 */
export const itemsText = (items: Row[], locale: 'zh' | 'en') =>
  items.map((x) => `${(locale === 'en' && x.nameEn) || x.name} × ${grouped(x.quantity)}`).join(locale === 'en' ? ', ' : '、');

export function SamplesPage() {
  const { t, locale } = useI18n();
  const canEdit = useCan()('sample.edit');
  const [params, setParams] = useSearchParams();
  const today = localToday();
  const view = params.get('status') ?? 'OPEN';
  const page = Number(params.get('page') ?? 1);
  const q = params.get('q') ?? '';
  const customerId = params.get('customerId');
  const fetchList = (status: string, extra: Record<string, string>) =>
    api<{ items: Row[]; total: number }>('GET', `/samples?${new URLSearchParams({ status, today, q, ...(customerId && { customerId }), ...extra })}`);
  const list = useQuery({
    queryKey: ['samples', 'list', view, q, customerId, page, today],
    queryFn: () => fetchList(view, { page: String(page), pageSize: String(PAGE_SIZE) }),
    placeholderData: keepPreviousData,
  });
  const counts = useQueries({
    queries: TABS.map((s) => ({ queryKey: ['samples', 'count', s, q, customerId, today], queryFn: () => fetchList(s, { pageSize: '1' }) })),
  });
  const change = (values: Record<string, string | null>, reset = true) =>
    setParams((previous) => {
      const next = new URLSearchParams(previous);
      if (reset) next.delete('page');
      for (const [name, value] of Object.entries(values)) {
        if (value) next.set(name, value);
        else next.delete(name);
      }
      return next;
    });
  const [search, setSearch] = useState(q);
  useEffect(() => {
    if (search.trim() === q) return;
    const timer = setTimeout(() => change({ q: search.trim() }), 300);
    return () => clearTimeout(timer);
    // 只在输入变化时重新计时
  }, [search]);
  const open = params.get('open');

  return (
    <>
      <PageHead title={t('samples')} note={list.data && t('ui.total', { n: list.data.total })}>
        <ExportButton name="samples" query={new URLSearchParams({ status: view, today, q, ...(customerId && { customerId }) }).toString()} />
        {canEdit && (
          <Button type="primary" icon={<PlusOutlined />} onClick={() => change({ open: 'new' }, false)}>
            {t('sample.new')}
          </Button>
        )}
      </PageHead>
      <div className="panel">
        <nav className="case-tabs" aria-label={t('ui.status')}>
          {TABS.map((tab, i) => {
            const n = counts[i]?.data?.total;
            // 作废的和等太久的没有就不占地方
            if (['VOID', 'WAITING'].includes(tab) && !n && view !== tab) return null;
            return (
              <button
                type="button"
                key={tab}
                className={!n ? 'zero' : tab === 'WAITING' ? 'late' : undefined}
                aria-current={view === tab ? 'true' : undefined}
                onClick={() => change({ status: tab === 'OPEN' ? null : tab })}
              >
                {t(tab === 'OPEN' || tab === 'WAITING' ? `sample.view.${tab}` : `sample.status.${tab as SampleStatus}`, { days: SAMPLE_WAITING_DAYS })}
                <span className="num">{n ?? '–'}</span>
              </button>
            );
          })}
        </nav>
        <div className="panel-tools">
          <Input
            allowClear
            prefix={<SearchOutlined style={{ color: '#a3b0be' }} />}
            placeholder={t('sample.search')}
            aria-label={t('ui.search')}
            style={{ width: 280 }}
            value={search}
            onChange={(e) => setSearch(e.target.value)}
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
            onRow={(r) => ({ onClick: () => change({ open: r.id }, false) })}
            locale={{
              emptyText: list.data && (
                <EmptyList
                  name={t('samples')}
                  filtered={Boolean(q || customerId || view !== 'OPEN')}
                  onNew={canEdit ? () => change({ open: 'new' }, false) : undefined}
                  onClear={() => {
                    setSearch('');
                    setParams({});
                  }}
                />
              ),
            }}
            pagination={{
              current: page,
              pageSize: PAGE_SIZE,
              total: list.data?.total ?? 0,
              showSizeChanger: false,
              hideOnSinglePage: true,
              onChange: (p) => change({ page: String(p) }, false),
            }}
            columns={[
              {
                title: t('f.customer'),
                render: (_, r) => (
                  <a href={`?open=${r.id}`} onClick={(e) => (e.metaKey || e.ctrlKey ? e.stopPropagation() : e.preventDefault())}>
                    <TitleCell mark title={r.customerName} sub={`${r.code} · ${r.date}`} />
                  </a>
                ),
              },
              { title: t('sample.items'), render: (_, r) => <div className="follow-text">{itemsText(r.items, locale)}</div> },
              {
                title: t('sample.shipping'),
                width: 200,
                render: (_, r) =>
                  r.sentDate ? (
                    <span className="num">
                      {r.sentDate}
                      <small className="muted block">{[r.courier, r.trackingNo].filter(Boolean).join(' ')}</small>
                    </span>
                  ) : (
                    r.needBy && <span className="num muted">{t('sample.needBy', { date: r.needBy })}</span>
                  ),
              },
              { title: t('f.createdBy'), width: 130, render: (_, r) => <Person name={r.createdByName} /> },
              {
                title: t('ui.status'),
                width: 190,
                render: (_, r) => (
                  <span className="tags">
                    <SampleStatusTag status={r.status} />
                    {r.result && <span className={`code-chip${r.result === 'APPROVED' ? '' : ' warn'}`}>{t(`sample.result.${r.result as 'APPROVED'}`)}</span>}
                  </span>
                ),
              },
            ]}
          />
        )}
      </div>
      {open && (
        <SampleDrawer
          key={`${open}-${params.get('from') ?? ''}`}
          id={open === 'new' ? null : open}
          from={params.get('from')}
          onOpen={(id) => change({ open: id, from: null }, false)}
          onAgain={(from) => change({ open: 'new', from }, false)}
          onClose={() => change({ open: null, from: null }, false)}
        />
      )}
    </>
  );
}
