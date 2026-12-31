import { useEffect, useState } from 'react';
import { PlusOutlined, SearchOutlined } from '@ant-design/icons';
import { Button, Input, Result, Table } from 'antd';
import { keepPreviousData, useQueries, useQuery } from '@tanstack/react-query';
import { useSearchParams } from 'react-router';
import { type InquiryStatus } from '@erp/shared';
import { api, useCan, type Row } from '../api';
import { ExportButton } from '../ExportButton';
import { errorText, useI18n } from '../i18n';
import { DaysLeft, EmptyList, PageHead, Person, TitleCell } from '../ui';
import { localToday } from './common';
import { InquiryDrawer } from './InquiryDrawer';

const PAGE_SIZE = 20;
const TABS = ['OPEN', 'LATE', 'QUOTED', 'CLOSED', 'VOID'] as const;

export function InquiryStatusTag({ status }: { status: InquiryStatus }) {
  const { t } = useI18n();
  const tone = { OPEN: 'wait', QUOTED: 'on', CLOSED: 'off', VOID: 'off' }[status];
  return <span className={`status ${tone}`}>{t(`inquiry.status.${status}`)}</span>;
}

export function InquiriesPage() {
  const { t } = useI18n();
  const canEdit = useCan()('inquiry.edit');
  const [params, setParams] = useSearchParams();
  const today = localToday();
  const view = params.get('status') ?? 'OPEN';
  const page = Number(params.get('page') ?? 1);
  const q = params.get('q') ?? '';
  const customerId = params.get('customerId');
  const fetchList = (status: string, extra: Record<string, string>) =>
    api<{ items: Row[]; total: number }>('GET', `/inquiries?${new URLSearchParams({ status, today, q, ...(customerId && { customerId }), ...extra })}`);
  const list = useQuery({
    queryKey: ['inquiries', 'list', view, q, customerId, page, today],
    queryFn: () => fetchList(view, { page: String(page), pageSize: String(PAGE_SIZE) }),
    placeholderData: keepPreviousData,
  });
  const counts = useQueries({
    queries: TABS.map((s) => ({ queryKey: ['inquiries', 'count', s, q, customerId, today], queryFn: () => fetchList(s, { pageSize: '1' }) })),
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
      <PageHead title={t('inquiries')} note={list.data && t('ui.total', { n: list.data.total })}>
        <ExportButton name="inquiries" query={new URLSearchParams({ status: view, today, q, ...(customerId && { customerId }) }).toString()} />
        {canEdit && (
          <Button type="primary" icon={<PlusOutlined />} onClick={() => change({ open: 'new' }, false)}>
            {t('inquiry.new')}
          </Button>
        )}
      </PageHead>
      <div className="panel">
        <nav className="case-tabs" aria-label={t('ui.status')}>
          {TABS.map((tab, i) => {
            const n = counts[i]?.data?.total;
            // 作废的和过期的没有就不占地方
            if (['VOID', 'LATE'].includes(tab) && !n && view !== tab) return null;
            return (
              <button
                type="button"
                key={tab}
                className={!n ? 'zero' : tab === 'LATE' ? 'late' : undefined}
                aria-current={view === tab ? 'true' : undefined}
                onClick={() => change({ status: tab === 'OPEN' ? null : tab })}
              >
                {t(tab === 'LATE' ? 'inquiry.view.LATE' : `inquiry.status.${tab}`)}
                <span className="num">{n ?? '–'}</span>
              </button>
            );
          })}
        </nav>
        <div className="panel-tools">
          <Input
            allowClear
            prefix={<SearchOutlined style={{ color: '#a3b0be' }} />}
            placeholder={t('inquiry.search')}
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
                  name={t('inquiries')}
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
                title: t('f.companyName'),
                render: (_, r) => (
                  <a href={`?open=${r.id}`} onClick={(e) => (e.metaKey || e.ctrlKey ? e.stopPropagation() : e.preventDefault())}>
                    <TitleCell mark title={r.companyName} sub={`${r.code} · ${r.date}`} />
                  </a>
                ),
              },
              { title: t('f.need'), render: (_, r) => <div className="follow-text">{r.need}</div> },
              {
                title: t('f.replyBy'),
                width: 150,
                render: (_, r) => (r.status === 'OPEN' ? <DaysLeft date={r.replyBy} /> : <span className="num muted">{r.replyBy}</span>),
              },
              { title: t('f.ownerId'), width: 130, render: (_, r) => <Person name={r.ownerName} /> },
              {
                title: t('ui.status'),
                width: 210,
                render: (_, r) => (
                  <span className="tags">
                    <InquiryStatusTag status={r.status} />
                    {r.quotation && <span className="code-chip">{r.quotation.code}</span>}
                    {r.closeReason && <span className="code-chip">{t(`inquiry.reason.${r.closeReason as 'SPAM'}`)}</span>}
                  </span>
                ),
              },
            ]}
          />
        )}
      </div>
      {open && (
        <InquiryDrawer
          key={open}
          id={open === 'new' ? null : open}
          onOpen={(id) => change({ open: id }, false)}
          onClose={() => change({ open: null }, false)}
        />
      )}
    </>
  );
}
