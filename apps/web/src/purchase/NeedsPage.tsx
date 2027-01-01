import { useState } from 'react';
import { App, Button, InputNumber, Result, Segmented, Table } from 'antd';
import { useQuery } from '@tanstack/react-query';
import dayjs from 'dayjs';
import { useNavigate } from 'react-router';
import { api, newId, useCan, type Row } from '../api';
import { useAction } from '../forms';
import { errorText, localName, useI18n } from '../i18n';
import { localToday } from '../sales/common';
import { Quantity } from '../stock/common';
import { grouped, PageHead, ProductMark, TitleCell } from '../ui';
import { SupplierSelect, type SupplierOption } from './common';

type Show = 'buy' | 'make' | 'all';

/**
 * 缺料:还没出货的订单和生产单还差什么。选中要买的,一次按供应商生成采购单草稿。
 * making 是给生产看的“要生产的”:没有采购价,每行可以直接开生产单。
 */
export function NeedsPage({ making }: { making?: boolean }) {
  const { t, locale } = useI18n();
  const { message } = App.useApp();
  const navigate = useNavigate();
  const can = useCan();
  const canEdit = can('purchase.edit');
  const act = useAction();
  const [show, setShow] = useState<Show>(making ? 'make' : 'buy');
  const [chosen, setChosen] = useState<string[]>([]);
  const [suppliers, setSuppliers] = useState<Record<string, string | null>>({});
  const [quantities, setQuantities] = useState<Record<string, string | null>>({});
  const [busy, setBusy] = useState(false);
  const needs = useQuery({ queryKey: ['purchase', 'needs', making], queryFn: () => api<Row[]>('GET', making ? '/production/needs' : '/purchase/needs') });
  const all = needs.data ?? [];
  const rows = all.filter((n) => show === 'all' || (n.shortage !== '0' && n.make === (show === 'make')));
  const supplierOf = (n: Row) => (n.id in suppliers ? suppliers[n.id] : (n.last?.supplierId ?? null));
  const selected = rows.filter((n) => chosen.includes(n.id));

  const create = async () => {
    if (selected.some((n) => !supplierOf(n))) return void message.warning(t('needs.pickSupplier'));
    setBusy(true);
    const groups = Map.groupBy(selected, (n) => supplierOf(n)!);
    const done = await act(async () => {
      for (const [supplierId, items] of groups) {
        // 直接买来卖的产品,只有一张订单要的话就对上那张订单,收货后自动留给它
        const demands = await Promise.all(items.map((n) => api<Row[]>('GET', `/purchase/options/demands/${n.id}`)));
        const [s] = await api<SupplierOption[]>('GET', `/purchase/options/suppliers?id=${supplierId}`);
        await api('POST', '/purchase/orders', {
          id: newId(),
          date: localToday(),
          supplierId,
          currencyCode: s!.currencyCode,
          paymentTermId: s!.paymentTermId,
          contactName: s!.contacts[0]?.name ?? '',
          deliveryDate: s!.leadTimeDays === null ? null : dayjs().add(s!.leadTimeDays, 'day').format('YYYY-MM-DD'),
          lines: items.map((n, i) => ({
            id: newId(),
            productId: n.id,
            quantity: quantities[n.id] ?? n.shortage,
            salesLineId: demands[i]!.length === 1 ? demands[i]![0]!.id : null,
            unitPrice: n.last?.supplierId === supplierId && n.last.currencyCode === s!.currencyCode ? n.last.unitPrice : '0',
          })),
        });
      }
    });
    setBusy(false);
    if (!done) return;
    void message.success(t('needs.created', { n: groups.size }));
    void navigate('/purchase-orders?status=DRAFT');
  };

  const buying = !making && canEdit && show === 'buy';
  return (
    <>
      <PageHead title={t(making ? 'production-needs' : 'purchase-needs')} note={t('needs.hint')} />
      <div className="panel">
        <div className="panel-tools">
          <Segmented<Show>
            value={show}
            onChange={(v) => {
              setShow(v);
              setChosen([]);
            }}
            options={(making ? (['make', 'all'] as const) : (['buy', 'make', 'all'] as const)).map((v) => ({ value: v, label: t(`needs.${v}`) }))}
          />
          {buying && (
            <span className="push tags">
              {selected.length > 0 && <span className="muted">{t('needs.selected', { n: selected.length })}</span>}
              <Button
                disabled={selected.length === 0}
                onClick={() => void navigate('/price-requests?open=new', { state: { lines: selected.map((n) => ({ productId: n.id, quantity: quantities[n.id] ?? n.shortage })) } })}
              >
                {t('rfq.ask')}
              </Button>
              <Button type="primary" disabled={selected.length === 0} loading={busy} onClick={() => void create()}>
                {t('needs.create')}
              </Button>
            </span>
          )}
        </div>
        {needs.error ? (
          <Result status="warning" title={errorText(t, needs.error.message)} />
        ) : (
          <Table<Row>
            className="needs-table"
            rowKey="id"
            loading={needs.isPending}
            dataSource={rows}
            pagination={{ pageSize: 50, hideOnSinglePage: true, showSizeChanger: false }}
            locale={{ emptyText: t('needs.none') }}
            scroll={{ x: 'max-content' }}
            rowSelection={buying ? { selectedRowKeys: chosen, onChange: (keys) => setChosen(keys as string[]) } : undefined}
            columns={[
              {
                title: t('f.product'),
                render: (_, n) => (
                  <TitleCell mark={<ProductMark type={n.type} />} title={localName(locale, n)} sub={[n.code, n.spec].filter(Boolean).join(' · ')} />
                ),
              },
              {
                title: t('needs.shortage'),
                align: 'right',
                render: (_, n) => (
                  <span className={n.shortage === '0' ? undefined : 'qty-out'}>
                    <Quantity value={n.shortage} unit={n.unitCode} strong />
                  </span>
                ),
              },
              {
                title: t('needs.needed'),
                align: 'right',
                render: (_, n) => (
                  <>
                    <Quantity value={n.needed} />
                    {n.minimum !== '0' && (
                      <small className="muted num nowrap" style={{ display: 'block' }}>{t('needs.minimum', { n: grouped(n.minimum) })}</small>
                    )}
                  </>
                ),
              },
              {
                title: t('needs.stock'),
                align: 'right',
                render: (_, n) => {
                  // 除了仓库里的,还有待检、在路上和在做的
                  const coming = ([['needs.pending', n.pending], ['stock.incoming', n.incoming], ['needs.making', n.making]] as const).filter(([, v]) => v !== '0');
                  return (
                    <>
                      <Quantity value={n.stock} />
                      {coming.map(([key, v]) => (
                        <small className="muted num nowrap" style={{ display: 'block' }} key={key}>{`${t(key)} ${grouped(v)}`}</small>
                      ))}
                    </>
                  );
                },
              },
              {
                title: t('needs.date'),
                render: (_, n) => (
                  <>
                    <span className="num nowrap">{n.date}</span>
                    <small className="muted needs-orders" title={n.orders.join(', ')}>{n.orders.join(', ')}</small>
                  </>
                ),
              },
              ...(can('production.edit') && show === 'make'
                ? [
                    {
                      width: 120,
                      render: (_: unknown, n: Row) => (
                        <Button size="small" type="primary" onClick={() => void navigate(`/production-orders?open=new&productId=${n.id}&quantity=${n.shortage}`)}>
                          {t('production.new')}
                        </Button>
                      ),
                    },
                  ]
                : []),
              ...(buying
                ? [
                    {
                      title: t('f.supplier'),
                      width: 210,
                      render: (_: unknown, n: Row) => (
                        <>
                          <SupplierSelect
                            style={{ width: 200 }}
                            aria-label={t('f.supplier')}
                            value={supplierOf(n)}
                            onChange={(id) => {
                              setSuppliers((s) => ({ ...s, [n.id]: id }));
                              if (id && !chosen.includes(n.id)) setChosen((c) => [...c, n.id]);
                            }}
                          />
                          {n.last && (
                            <small className="muted num nowrap" style={{ display: 'block' }}>
                              {t('purchase.lastPrice', { price: grouped(n.last.unitPrice), currency: n.last.currencyCode, date: n.last.date })}
                            </small>
                          )}
                        </>
                      ),
                    },
                    {
                      title: t('needs.order'),
                      width: 130,
                      render: (_: unknown, n: Row) => (
                        <InputNumber
                          stringMode
                          controls={false}
                          style={{ width: 120 }}
                          aria-label={t('needs.order')}
                          value={quantities[n.id] ?? n.shortage}
                          onChange={(v) => setQuantities((q) => ({ ...q, [n.id]: v === null ? null : String(v) }))}
                        />
                      ),
                    },
                  ]
                : []),
            ]}
          />
        )}
      </div>
    </>
  );
}
