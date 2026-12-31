import { Button, Result, Skeleton } from 'antd';
import { keepPreviousData, useQueries, useQuery } from '@tanstack/react-query';
import { SEVERITIES, type QualityStatus } from '@erp/shared';
import { api, type Row } from '../api';
import { errorText, localName, useI18n } from '../i18n';
import { Person } from '../ui';
import { DueDate, QualityStatusTag, SeverityTag } from './common';

const LIVE = ['OPEN', 'PROCESSING', 'REVIEW'] as const;
type Page = { items: Row[]; total: number };

/** 急的排前面:先看期限,再看严重程度,最后看谁先来 */
const urgent = (a: Row, b: Row) =>
  (a.dueDate ?? '9999').localeCompare(b.dueDate ?? '9999') ||
  SEVERITIES.indexOf(a.severity) - SEVERITIES.indexOf(b.severity) ||
  a.code.localeCompare(b.code);

/** 看板:每个状态一栏。only 是“待我处理”或“已超期”,这时不列已结案的 */
export function Board({ query, only, onOpen, onMore, empty }: {
  /** 筛选条件,不含状态和页码 */
  query: string;
  only: '' | 'TODO' | 'OVERDUE';
  onOpen: (id: string, all: string[]) => void;
  onMore: (status: QualityStatus) => void;
  empty: React.ReactNode;
}) {
  const { t, locale } = useI18n();
  const load = (status: string, pageSize: number) => {
    const q = new URLSearchParams(query);
    q.set('status', status);
    q.set('pageSize', String(pageSize));
    return {
      queryKey: ['quality', 'board', q.toString()],
      queryFn: () => api<Page>('GET', `/quality/cases?${q}`),
      placeholderData: keepPreviousData,
    };
  };
  const statuses: QualityStatus[] = only ? [...LIVE] : [...LIVE, 'CLOSED'];
  const lists = useQueries({ queries: statuses.map((s) => ({ ...load(s, s === 'CLOSED' ? 8 : 100), enabled: !only })) });
  const some = useQuery({ ...load(only || 'TODO', 100) });
  const mine = useQuery(load('TODO', 100));

  const parts = only ? [some] : lists;
  const failed = parts.find((p) => p.error);
  if (failed) {
    return (
      <div className="panel">
        <Result
          status="warning"
          title={t('ui.loadFailed')}
          subTitle={errorText(t, failed.error!.message)}
          extra={<Button onClick={() => parts.forEach((p) => void p.refetch())}>{t('act.retry')}</Button>}
        />
      </div>
    );
  }
  if (parts.some((p) => !p.data)) return <Skeleton active />;

  const yours = new Set(mine.data?.items.map((r) => r.id));
  const columns = statuses.map((status, i) => {
    const found = only ? some.data!.items.filter((r) => r.status === status) : lists[i]!.data!.items;
    return {
      status,
      items: status === 'CLOSED' ? found : [...found].sort(urgent),
      total: only ? found.length : lists[i]!.data!.total,
    };
  });
  if (columns.every((c) => c.total === 0)) return <div className="panel">{empty}</div>;
  const order = columns.flatMap((c) => c.items.map((r) => r.id as string));

  return (
    <div className="board" style={{ gridTemplateColumns: `repeat(${columns.length}, minmax(0, 1fr))` }}>
      {columns.map((c) => (
        <section key={c.status} className={`board-column is-${c.status}`} aria-label={t(`quality.status.${c.status}`)}>
          <h2>
            <QualityStatusTag status={c.status} />
            <span className="num">{c.total}</span>
          </h2>
          {c.items.length === 0 && <p className="board-none">{t('quality.board.none')}</p>}
          {c.items.map((r) => (
            <a
              key={r.id}
              className={`board-card${yours.has(r.id) ? ' yours' : ''}`}
              href={`?open=${r.id}`}
              onClick={(e) => {
                if (e.metaKey || e.ctrlKey) return;
                e.preventDefault();
                onOpen(r.id, order);
              }}
            >
              <span className="board-line">
                <SeverityTag severity={r.severity} />
                <small>{localName(locale, { nameZh: r.defectTypeZh, nameEn: r.defectTypeEn })}</small>
                {yours.has(r.id) && <em>{t('quality.next.you')}</em>}
              </span>
              <b>{r.title}</b>
              <small>
                {r.customerName}
                {r.productCode && <span>{localName(locale, { nameZh: r.productNameZh, nameEn: r.productNameEn })}</span>}
              </small>
              <span className="board-line board-foot">
                {r.assigneeName ? <Person name={r.assigneeName} /> : <small className="num">{r.code}</small>}
                <DueDate row={r} />
              </span>
            </a>
          ))}
          {c.total > c.items.length && (
            <Button type="link" onClick={() => onMore(c.status)}>
              {t('quality.similarMore', { n: c.total - c.items.length })}
            </Button>
          )}
        </section>
      ))}
    </div>
  );
}
