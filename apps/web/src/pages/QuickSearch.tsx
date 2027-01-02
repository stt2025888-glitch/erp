import { useEffect, useState } from 'react';
import { SearchOutlined } from '@ant-design/icons';
import { AutoComplete, Input } from 'antd';
import { keepPreviousData, useQuery } from '@tanstack/react-query';
import { useNavigate } from 'react-router';
import type { StockKind } from '@erp/shared';
import { api, useCan, type Row } from '../api';
import { localName, useI18n } from '../i18n';
import { ProductMark, TitleCell } from '../ui';

const SOURCES = [
  { key: 'inquiries', permission: 'inquiry.view', path: '/inquiries', all: ['status', 'ALL'] },
  { key: 'quotations', permission: 'quotation.view', path: '/sales/quotations' },
  { key: 'orders', permission: 'order.view', path: '/sales/orders' },
  { key: 'samples', permission: 'sample.view', path: '/samples', all: ['status', 'ALL'] },
  { key: 'shipments', permission: 'shipment.view', path: '/shipments' },
  { key: 'customer-returns', permission: 'shipment.view', path: '/customer-returns' },
  { key: 'bookings', permission: 'customs.view', path: '/bookings', all: ['status', 'all'] },
  { key: 'declarations', permission: 'customs.view', path: '/declarations', all: ['status', 'all'] },
  { key: 'letters-of-credit', permission: 'customs.view', path: '/letters-of-credit', all: ['status', 'all'] },
  { key: 'tax-invoices', permission: 'taxInvoice.view', path: '/tax-invoices', all: ['status', 'all'] },
  { key: 'quality-cases', permission: 'quality.view', path: '/quality/cases' },
  { key: 'purchase-orders', permission: 'purchase.view', path: '/purchase/orders' },
  { key: 'production-orders', permission: 'production.view', path: '/production/orders', all: ['status', 'all'] },
  { key: 'stock', permission: 'stock.view', path: '/stock/products', all: ['show', 'all'] },
  { key: 'stock-documents', permission: 'stock.view', path: '/stock/documents' },
  { key: 'customers', permission: 'customer.view', path: '/master/customers' },
  { key: 'suppliers', permission: 'supplier.view', path: '/master/suppliers' },
  { key: 'products', permission: 'product.view', path: '/master/products' },
  { key: 'boms', permission: 'bom.view', path: '/boms' },
] as const;

/** 一次搜索所有看得到的资料,选中就打开。能看到什么由后端按权限决定 */
export function QuickSearch() {
  const { t, locale } = useI18n();
  const can = useCan();
  const navigate = useNavigate();
  const [typed, setTyped] = useState('');
  const [q, setQ] = useState('');
  useEffect(() => {
    const timer = setTimeout(() => setQ(typed.trim()), 250);
    return () => clearTimeout(timer);
  }, [typed]);
  const sources = SOURCES.filter((s) => can(s.permission));
  const found = useQuery({
    queryKey: ['quick-search', q, sources.map((s) => s.key)],
    queryFn: () =>
      Promise.all(
        sources.map((s) => api<{ items: Row[] }>('GET', `${s.path}?${new URLSearchParams({ q, pageSize: '5', ...('all' in s && { [s.all[0]]: s.all[1] }) })}`)),
      ),
    enabled: q !== '',
    placeholderData: keepPreviousData,
  });
  if (sources.length === 0) return null;

  const names = sources.map((s) => t(s.key));
  const hintOf = (list: string[]) => t('home.search', { names: list.join(locale === 'zh' ? '、' : ', ') });
  const hint = hintOf(names);
  // 框里放不下全部,只写前几种;鼠标停上去看得到全部
  const shortHint = names.length > 4 ? hintOf(names.slice(0, 4)) + (locale === 'zh' ? '等' : '…') : hint;
  const title = (key: string, r: Row) => {
    const product = key === 'boms' ? r.product : key === 'products' || key === 'stock' || key === 'production-orders' ? r : null;
    if (key === 'quotations' || key === 'orders' || key === 'shipments' || key === 'customer-returns' || key === 'samples') return <TitleCell mark title={r.customerName} sub={r.code} />;
    if (key === 'bookings' || key === 'declarations') return <TitleCell mark title={r.customerName} sub={[r.code, r.declarationNo || r.blNo].filter(Boolean).join(' · ')} />;
    if (key === 'letters-of-credit') return <TitleCell mark title={r.customerName} sub={r.lcNo} />;
    if (key === 'tax-invoices') return <TitleCell mark title={r.supplierName} sub={r.invoiceNo} />;
    if (key === 'inquiries') return <TitleCell mark title={r.companyName} sub={r.code} />;
    if (key === 'quality-cases') return <TitleCell mark title={r.title} sub={`${r.code} · ${r.customerName}`} />;
    if (key === 'purchase-orders') return <TitleCell mark title={r.supplierName} sub={r.code} />;
    if (key === 'stock-documents') return <TitleCell mark title={r.code} sub={[t(`stock.kind.${r.kind as StockKind}`), r.date].join(' · ')} />;
    if (!product) return <TitleCell mark title={r.name} sub={r.code} />;
    return (
      <TitleCell
        mark={<ProductMark type={product.type} imageId={product.imageId} />}
        title={localName(locale, product)}
        sub={key === 'boms' ? `${product.code} V${r.revision}` : key === 'production-orders' ? `${r.code} · ${r.productCode}` : product.code}
      />
    );
  };
  const options =
    typed.trim() === ''
      ? []
      : sources.flatMap((s, i) => {
          const items = found.data?.[i]?.items ?? [];
          return items.length === 0
            ? []
            : [{ label: t(s.key), options: items.map((r) => ({ value: `/${s.key}?open=${r.id}`, label: title(s.key, r) })) }];
        });
  const settled = found.data && !found.isPlaceholderData && q === typed.trim();
  return (
    <AutoComplete
      className="quick-search"
      classNames={{ popup: { root: 'quick-search-popup' } }}
      value={typed}
      options={options}
      listHeight={420}
      defaultActiveFirstOption
      notFoundContent={typed.trim() !== '' && settled ? t('home.searchNone') : null}
      onSelect={(path) => void navigate(String(path))}
      // 用方向键移动时会传来网址,不能写进搜索框
      onChange={(v?: string) => !v?.startsWith('/') && setTyped(v ?? '')}
    >
      <Input
        size="large"
        allowClear
        aria-label={hint}
        title={hint}
        placeholder={shortHint}
        prefix={<SearchOutlined style={{ color: '#66788c' }} />}
      />
    </AutoComplete>
  );
}
