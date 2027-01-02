import { useEffect, useState } from 'react';
import { SearchOutlined } from '@ant-design/icons';
import { Alert, Empty, Input, Result, Spin, Table } from 'antd';
import { useQuery } from '@tanstack/react-query';
import { Link, useSearchParams } from 'react-router';
import type { StockKind } from '@erp/shared';
import { api, type Row } from '../api';
import { errorText, localName, useI18n } from '../i18n';
import { Quantity, StockKindTag } from '../stock/common';
import { PageHead, ProductMark, TitleCell } from '../ui';

/** 追溯:输入批次号或序列号,看它从哪里来、用到哪里去 */
export function TracePage() {
  const { t, locale } = useI18n();
  const [params, setParams] = useSearchParams();
  const [typed, setTyped] = useState(params.get('q') ?? params.get('batchNo') ?? params.get('serialNo') ?? '');
  const q = params.get('q') ?? '';
  const productId = params.get('productId');
  useEffect(() => {
    if (typed.trim() === (q || params.get('batchNo') || params.get('serialNo') || '')) return;
    const timer = setTimeout(() => setParams(typed.trim() ? { q: typed.trim() } : {}), 300);
    return () => clearTimeout(timer);
    // 只在输入变化时重新计时
  }, [typed]);
  const matches = useQuery({ queryKey: ['stock', 'trace-search', q], queryFn: () => api<Row[]>('GET', `/stock/trace/search?q=${encodeURIComponent(q)}`), enabled: q !== '' });
  const pick = (m: Row) => setParams({ productId: m.product.id, ...(m.serialNo ? { serialNo: m.serialNo } : { batchNo: m.batchNo }) });
  const only = matches.data?.length === 1 ? matches.data[0] : undefined;
  useEffect(() => {
    if (only) pick(only);
  }, [only]);
  return (
    <>
      <PageHead title={t('trace')} note={t('trace.hint')} />
      <div className="panel">
        <div className="panel-tools">
          <Input
            allowClear
            autoFocus
            prefix={<SearchOutlined style={{ color: '#a3b0be' }} />}
            placeholder={t('trace.search')}
            aria-label={t('ui.search')}
            style={{ width: 340 }}
            value={typed}
            onChange={(e) => setTyped(e.target.value)}
          />
        </div>
        {productId ? (
          <Trace query={params.toString()} />
        ) : q ? (
          <Table<Row>
            className="clickable"
            rowKey={(m) => `${m.product.id}|${m.batchNo}|${m.serialNo}`}
            loading={matches.isPending}
            pagination={false}
            dataSource={matches.data}
            locale={{ emptyText: t('trace.none') }}
            onRow={(m) => ({ onClick: () => pick(m) })}
            columns={[
              { title: t('f.product'), render: (_, m) => <TitleCell mark={<ProductMark type={m.product.type} />} title={localName(locale, m.product)} sub={m.product.code} /> },
              { title: t('f.batchNo'), dataIndex: 'batchNo' },
              { title: t('f.serials'), dataIndex: 'serialNo' },
            ]}
          />
        ) : (
          <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description={t('trace.start')} style={{ padding: '40px 0' }} />
        )}
      </div>
    </>
  );
}

function Trace({ query }: { query: string }) {
  const { t } = useI18n();
  const found = useQuery({ queryKey: ['stock', 'trace', query], queryFn: () => api('GET', `/stock/trace?${query}`) });
  if (found.error) return <Result status="warning" title={errorText(t, found.error.message)} />;
  if (!found.data) return <Spin style={{ display: 'block', padding: 40 }} />;
  const { sources, uses, truncated } = found.data as Row;
  return (
    <div className="panel-pad">
      {truncated && <Alert type="warning" showIcon style={{ marginBottom: 16 }} title={t('trace.truncated')} />}
      <h2 className="trace-head">{t('trace.sources')}</h2>
      <Tree nodes={sources} empty={t('trace.noSources')} />
      <h2 className="trace-head">{t('trace.uses')}</h2>
      <Tree nodes={uses} empty={t('trace.noUses')} />
    </div>
  );
}

const keysOf = (nodes: Row[]): string[] => nodes.flatMap((n) => [n.key, ...keysOf(n.children ?? [])]);

function Tree({ nodes, empty }: { nodes: Row[]; empty: string }) {
  const { t, locale } = useI18n();
  if (nodes.length === 0) return <p className="muted">{empty}</p>;
  return (
    <Table<Row>
      size="small"
      rowKey="key"
      className="read-table"
      pagination={false}
      dataSource={nodes}
      scroll={{ x: 'max-content' }}
      expandable={{ defaultExpandedRowKeys: keysOf(nodes), indentSize: 26 }}
      columns={[
        {
          title: t('trace.step'),
          render: (_, n) =>
            n.document ? (
              <span className="tags" style={{ display: 'inline-flex' }}>
                <StockKindTag kind={n.document.kind as StockKind} />
                <Link to={`/stock-documents?open=${n.document.id}`}>{n.document.code}</Link>
                {n.document.sourceCode && <span className="muted">{n.document.sourceCode}</span>}
              </span>
            ) : (
              <span style={{ display: 'inline-block', verticalAlign: 'middle' }}>
                <TitleCell title={localName(locale, n.lot)} sub={n.lot.productCode} />
              </span>
            ),
        },
        { title: t('f.batchNo'), render: (_, n) => n.lot?.batchNo },
        { title: t('f.serials'), render: (_, n) => <span className="ellipsis" title={n.lot?.serials.join(', ')}>{n.lot?.serials.join(', ')}</span> },
        { title: t('f.stockQuantity'), align: 'right', render: (_, n) => n.lot && <Quantity value={n.lot.quantity} unit={n.lot.unitCode} /> },
        { title: t('trace.partner'), render: (_, n) => n.document?.partnerName },
        { title: t('f.date'), width: 120, render: (_, n) => <span className="num nowrap">{n.document?.date}</span> },
      ]}
    />
  );
}
