import { useEffect, useState } from 'react';
import { SearchOutlined } from '@ant-design/icons';
import { Button, DatePicker, Input, Result, Table } from 'antd';
import { keepPreviousData, useQuery } from '@tanstack/react-query';
import dayjs from 'dayjs';
import { useNavigate, useSearchParams } from 'react-router';
import { api, type Row } from '../api';
import { errorText, useI18n, type Key } from '../i18n';
import { localToday } from '../sales/common';
import { PageHead, Person, TitleCell } from '../ui';

const PAGE_SIZE = 20;
type Data = { items: Row[]; total: number; people: { id: string; name: string; count: number; customers: number }[] };

/** 全部客户的跟进记录:主管看大家联系了谁,自己看该联系谁。点一行打开客户的“跟进”页 */
export function FollowUpsPage() {
  const { t } = useI18n();
  const navigate = useNavigate();
  const [params, setParams] = useSearchParams();
  const today = localToday();
  const from = params.get('from') ?? dayjs().subtract(29, 'day').format('YYYY-MM-DD');
  const to = params.get('to') ?? today;
  const view = params.get('view') ?? 'all'; // all、due,或者某个人的 id
  const page = Number(params.get('page') ?? 1);
  const q = params.get('q') ?? '';
  const fetchList = (extra: Record<string, string>) =>
    api<Data>('GET', `/follow-ups?${new URLSearchParams({ from, to, q, pageSize: String(PAGE_SIZE), ...extra })}`);
  const list = useQuery({
    queryKey: ['follow-ups', 'list', from, to, q, view, page],
    queryFn: () => fetchList({ page: String(page), ...(view === 'due' ? { dueOn: today } : view === 'all' ? {} : { userId: view }) }),
    placeholderData: keepPreviousData,
  });
  const due = useQuery({ queryKey: ['follow-ups', 'count', today], queryFn: () => api<Data>('GET', `/follow-ups?dueOn=${today}&pageSize=1`) });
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
  const [search, setSearch] = useState(q);
  useEffect(() => {
    if (search.trim() === q) return;
    const timer = setTimeout(() => change({ q: search.trim() }), 300);
    return () => clearTimeout(timer);
    // 只在输入变化时重新计时
  }, [search]);

  const people = list.data?.people ?? [];
  const tabs = [
    { key: 'all', name: t('follow.all'), n: people.reduce((s, p) => s + p.count, 0) },
    { key: 'due', name: t('follow.todo'), n: due.data?.total ?? 0 },
    ...(people.length > 1 || !['all', 'due'].includes(view)
      ? people.map((p) => ({ key: p.id, name: p.name, n: p.count, hint: t('follow.person', { name: p.name, n: p.count, customers: p.customers }) }))
      : []),
  ];
  const link = (r: Row) => `/customers?open=${r.customerId}&tab=follow`;

  return (
    <>
      <PageHead title={t('follow-ups')} note={list.data && t('ui.total', { n: list.data.total })} />
      <div className="panel">
        <nav className="case-tabs" aria-label={t('follow-ups')}>
          {tabs.map((tab) => (
            <button
              type="button"
              key={tab.key}
              title={'hint' in tab ? tab.hint : undefined}
              className={!tab.n ? 'zero' : tab.key === 'due' ? 'todo' : undefined}
              aria-current={view === tab.key ? 'true' : undefined}
              onClick={() => change({ view: tab.key === 'all' ? null : tab.key })}
            >
              {tab.name}
              <span className="num">{tab.n}</span>
            </button>
          ))}
        </nav>
        <div className="panel-tools">
          <Input
            allowClear
            prefix={<SearchOutlined style={{ color: '#a3b0be' }} />}
            placeholder={t('follow.search')}
            aria-label={t('ui.search')}
            style={{ width: 280 }}
            value={search}
            onChange={(e) => setSearch(e.target.value)}
          />
          {view !== 'due' && (
            <DatePicker.RangePicker
              allowClear={false}
              style={{ width: 250 }}
              value={[dayjs(from), dayjs(to)]}
              onChange={(v) => v?.[0] && v[1] && change({ from: v[0].format('YYYY-MM-DD'), to: v[1].format('YYYY-MM-DD') })}
            />
          )}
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
            onRow={(r) => ({ onClick: () => void navigate(link(r)) })}
            locale={{ emptyText: list.data && <p className="muted">{t(view === 'due' ? 'follow.noneDue' : 'follow.noneFound')}</p> }}
            pagination={{
              current: page,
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
                  <a href={link(r)} onClick={(e) => (e.metaKey || e.ctrlKey ? e.stopPropagation() : e.preventDefault())}>
                    <TitleCell mark title={r.name} sub={r.code} />
                  </a>
                ),
              },
              {
                title: t('f.content'),
                render: (_, r) => (
                  <div className="follow-text">
                    <small className="muted num">{`${r.date} · ${t(`follow.${r.kind}` as Key)}`}</small>
                    <p>{r.content}</p>
                  </div>
                ),
              },
              {
                title: t('f.nextDate'),
                width: 130,
                render: (_, r) => r.nextDate && <span className={`num nowrap${view === 'due' ? ' due late' : ''}`}>{r.nextDate}</span>,
              },
              { title: t('follow.by'), width: 130, render: (_, r) => <Person name={r.createdByName} /> },
              { title: t('f.owner'), width: 130, render: (_, r) => <Person name={r.ownerName} /> },
            ]}
          />
        )}
      </div>
    </>
  );
}
