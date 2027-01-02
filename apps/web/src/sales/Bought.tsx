import { useState } from 'react';
import { Button, Skeleton, Table } from 'antd';
import { useQuery } from '@tanstack/react-query';
import { Link, useNavigate } from 'react-router';
import { api, useCan, type Row } from '../api';
import { localName, useI18n } from '../i18n';
import { grouped, ProductMark, TitleCell } from '../ui';
import { localToday } from './common';
import type { SalesStart } from './SalesDrawer';

/** 客户:买过哪些产品,勾选后再下一单。产品:哪些客户买过 */
export function Bought({ by, id, active }: { by: 'customerId' | 'productId'; id: string; active: boolean }) {
  const { t, locale } = useI18n();
  const can = useCan();
  const navigate = useNavigate();
  const [picked, setPicked] = useState<React.Key[]>([]);
  const today = localToday();
  const list = useQuery({ queryKey: ['related', 'bought', by, id, today], queryFn: () => api<Row[]>('GET', `/sales-stats/bought?${by}=${id}&today=${today}`) });
  if (!list.data) return <Skeleton active />;
  const products = by === 'customerId';
  const canOrder = products && active && can('order.edit');
  const again = () => {
    const start: SalesStart = { customerId: id, products: list.data.filter((r) => picked.includes(r.key)).map((r) => r.product) };
    void navigate('/orders?open=new', { state: { start } });
  };
  return (
    <section className="form-card">
      <h2>{t(products ? 'bought.products' : 'bought.customers')}</h2>
      <p className="muted">{t('bought.hint')}</p>
      {canOrder && list.data.length > 0 && (
        <Button disabled={picked.length === 0} style={{ marginBottom: 14 }} onClick={again}>
          {t('bought.again', { n: picked.length })}
        </Button>
      )}
      {list.data.length === 0 ? (
        <p className="muted">{t('bought.none')}</p>
      ) : (
        <Table
          size="small"
          rowKey="key"
          dataSource={list.data}
          pagination={{ pageSize: 20, hideOnSinglePage: true, showSizeChanger: false }}
          scroll={{ x: 'max-content' }}
          rowSelection={canOrder ? { selectedRowKeys: picked, onChange: setPicked, getCheckboxProps: (r: Row) => ({ disabled: !r.product.active }) } : undefined}
          columns={[
            {
              title: t(products ? 'f.product' : 'f.customerId'),
              render: (_, r) =>
                products ? (
                  <TitleCell title={localName(locale, r.product)} sub={[r.product.code, r.customerItemNo].filter(Boolean).join(' · ')} mark={<ProductMark type={r.product.type} imageId={r.product.imageId} />} />
                ) : (
                  <TitleCell title={r.customer.name} sub={r.customer.code} mark />
                ),
            },
            {
              title: t('bought.year'),
              align: 'right',
              render: (_, r) => (
                <>
                  <span className="num nowrap">{`${grouped(r.year)} ${r.unitCode}`}</span>
                  <small className={`block num nowrap ${Number(r.year) < Number(r.before) ? 'late' : 'muted'}`}>{t('bought.before', { n: grouped(r.before) })}</small>
                </>
              ),
            },
            { title: t('bought.total'), align: 'right', render: (_, r) => <><span className="num nowrap">{`${grouped(r.quantity)} ${r.unitCode}`}</span><small className="block muted">{t('bought.times', { n: r.times })}</small></> },
            {
              title: t('bought.last'),
              render: (_, r) => (
                <>
                  <b className="num nowrap">{`${grouped(r.unitPrice)} ${r.currencyCode}`}</b>
                  <small className="block num nowrap">
                    <Link to={`/orders?open=${r.orderId}`}>{r.code}</Link>
                    <span className="muted">{` · ${r.date}`}</span>
                  </small>
                </>
              ),
            },
          ]}
        />
      )}
    </section>
  );
}
