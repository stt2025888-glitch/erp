import { useState } from 'react';
import { Button, Drawer, Result, Skeleton, Table, Tabs } from 'antd';
import { useQuery } from '@tanstack/react-query';
import { api, type Row } from '../api';
import { errorText, localName, useI18n } from '../i18n';
import { ListPage, OpenLink } from '../ListPage';
import { ShipForm } from '../shipping/DeliveryPage';
import { Quantity } from '../stock/common';
import { SourceDocuments } from '../stock/SourceDocuments';
import { DaysLeft, TitleCell } from '../ui';
import { SampleStatusTag } from './SamplesPage';

/** 仓库按样品单领样品。看不到收件人和地址 */
export function SampleStockPage() {
  const { t } = useI18n();
  return (
    <ListPage
      title={t('sample-stock')}
      name={t('sampleStock.name')}
      emptyText={t('sampleStock.empty')}
      url="/sample-stock"
      search={t('sampleStock.search')}
      status={{ label: t('sampleStock.open'), options: [{ value: 'all', label: t('ui.all') }] }}
      columns={() => [
        {
          title: t('f.customer'),
          render: (_, r) => (
            <OpenLink id={r.id}>
              <TitleCell mark title={r.customerName} sub={r.code} />
            </OpenLink>
          ),
        },
        {
          title: t('stock.lines'),
          render: (_, r) => (r.lineCount > r.products.length ? t('stock.products', { names: r.products.join(', '), n: r.lineCount }) : r.products.join(', ')),
        },
        { title: t('sampleStock.taken', { n: '' }), width: 150, render: (_, r) => <span className="num muted">{t('sampleStock.progress', { done: r.doneLines, total: r.lineCount })}</span> },
        { title: t('f.needBy'), width: 180, render: (_, r) => r.needBy && (r.status === 'PREPARING' ? <DaysLeft date={r.needBy} /> : <span className="num">{r.needBy}</span>) },
        { title: t('ui.status'), width: 120, render: (_, r) => <SampleStatusTag status={r.status} /> },
      ]}
    >
      {(id, { close }) => <SampleStockDrawer key={id} id={id} onClose={close} />}
    </ListPage>
  );
}

function SampleStockDrawer({ id, onClose }: { id: string; onClose: () => void }) {
  const { t, locale } = useI18n();
  const [posting, setPosting] = useState(false);
  const record = useQuery({ queryKey: ['sample-stock', id], queryFn: () => api('GET', `/sample-stock/${id}`), refetchOnWindowFocus: false });
  const row = record.data;
  const left: Row[] = row?.lines.filter((l: Row) => l.remaining !== '0') ?? [];
  if (row && posting) {
    return (
      <ShipForm
        optional
        shipment={{ ...row, lines: left.map((l) => ({ ...l, quantity: l.remaining })) }}
        url={`/sample-stock/${id}/take`}
        title={t('sampleStock.takeTitle', { name: `${row.code} ${row.customerName}` })}
        onClose={() => setPosting(false)}
      />
    );
  }
  return (
    <Drawer
      open
      size={900}
      className="record-drawer"
      onClose={onClose}
      title={row && `${row.code} ${row.customerName}`}
      extra={row && <SampleStatusTag status={row.status} />}
      footer={
        <div className="drawer-foot">
          <div className="first" />
          <Button onClick={onClose}>{t('act.close')}</Button>
          {left.length > 0 && (
            <Button type="primary" onClick={() => setPosting(true)}>
              {t('sampleStock.take')}
            </Button>
          )}
        </div>
      }
    >
      {record.error ? (
        <Result status="warning" title={errorText(t, record.error.message)} />
      ) : !row ? (
        <Skeleton active />
      ) : (
        <Tabs
          items={[
            {
              key: 'lines',
              label: t('stock.lines'),
              children: (
                <div className="panel">
                  <Table<Row>
                    size="small"
                    rowKey="id"
                    pagination={false}
                    dataSource={row.lines}
                    scroll={{ x: 'max-content' }}
                    columns={[
                      { title: t('f.product'), render: (_, l) => <TitleCell title={localName(locale, l)} sub={[l.productCode, l.spec, l.remark].filter(Boolean).join(' · ')} /> },
                      { title: t('f.salesQuantity'), align: 'right', render: (_, l) => <Quantity value={l.quantity} unit={l.unitCode} /> },
                      { title: t('sampleStock.left'), align: 'right', render: (_, l) => <Quantity value={l.remaining} unit={l.unitCode} strong /> },
                    ]}
                  />
                </div>
              ),
            },
            { key: 'moves', label: t('shipping.moves'), children: <SourceDocuments sourceId={id} empty={t('sampleStock.noMoves')} /> },
          ]}
        />
      )}
    </Drawer>
  );
}
