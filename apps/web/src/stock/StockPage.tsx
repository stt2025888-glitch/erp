import { useState } from 'react';
import { HourglassOutlined, QrcodeOutlined, SwapOutlined } from '@ant-design/icons';
import { Button, Drawer, Form, InputNumber, Modal, Input, Radio, Result, Select, Skeleton, Table, Tabs } from 'antd';
import { keepPreviousData, useQuery } from '@tanstack/react-query';
import { Link } from 'react-router';
import { PRODUCT_TYPES, type StockKind } from '@erp/shared';
import { api, newId, useCan, useLookups, useMe, type Row } from '../api';
import { FailureAlert, useSubmit } from '../forms';
import { errorText, localName, useI18n } from '../i18n';
import { ListPage, OpenLink } from '../ListPage';
import { localToday } from '../sales/common';
import { grouped, Info, ProductMark, TitleCell } from '../ui';
import { BatchStatusTag, groupBalances, Quantity, StockKindTag } from './common';

const SHOW = ['low', 'short', 'hold', 'all'] as const;

/** 现存量:每个产品有多少、能用多少、留了多少。成本只有有权限的人看得到 */
export function StockPage() {
  const { t, locale } = useI18n();
  const base = useMe().data!.company.baseCurrencyCode;
  const showCost = useCan()('stock.cost');
  const warehouses = (useLookups().data?.warehouses ?? []).filter((w) => w.active);
  return (
    <ListPage
      exportAs="stock"
      title={t('stock')}
      name={t('stock')}
      url="/stock/products"
      search={t('stock.search')}
      emptyText={t('stock.empty')}
      tools={() => (
        <>
          <Link to="/stock-report">
            <Button icon={<SwapOutlined />}>{t('stock-report')}</Button>
          </Link>
          <Link to="/stock-aging">
            <Button icon={<HourglassOutlined />}>{t('stock-aging')}</Button>
          </Link>
          <Link to="/labels">
            <Button icon={<QrcodeOutlined />}>{t('labels')}</Button>
          </Link>
        </>
      )}
      filters={({ params, change, data }) => (
        <>
          <Select
            allowClear
            aria-label={t('f.warehouseId')}
            placeholder={t('f.warehouseId')}
            style={{ minWidth: 150 }}
            value={params.get('warehouseId')}
            onChange={(warehouseId?: string) => change({ warehouseId: warehouseId ?? null })}
            options={warehouses.map((w) => ({ value: w.id, label: `${w.code} ${localName(locale, w)}` }))}
          />
          <Select
            allowClear
            aria-label={t('f.type')}
            placeholder={t('f.type')}
            style={{ minWidth: 130 }}
            value={params.get('type')}
            onChange={(type?: string) => change({ type: type ?? null })}
            options={PRODUCT_TYPES.map((p) => ({ value: p, label: t(`type.${p}`) }))}
          />
          <Select
            aria-label={t('stock')}
            style={{ minWidth: 170 }}
            value={params.get('show') ?? 'in'}
            onChange={(show) => change({ show: show === 'in' ? null : show })}
            options={(['in', ...SHOW] as const).map((s) => ({ value: s, label: t(`stock.show.${s}`) }))}
          />
          {showCost && data?.value && (
            <span className="push muted num">{t('stock.totalValue', { value: grouped(data.value), base })}</span>
          )}
        </>
      )}
      columns={({ params }) => [
        {
          title: t('f.product'),
          render: (_, r) => (
            <OpenLink id={r.id}>
              <TitleCell mark={<ProductMark type={r.type} />} title={localName(locale, r)} sub={[r.code, r.spec].filter(Boolean).join(' · ')} />
            </OpenLink>
          ),
        },
        {
          title: t('stock.available'),
          align: 'right',
          width: 150,
          render: (_, r) => (
            <span className={r.available.startsWith('-') ? 'qty-out' : undefined}>
              <Quantity value={r.available} unit={r.unitCode} strong />
            </span>
          ),
        },
        { title: t('stock.usable'), align: 'right', width: 120, render: (_, r) => <Quantity value={r.usable} /> },
        { title: t('stock.reserved'), align: 'right', width: 120, render: (_, r) => <Quantity value={r.reserved} /> },
        { title: t('stock.hold'), align: 'right', width: 130, render: (_, r) => <Quantity value={r.hold} /> },
        // 看低于安全库存的产品时,把安全库存列出来比
        params.get('show') === 'low'
          ? { title: t('f.minStock'), align: 'right', width: 120, render: (_, r) => <Quantity value={r.minStock} strong /> }
          : { title: t('stock.outside'), align: 'right', width: 120, render: (_, r) => <Quantity value={r.outside} /> },
        { title: t('stock.incoming'), align: 'right', width: 120, render: (_, r) => <Quantity value={r.incoming} /> },
        ...(showCost
          ? [
              {
                title: `${t('stock.value')} (${base})`,
                align: 'right' as const,
                width: 150,
                render: (_: unknown, r: Row) => <span className="num">{grouped(r.value)}</span>,
              },
            ]
          : []),
      ]}
    >
      {(id, { close }) => <StockDrawer key={id} id={id} onClose={close} />}
    </ListPage>
  );
}

function StockDrawer({ id, onClose }: { id: string; onClose: () => void }) {
  const { t, locale } = useI18n();
  const base = useMe().data!.company.baseCurrencyCode;
  const can = useCan();
  const [revaluing, setRevaluing] = useState(false);
  const record = useQuery({ queryKey: ['stock', 'product', id], queryFn: () => api('GET', `/stock/products/${id}`) });
  const row = record.data;
  return (
    <Drawer
      open
      size={1080}
      className="record-drawer"
      onClose={onClose}
      title={
        row && (
          <TitleCell mark={<ProductMark type={row.type} />} title={localName(locale, row)} sub={[row.code, row.spec].filter(Boolean).join(' · ')} />
        )
      }
      footer={
        <div className="drawer-foot">
          <div className="first">
            {can('stock.cost') && row && row.averageCost !== null && (
              <Button onClick={() => setRevaluing(true)}>{t('stock.revalue')}</Button>
            )}
          </div>
          <Button onClick={onClose}>{t('act.close')}</Button>
        </div>
      }
    >
      {record.error ? (
        <Result status="warning" title={errorText(t, record.error.message)} />
      ) : !row ? (
        <Skeleton active />
      ) : (
        <>
          <section className="form-card">
            <dl className="infos tight">
              <Info label={t('stock.available')}>
                <Quantity value={row.available} unit={row.unitCode} strong />
              </Info>
              <Info label={t('stock.usable')}>
                <Quantity value={row.usable} />
              </Info>
              <Info label={t('stock.reserved')}>
                <Quantity value={row.reserved} />
              </Info>
              <Info label={t('stock.hold')}>
                <Quantity value={row.hold} />
              </Info>
              <Info label={t('stock.outside')}>
                <Quantity value={row.outside} />
              </Info>
              <Info label={t('stock.incoming')}>
                <Quantity value={row.incoming} />
              </Info>
              {row.minStock && (
                <Info label={t('f.minStock')}>
                  <Quantity value={row.minStock} />
                </Info>
              )}
              {row.value !== undefined && (
                <>
                  <Info label={`${t('stock.value')} (${base})`}>
                    <span className="num">{grouped(row.value)}</span>
                  </Info>
                  <Info label={`${t('stock.averageCost')} (${base})`}>
                    {row.averageCost && <span className="num">{grouped(row.averageCost)}</span>}
                  </Info>
                </>
              )}
            </dl>
          </section>
          <Tabs
            items={[
              { key: 'where', label: t('stock.where'), children: <Where row={row} /> },
              { key: 'moves', label: t('stock.moves'), children: <Moves id={id} /> },
              ...(row.trackBatch ? [{ key: 'batches', label: t('stock.batches'), children: <Batches row={row} /> }] : []),
              { key: 'reservations', label: t('stock.reservations'), children: <Reservations row={row} /> },
            ]}
          />
        </>
      )}
      {revaluing && row && <Revalue row={row} base={base} onClose={() => setRevaluing(false)} />}
    </Drawer>
  );
}

function Where({ row }: { row: Row }) {
  const { t } = useI18n();
  return (
    <div className="panel">
      <Table
        size="small"
        rowKey="key"
        pagination={false}
        dataSource={groupBalances(row.balances)}
        locale={{ emptyText: t('stock.noBalances') }}
        columns={[
          { title: t('f.locationId'), render: (_, b) => <b>{`${b.location.warehouse.code} / ${b.location.code}`}</b> },
          ...(row.trackBatch
            ? [
                { title: t('f.batchNo'), dataIndex: 'batchNo' },
                { title: t('f.batchStatus'), render: (_: unknown, b: Row) => <BatchStatusTag status={b.status} /> },
              ]
            : []),
          ...(row.trackSerial
            ? [{ title: t('f.serials'), render: (_: unknown, b: Row) => <SerialList serials={b.serials} /> }]
            : []),
          {
            title: t('f.stockQuantity'),
            align: 'right' as const,
            render: (_: unknown, b: Row) => <Quantity value={b.quantity} unit={row.unitCode} strong />,
          },
        ]}
      />
    </div>
  );
}

/** 序列号多时先收起 */
export function SerialList({ serials }: { serials: string[] }) {
  const { t } = useI18n();
  const [all, setAll] = useState(false);
  if (serials.length <= 6 || all) return <span className="serials">{serials.join(', ')}</span>;
  return (
    <span className="serials">
      {serials.slice(0, 5).join(', ')}{' '}
      <Button type="link" size="small" onClick={() => setAll(true)}>
        {t('stock.serialCount', { n: serials.length })}
      </Button>
    </span>
  );
}

export function Moves({ id }: { id: string }) {
  const { t } = useI18n();
  const base = useMe().data!.company.baseCurrencyCode;
  const showCost = useCan()('stock.cost');
  const [size, setSize] = useState(20);
  const list = useQuery({
    queryKey: ['stock', 'moves', id, size],
    queryFn: () => api<{ items: Row[]; more: boolean }>('GET', `/stock/moves?productId=${id}&pageSize=${size}`),
    placeholderData: keepPreviousData,
  });
  return (
    <div className="panel">
      <Table<Row>
        size="small"
        rowKey={(m) => `${m.documentId}-${m.position}-${m.locationId}-${m.batchNo}-${m.quantity}`}
        pagination={false}
        loading={list.isPending}
        dataSource={list.data?.items}
        scroll={{ x: 'max-content' }}
        columns={[
          { title: t('f.date'), width: 110, render: (_, m) => <span className="num nowrap">{m.document.date}</span> },
          {
            title: t('f.documentCode'),
            render: (_, m) => (
              <span className="tags">
                <Link to={`/stock-documents?open=${m.documentId}`}>{m.document.code}</Link>
                <StockKindTag kind={m.document.kind as StockKind} reversal={m.document.reversalOfId !== null} />
              </span>
            ),
          },
          { title: t('f.sourceCode'), render: (_, m) => [m.document.sourceCode, m.document.partnerName].filter(Boolean).join(' · ') },
          { title: t('f.locationId'), render: (_, m) => m.locationId && `${m.warehouseCode} / ${m.locationCode}` },
          {
            title: t('f.batchNo'),
            render: (_, m) => [m.batchNo, m.serials.length > 0 && m.serials.slice(0, 3).join(', ') + (m.serials.length > 3 ? '…' : '')].filter(Boolean).join(' · '),
          },
          { title: t('f.stockQuantity'), align: 'right', render: (_, m) => <Quantity value={m.quantity} sign strong /> },
          ...(showCost
            ? [{ title: `${t('f.amount')} (${base})`, align: 'right' as const, render: (_: unknown, m: Row) => <span className="num">{grouped(m.amount)}</span> }]
            : []),
        ]}
        footer={
          list.data?.more
            ? () => (
                <Button type="link" onClick={() => setSize((s) => Math.min(100, s + 40))}>
                  {t('stock.more')}
                </Button>
              )
            : undefined
        }
      />
    </div>
  );
}

function Batches({ row }: { row: Row }) {
  const { t } = useI18n();
  const canInspect = useCan()('stock.edit');
  const [inspecting, setInspecting] = useState<Row | null>(null);
  return (
    <div className="panel">
      <Table<Row>
        size="small"
        rowKey="batchNo"
        pagination={false}
        dataSource={row.batches}
        columns={[
          { title: t('f.batchNo'), render: (_, b) => <b>{b.batchNo}</b> },
          { title: t('f.date'), render: (_, b) => <span className="num">{b.date}</span> },
          { title: t('f.sourceCode'), render: (_, b) => [b.sourceCode, b.partnerName].filter(Boolean).join(' · ') },
          { title: t('f.batchStatus'), render: (_, b) => <BatchStatusTag status={b.status} /> },
          { title: t('f.note'), dataIndex: 'note' },
          {
            width: 120,
            render: (_, b) =>
              canInspect && (
                <Button size="small" type={b.status === 'PENDING' ? 'primary' : 'default'} onClick={() => setInspecting(b)}>
                  {t('stock.inspect')}
                </Button>
              ),
          },
        ]}
      />
      {inspecting && <Inspect batch={inspecting} onClose={() => setInspecting(null)} />}
    </div>
  );
}

export function Inspect({ batch, onClose }: { batch: Row; onClose: () => void }) {
  const { t } = useI18n();
  const [form] = Form.useForm();
  const { submit, busy, failure } = useSubmit(form);
  return (
    <Modal
      open
      title={t('stock.inspectTitle', { name: batch.batchNo })}
      okText={t('act.save')}
      okButtonProps={{ loading: busy }}
      onOk={() => form.submit()}
      onCancel={onClose}
    >
      <FailureAlert code={failure === 'validation' ? null : failure} />
      <Form
        form={form}
        layout="vertical"
        initialValues={{ status: batch.status === 'PENDING' ? 'PASSED' : batch.status, note: batch.note }}
        onFinish={async (v: Row) => {
          const input = { ...v, productId: batch.productId, batchNo: batch.batchNo, version: batch.version };
          if (await submit(null, v, () => api('POST', '/stock/batches/inspect', input))) onClose();
        }}
      >
        <Form.Item name="status" label={t('f.batchStatus')}>
          <Radio.Group
            options={(['PASSED', 'REJECTED'] as const).map((s) => ({ value: s, label: t(`stock.batch.${s}`) }))}
            optionType="button"
          />
        </Form.Item>
        <Form.Item name="note" label={t('f.note')}>
          <Input.TextArea autoSize={{ minRows: 2, maxRows: 5 }} maxLength={500} />
        </Form.Item>
      </Form>
    </Modal>
  );
}

function Reservations({ row }: { row: Row }) {
  const { t } = useI18n();
  const canOrder = useCan()('order.view');
  return (
    <div className="panel">
      <Table<Row>
        size="small"
        rowKey="salesLineId"
        pagination={false}
        dataSource={row.reservations}
        locale={{ emptyText: t('stock.noReservations') }}
        columns={[
          {
            title: t('f.orderId'),
            render: (_, r) => (canOrder ? <Link to={`/orders?open=${r.orderId}`}>{r.orderCode}</Link> : r.orderCode),
          },
          { title: t('f.deliveryDate'), render: (_, r) => <span className="num">{r.deliveryDate}</span> },
          { title: t('f.reservedQuantity'), align: 'right', render: (_, r) => <Quantity value={r.quantity} unit={row.unitCode} strong /> },
        ]}
      />
    </div>
  );
}

function Revalue({ row, base, onClose }: { row: Row; base: string; onClose: () => void }) {
  const { t } = useI18n();
  const [form] = Form.useForm();
  const [id] = useState(newId);
  const { submit, busy, failure } = useSubmit(form);
  return (
    <Modal
      open
      title={t('stock.revalue')}
      okText={t('stock.post')}
      okButtonProps={{ loading: busy }}
      onOk={() => form.submit()}
      onCancel={onClose}
    >
      <FailureAlert code={failure === 'validation' ? null : failure} />
      <p>
        {t('stock.revalueText', {
          quantity: grouped(String(Number(row.onHand) + Number(row.outside))),
          unit: row.unitCode,
          cost: `${grouped(row.averageCost)} ${base}`,
        })}
      </p>
      <Form
        form={form}
        layout="vertical"
        onFinish={(v: Row) =>
          submit(null, v, () =>
            api('POST', '/stock/documents', {
              id,
              kind: 'REVALUE',
              date: localToday(),
              remark: v.remark,
              lines: [{ productId: row.id, unitCost: v.lines[0].unitCost }],
            }),
          ).then((done) => done && onClose())
        }
      >
        <Form.Item name={['lines', 0, 'unitCost']} label={`${t('stock.newCost')} (${base})`} required>
          <InputNumber stringMode controls={false} style={{ width: '100%' }} autoFocus />
        </Form.Item>
        <Form.Item name="remark" label={t('f.reason')} required>
          <Input maxLength={500} />
        </Form.Item>
      </Form>
    </Modal>
  );
}
