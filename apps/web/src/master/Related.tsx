import { PlusOutlined } from '@ant-design/icons';
import { Button, Skeleton } from 'antd';
import { useQueries, useQuery } from '@tanstack/react-query';
import { Link, useNavigate } from 'react-router';
import { SALES_KINDS, SALES_PERMISSION, type Permission, type QualityStatus, type SalesStatus } from '@erp/shared';
import { api, useCan, type Row } from '../api';
import { localName, useI18n, type Key } from '../i18n';
import { QualityStatusTag } from '../quality/common';
import { InquiryStatusTag } from '../sales/InquiriesPage';
import type { SalesStart } from '../sales/SalesDrawer';
import { itemsText, SampleStatusTag } from '../sales/SamplesPage';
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

/** 客户还没付的钱和信用额度占用,打开“往来”就看得到 */
function Balance({ id }: { id: string }) {
  const { t } = useI18n();
  const { data } = useQuery({ queryKey: ['balance', id], queryFn: () => api('GET', `/sales-receipts/balance/${id}`) });
  if (!data || (!data.credit && data.totals.length === 0)) return null;
  const { totals, credit } = data;
  const values = credit && { limit: grouped(credit.limit), used: grouped(credit.used ?? ''), currency: credit.currencyCode };
  return (
    <section className="form-card balance num">
      {totals.length > 0 && <b>{t('balance.outstanding', { amount: totals.map((x: Row) => `${grouped(x.outstanding)} ${x.currencyCode}`).join(' + ') })}</b>}
      {credit && <span className={credit.over ? 'late' : 'muted'}>{t(credit.used === null ? 'sales.creditNoRate' : credit.over ? 'balance.over' : 'balance.credit', values)}</span>}
    </section>
  );
}

/** 直接给这个客户做报价单或订单,交易条件会带出来 */
function NewDocument({ customerId }: { customerId: string }) {
  const { t } = useI18n();
  const can = useCan();
  const navigate = useNavigate();
  const kinds = SALES_KINDS.filter((k) => can(`${SALES_PERMISSION[k]}.edit`));
  if (kinds.length === 0) return null;
  const start: SalesStart = { customerId, products: [] };
  return (
    <div className="related-new">
      {kinds.map((k) => (
        <Button key={k} icon={<PlusOutlined />} onClick={() => void navigate(`/${k}?open=new`, { state: { start } })}>
          {t(`sales.new.${k}`)}
        </Button>
      ))}
    </div>
  );
}

/** 客户:他的报价、订单和质量反馈。产品:报过的价、BOM、用在哪里、质量反馈。只显示有权限看的 */
export function Related({ resource, id, active }: { resource: 'customers' | 'products'; id: string; active: boolean }) {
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
  const samples: Block = {
    title: 'samples',
    permission: 'sample.view',
    path: `/samples?status=ALL&${by}=${id}`,
    all: by === 'customerId' ? `/samples?status=ALL&customerId=${id}` : undefined,
    row: (r) => ({
      to: `/samples?open=${r.id}`,
      main: by === 'customerId' ? itemsText(r.items, locale) : r.customerName,
      sub: dot(r.code, r.date, r.trackingNo),
      push: <SampleStatusTag status={r.status} />,
    }),
  };
  const inquiries: Block = {
    title: 'inquiries',
    permission: 'inquiry.view',
    path: `/inquiries?status=ALL&customerId=${id}`,
    all: `/inquiries?status=ALL&customerId=${id}`,
    row: (r) => ({
      to: `/inquiries?open=${r.id}`,
      main: r.need,
      sub: dot(r.code, r.date),
      push: <InquiryStatusTag status={r.status} />,
    }),
  };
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
      ? [sales('orders'), sales('quotations'), inquiries, samples, quality]
      : [sales('orders'), sales('quotations'), bom('related.boms', 'productId'), bom('related.usedIn', 'componentId', `/boms?componentId=${id}`), samples, quality]
  ).filter((b) => can(b.permission));

  const lists = useQueries({
    queries: blocks.map((b) => ({
      queryKey: ['related', b.path],
      queryFn: () => api<{ items: Row[]; total: number }>('GET', `${b.path}&pageSize=${SIZE}`),
    })),
  });
  if (lists.some((l) => l.isPending)) return <Skeleton active />;
  const create = resource === 'customers' && active && <NewDocument customerId={id} />;
  if (lists.every((l) => !l.data?.total)) {
    return (
      <>
        {create}
        <p className="muted">{t('related.none')}</p>
      </>
    );
  }
  const cards = blocks.map((b, i) => {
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
  return (
    <>
      {create}
      {resource === 'customers' && can('order.view') && <Balance id={id} />}
      {cards}
    </>
  );
}
