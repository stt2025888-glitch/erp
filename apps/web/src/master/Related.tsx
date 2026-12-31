import { Skeleton } from 'antd';
import { useQueries } from '@tanstack/react-query';
import { Link } from 'react-router';
import type { Permission, QualityStatus, SalesStatus } from '@erp/shared';
import { api, useCan, type Row } from '../api';
import { localName, useI18n, type Key } from '../i18n';
import { QualityStatusTag } from '../quality/common';
import { SalesStatusTag } from '../sales/common';
import { grouped } from '../ui';

interface Block {
  title: Key;
  permission: Permission;
  path: string;
  /** 看全部时去哪里;没有对应筛选的页面就不写 */
  all?: string;
  row: (r: Row) => { to: string; main: string; sub: string; push: React.ReactNode };
}

const SIZE = 6;

/** 客户:他的报价、订单和质量反馈。产品:报过的价、BOM、用在哪里、质量反馈。只显示有权限看的 */
export function Related({ resource, id }: { resource: 'customers' | 'products'; id: string }) {
  const { t, locale } = useI18n();
  const can = useCan();
  const by = resource === 'customers' ? 'customerId' : 'productId';
  const dot = (...parts: (string | null | undefined)[]) => parts.filter(Boolean).join(' · ');

  const sales = (kind: 'quotations' | 'orders'): Block => ({
    title: kind,
    permission: kind === 'orders' ? 'order.view' : 'quotation.view',
    path: `/sales/${kind}?${by}=${id}`,
    all: by === 'customerId' ? `/${kind}?customerId=${id}` : undefined,
    row: (r) => ({
      to: `/${kind}?open=${r.id}`,
      main:
        by === 'customerId'
          ? `${grouped(r.total)} ${r.currencyCode}`
          : r.lines.map((l: Row) => `${grouped(l.quantity)} ${l.unitCode} @ ${grouped(l.unitPrice)} ${r.currencyCode}`).join(', '),
      sub: dot(r.code, r.date, by === 'customerId' ? r.customerRef : r.customerName),
      push: <SalesStatusTag status={r.status as SalesStatus} />,
    }),
  });
  const bom = (title: Key, filter: string, all?: string): Block => ({
    title,
    permission: 'bom.view',
    path: `/boms?${filter}=${id}`,
    all,
    row: (r) => ({
      to: `/boms?open=${r.id}`,
      main: localName(locale, r.product),
      sub: `${r.product.code} V${r.revision}`,
      push: <span className="code-chip">{t(`bom.status.${r.status}` as Key)}</span>,
    }),
  });
  const quality: Block = {
    title: 'quality-cases',
    permission: 'quality.view',
    path: `/quality/cases?${by}=${id}`,
    all: `/quality-cases?${by}=${id}`,
    row: (r) => ({
      to: `/quality-cases?open=${r.id}`,
      main: r.title,
      sub: dot(r.code, r.date),
      push: <QualityStatusTag status={r.status as QualityStatus} />,
    }),
  };
  const blocks = (
    resource === 'customers'
      ? [sales('orders'), sales('quotations'), quality]
      : [sales('orders'), sales('quotations'), bom('related.boms', 'productId'), bom('related.usedIn', 'componentId', `/boms?componentId=${id}`), quality]
  ).filter((b) => can(b.permission));

  const lists = useQueries({
    queries: blocks.map((b) => ({
      queryKey: ['related', b.path],
      queryFn: () => api<{ items: Row[]; total: number }>('GET', `${b.path}&pageSize=${SIZE}`),
    })),
  });
  if (lists.some((l) => l.isPending)) return <Skeleton active />;
  if (lists.every((l) => !l.data?.total)) return <p className="muted">{t('related.none')}</p>;
  return blocks.map((b, i) => {
    const data = lists[i]!.data;
    if (!data?.total) return null;
    return (
      <section className="form-card activity" key={b.title}>
        <div className="home-head">
          <h2>
            {t(b.title)} ({data.total})
          </h2>
          {resource === 'customers' && b.title === 'orders' && (
            <a href={`/print/statement/${id}`} target="_blank" rel="noreferrer">
              {t('statement')}
            </a>
          )}
          {b.all && data.total > SIZE && <Link to={b.all}>{t('home.all')}</Link>}
        </div>
        {data.items.map((r) => {
          const { to, main, sub, push } = b.row(r);
          return (
            <Link className="news" key={r.id} to={to}>
              <span className="news-text num">
                <b>{main}</b>
                <small>{sub}</small>
              </span>
              <span className="push">{push}</span>
            </Link>
          );
        })}
      </section>
    );
  });
}
