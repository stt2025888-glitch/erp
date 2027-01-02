import { Button, Table } from 'antd';
import { useQuery } from '@tanstack/react-query';
import { Link } from 'react-router';
import { api, type Row } from '../api';
import { useI18n } from '../i18n';
import { StockKindTag } from './common';

/** 一张来源单据(采购单、发货单、生产单)产生的全部出入库单 */
export function SourceDocuments({ sourceId, empty, onReverse }: { sourceId: string; empty: string; onReverse?: (doc: Row) => void }) {
  const { t } = useI18n();
  const list = useQuery({
    queryKey: ['stock', 'source', sourceId],
    queryFn: () => api<{ items: Row[] }>('GET', `/stock/documents?sourceId=${sourceId}&pageSize=100`),
  });
  return (
    <div className="panel">
      <Table<Row>
        size="small"
        rowKey="id"
        pagination={false}
        loading={list.isPending}
        dataSource={list.data?.items}
        locale={{ emptyText: empty }}
        columns={[
          { title: t('f.documentCode'), width: 150, render: (_, d) => <Link to={`/stock-documents?open=${d.id}`}>{d.code}</Link> },
          { title: t('f.date'), width: 110, render: (_, d) => <span className="num nowrap">{d.date}</span> },
          {
            title: t('f.stockKind'),
            width: 200,
            render: (_, d) => (
              <span className="tags">
                <StockKindTag kind={d.kind} reversal={d.reversalOfId !== null} />
                {d.reversed && <span className="muted">{t('stock.reversed')}</span>}
              </span>
            ),
          },
          {
            title: t('stock.lines'),
            render: (_, d) =>
              d.productCount > d.products.length ? t('stock.products', { names: d.products.join(', '), n: d.productCount }) : d.products.join(', '),
          },
          { title: t('f.stockRemark'), dataIndex: 'remark' },
          { title: t('f.user'), width: 100, dataIndex: 'createdByName' },
          ...(onReverse
            ? [
                {
                  width: 80,
                  render: (_: unknown, d: Row) =>
                    !d.reversed &&
                    d.reversalOfId === null && (
                      <Button size="small" danger onClick={() => onReverse(d)}>
                        {t('stock.reverse')}
                      </Button>
                    ),
                },
              ]
            : []),
        ]}
      />
    </div>
  );
}
