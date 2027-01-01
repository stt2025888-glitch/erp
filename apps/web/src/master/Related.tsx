import { PlusOutlined } from '@ant-design/icons';
import { Button, Skeleton } from 'antd';
import { useQueries, useQuery } from '@tanstack/react-query';
import { Link, useNavigate } from 'react-router';
import { SALES_KINDS, SALES_PERMISSION, type Permission, type QualityStatus, type SalesStatus } from '@erp/shared';
import { api, useCan, type Row } from '../api';
import { localName, useI18n, type Key } from '../i18n';
import { ProductionStatusTag } from '../production/common';
import { QualityStatusTag } from '../quality/common';
import { InquiryStatusTag } from '../sales/InquiriesPage';
import { ReturnStatusTag } from '../returns/common';
import type { SalesStart } from '../sales/SalesDrawer';
import { itemsText, SampleStatusTag } from '../sales/SamplesPage';
import { localToday, SalesStatusTag } from '../sales/common';
import { ShipmentStatusTag } from '../shipping/common';
import { grouped } from '../ui';
import { Balance } from './Balance';

interface Block {
  title: Key;
  permission: Permission;
  path: string;
  /** 看全部时去哪里;没有对应筛选的页面就不写 */
  all?: string;
  rowKey?: (r: Row) => string;
  row: (r: Row) => { to: string; main: string; sub: string; push: React.ReactNode };
}

const SIZE = 6;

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

/** 近一年向这家供应商买了多少、交货准不准时 */
function SupplierSummary({ id }: { id: string }) {
  const { t } = useI18n();
  const today = localToday();
  const { data } = useQuery({ queryKey: ['related', 'supplier', id, today], queryFn: () => api('GET', `/purchase/suppliers/${id}/summary?today=${today}`) });
  if (!data?.orders) return null;
  const due = data.onTime + data.late;
  return (
    <section className="form-card balance num">
      <b>{t('supplier.year', { n: data.orders, amount: `${grouped(data.amount)} ${data.baseCurrencyCode}` })}</b>
      {due > 0 && <span className={data.late > data.onTime ? 'late' : 'muted'}>{t('supplier.onTime', { n: data.onTime, total: due })}</span>}
      {data.returns > 0 && <span className="muted">{t('supplier.returns', { n: data.returns })}</span>}
    </section>
  );
}

/** 供应商还没付的钱 */
function Payable({ id }: { id: string }) {
  const { t } = useI18n();
  const { data } = useQuery({ queryKey: ['related', 'payable', id], queryFn: () => api('GET', `/finance/payables?supplierId=${id}&pageSize=1`) });
  const owed: Row[] = data?.totals.filter((x: Row) => x.owed !== '0') ?? [];
  if (!data) return null;
  return (
    <section className="form-card balance num">
      <b>{owed.length ? t('supplier.owed', { amount: owed.map((x) => `${grouped(x.owed)} ${x.currencyCode}`).join(' + ') }) : t('supplier.noOwed')}</b>
      {owed.length > 0 && <Link to={`/payables?supplierId=${id}`}>{t('home.all')}</Link>}
      <a href={`/print/supplier-statement/${id}`} target="_blank" rel="noreferrer">
        {t('statement')}
      </a>
    </section>
  );
}

/** 客户:他的报价、订单、发货、退货和质量反馈。供应商:采购单、买过的产品和欠款。产品:报过的价、各家采购价、生产、BOM、用在哪里。只显示有权限看的 */
export function Related({ resource, id, active }: { resource: 'customers' | 'products' | 'suppliers'; id: string; active: boolean }) {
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
  const shipments: Block = {
    title: 'shipments',
    permission: 'shipment.view',
    path: `/shipments?customerId=${id}`,
    all: `/shipments?customerId=${id}`,
    row: (r) => ({
      to: `/shipments?open=${r.id}`,
      main: `${grouped(r.total)} ${r.currencyCode}`,
      sub: dot(r.code, r.shippedOn ?? r.date, r.orders.join(', ')),
      push: <ShipmentStatusTag status={r.status} />,
    }),
  };
  const returns: Block = {
    title: 'customer-returns',
    permission: 'shipment.view',
    path: `/customer-returns?customerId=${id}`,
    row: (r) => ({
      to: `/customer-returns?open=${r.id}`,
      main: `${grouped(r.total)} ${r.currencyCode}`,
      sub: dot(r.code, r.date, r.reason),
      push: <ReturnStatusTag status={r.status} />,
    }),
  };
  const purchases: Block = {
    title: 'purchase-orders',
    permission: 'purchase.view',
    path: `/purchase/orders?supplierId=${id}`,
    all: `/purchase-orders?supplierId=${id}`,
    row: (r) => ({
      to: `/purchase-orders?open=${r.id}`,
      main: `${grouped(r.total)} ${r.currencyCode}`,
      sub: dot(r.code, r.date),
      push: <SalesStatusTag status={r.status as SalesStatus} />,
    }),
  };
  /** 产品:每家供应商最近的价格。供应商:买过的产品和最近的价格 */
  const prices: Block = {
    title: resource === 'products' ? 'supplier.prices' : 'supplier.products',
    permission: 'purchase.view',
    path: `/purchase/prices?${resource === 'products' ? 'productId' : 'supplierId'}=${id}`,
    rowKey: (r) => `${r.productId}${r.supplierId}`,
    row: (r) => ({
      to: `/purchase-orders?open=${r.orderId}`,
      main: resource === 'products' ? r.supplierName : localName(locale, r),
      sub: dot(resource === 'products' ? null : r.productCode, r.code, r.date, t('supplier.times', { n: r.count })),
      push: (
        <span className="num">
          <b>{`${grouped(r.unitPrice)} ${r.currencyCode}`}</b>
          <small className="muted block">{r.currencyCode === r.baseCurrencyCode ? `/ ${r.unitCode}` : `≈ ${grouped(r.base)} ${r.baseCurrencyCode} / ${r.unitCode}`}</small>
        </span>
      ),
    }),
  };
  const making: Block = {
    title: 'production-orders',
    permission: 'production.view',
    path: `/production/orders?status=all&productId=${id}`,
    row: (r) => ({
      to: `/production-orders?open=${r.id}`,
      main: `${grouped(r.finished)} / ${grouped(r.quantity)} ${r.unitCode}`,
      sub: dot(r.code, r.date, r.salesOrderCode),
      push: <ProductionStatusTag status={r.status} />,
    }),
  };
  const blocks = (
    resource === 'suppliers'
      ? [purchases, prices]
      : resource === 'customers'
      ? [sales('orders'), shipments, sales('quotations'), inquiries, samples, returns, quality]
      : [sales('orders'), sales('quotations'), prices, making, bom('related.boms', 'productId'), bom('related.usedIn', 'componentId', `/boms?componentId=${id}`), samples, quality]
  ).filter((b) => can(b.permission));

  const lists = useQueries({
    queries: blocks.map((b) => ({
      queryKey: ['related', b.path],
      queryFn: () => api<{ items: Row[]; total: number }>('GET', `${b.path}&pageSize=${SIZE}`),
    })),
  });
  if (lists.some((l) => l.isPending)) return <Skeleton active />;
  const create = (
    <>
      {resource === 'customers' && active && <NewDocument customerId={id} />}
      {resource === 'suppliers' && can('purchase.view') && <SupplierSummary id={id} />}
      {resource === 'suppliers' && can('payment.view') && <Payable id={id} />}
    </>
  );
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
            <Link className="news" key={b.rowKey?.(r) ?? r.id} to={to}>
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
      {resource === 'customers' && <Balance id={id} />}
      {cards}
    </>
  );
}
