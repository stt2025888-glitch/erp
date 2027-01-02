import { useRef, useState } from 'react';
import { DeleteOutlined, QrcodeOutlined } from '@ant-design/icons';
import { Alert, Button, Col, Drawer, Form, Input, Result, Row as GridRow, Skeleton, Table, Tabs } from 'antd';
import { useQuery } from '@tanstack/react-query';
import { Link } from 'react-router';
import { shipSchema } from '@erp/shared';
import { api, newId, type Row } from '../api';
import { FailureAlert, useSubmit } from '../forms';
import { errorText, localName, useI18n, type Key } from '../i18n';
import { ListPage, OpenLink } from '../ListPage';
import { DateItem, localToday } from '../sales/common';
import { Quantity, ReasonModal } from '../stock/common';
import { PickFields } from '../stock/Pick';
import { moveTo, pickInto, ScanBar, ScannedIndex, useStockOf, type Hit } from '../stock/Scan';
import { SourceDocuments } from '../stock/SourceDocuments';
import { grouped, Info, TitleCell } from '../ui';
import { ShipmentStatusTag } from './common';

/** 仓库配货出库:单证已经通知的发货单,按计划日期排。看不到售价 */
export function DeliveryPage() {
  const { t } = useI18n();
  const today = localToday();
  return (
    <ListPage
      title={t('deliveries')}
      name={t('delivery.name')}
      emptyText={t('delivery.empty')}
      url="/deliveries"
      search={t('delivery.search')}
      status={{
        label: t('delivery.open'),
        options: [
          { value: 'SHIPPED', label: t('shipping.status.SHIPPED') },
          { value: 'all', label: t('ui.all') },
        ],
      }}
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
        { title: t('f.cartons'), width: 90, align: 'right', render: (_, r) => r.cartons > 0 && <span className="num">{grouped(String(r.cartons))}</span> },
        {
          title: t('f.shipDate'),
          width: 180,
          render: (_, r) => (
            <span className="tags">
              <span className="num nowrap">{r.shippedOn ?? r.date}</span>
              {r.status === 'READY' && r.date < today && <span className="code-chip warn">{t('purchase.late')}</span>}
            </span>
          ),
        },
        { title: t('ui.status'), width: 140, render: (_, r) => <ShipmentStatusTag status={r.status} /> },
      ]}
    >
      {(id, { close }) => <DeliveryDrawer key={id} id={id} onClose={close} />}
    </ListPage>
  );
}

function DeliveryDrawer({ id, onClose }: { id: string; onClose: () => void }) {
  const { t, locale } = useI18n();
  const [posting, setPosting] = useState(false);
  const [reversing, setReversing] = useState<Row | null>(null);
  const record = useQuery({ queryKey: ['deliveries', id], queryFn: () => api('GET', `/deliveries/${id}`), refetchOnWindowFocus: false });
  const row = record.data;
  if (row && posting) return <ShipForm shipment={row} url={`/deliveries/${id}/ship`} title={t('delivery.shipTitle', { name: `${row.code} ${row.customerName}` })} onClose={() => setPosting(false)} />;
  return (
    <Drawer
      open
      size={1080}
      className="record-drawer"
      onClose={onClose}
      title={row && `${row.code} ${row.customerName}`}
      extra={row && <ShipmentStatusTag status={row.status} />}
      footer={
        <div className="drawer-foot">
          <div className="first" />
          <Button onClick={onClose}>{t('act.close')}</Button>
          {row && (
            <Link to={`/labels?kind=CARTON&shipment=${id}`}>
              <Button icon={<QrcodeOutlined />}>{t('label.kind.CARTON')}</Button>
            </Link>
          )}
          {row?.status === 'READY' && (
            <Button type="primary" onClick={() => setPosting(true)}>
              {t('delivery.ship')}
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
        <>
        {row.failed.length > 0 && <Alert type="error" showIcon style={{ marginBottom: 16 }} title={t('qc.deliveryFailed')} />}
        <Tabs
          items={[
            {
              key: 'lines',
              label: t('stock.lines'),
              children: (
                <>
                  <section className="form-card">
                    <dl className="infos tight">
                      <Info label={t('f.shipDate')}>{row.date}</Info>
                      <Info label={t('f.destinationPortId')}>{row.destinationPort}</Info>
                      <Info label={t('f.containerNo')}>{row.containerNo}</Info>
                      <Info label={t('f.sealNo')}>{row.sealNo}</Info>
                      <Info label={t('f.marks')} wide>
                        {row.marks}
                      </Info>
                      <Info label={t('f.printRemark')} wide>
                        {row.remark}
                      </Info>
                    </dl>
                  </section>
                  <div className="panel">
                    <Table<Row>
                      size="small"
                      rowKey="id"
                      pagination={false}
                      dataSource={row.lines}
                      scroll={{ x: 'max-content' }}
                      columns={[
                        { title: t('f.product'), render: (_, l) => <TitleCell title={localName(locale, l)} sub={[l.productCode, l.spec, l.remark].filter(Boolean).join(' · ')} /> },
                        { title: t('f.orderCode'), dataIndex: 'orderCode' },
                        { title: t('shipping.quantity'), align: 'right', render: (_, l) => <Quantity value={l.quantity} unit={l.unitCode} strong /> },
                        { title: t('f.cartons'), align: 'right', render: (_, l) => l.cartons !== null && <span className="num">{grouped(String(l.cartons))}</span> },
                      ]}
                    />
                  </div>
                </>
              ),
            },
            { key: 'moves', label: t('shipping.moves'), children: <SourceDocuments sourceId={id} empty={t('shipping.noMoves')} onReverse={setReversing} /> },
          ]}
        />
        </>
      )}
      {reversing && (
        <ReasonModal
          title={t('stock.reverseTitle', { name: reversing.code })}
          text={t('delivery.reverseText')}
          okText={t('stock.reverse')}
          dated
          onClose={() => setReversing(null)}
          send={(v) => api('POST', `/deliveries/${id}/reverse`, v)}
        />
      )}
    </Drawer>
  );
}

/** 出库表单:每行从哪个仓位、哪个批次拿。一行可以分开拿。发货单和样品单共用,optional 是可以先领一部分 */
export function ShipForm({ shipment, url, title, optional, onClose }: { shipment: Row; url: string; title: string; optional?: boolean; onClose: () => void }) {
  const { t, locale } = useI18n();
  const [form] = Form.useForm();
  const [id] = useState(newId);
  const { submit, busy, failure, clearErrors } = useSubmit(form);
  const lines: Row[] = Form.useWatch('lines', { form, preserve: true }) ?? [];
  const lineOf = (lineId?: string): Row | undefined => shipment.lines.find((l: Row) => l.id === lineId);
  const stockOf = useStockOf();
  const last = useRef<number | null>(null);
  const scan = async (hit: Hit) => {
    const rows: Row[] = form.getFieldValue('lines') ?? [];
    if (hit.kind === 'LOCATION') {
      const row = last.current === null ? undefined : rows[last.current];
      if (!row) return 'scanProductFirst';
      const moved = moveTo(row, await stockOf(lineOf(row.lineId)!.productId, true), hit.location.id);
      if (!moved) return 'scanNoStock';
      form.setFieldValue(['lines', last.current!], moved);
      return null;
    }
    const mine = (r: Row) => lineOf(r?.lineId)?.productId === hit.product.id;
    const result = pickInto(rows, mine, hit, await stockOf(hit.product.id, true), { lineId: rows.find(mine)?.lineId, serials: [] });
    if ('error' in result) return result.error;
    form.setFieldValue('lines', result.rows);
    last.current = result.at;
    return null;
  };
  const checked = lines.filter((l) => l?.scanned).length;
  const save = async () => {
    const input = { ...form.getFieldsValue(true), id };
    if (await submit(shipSchema, input, () => api('POST', url, input))) onClose();
  };
  const cell = (label: Key, node: React.ReactNode, grow = 1) => (
    <div className="cell" style={{ flex: `${grow} 1 ${grow * 130}px` }}>
      <label>{t(label)}</label>
      {node}
    </div>
  );
  return (
    <Drawer
      open
      size={1080}
      className="record-drawer"
      onClose={onClose}
      mask={{ closable: false }}
      title={title}
      footer={
        <div className="drawer-foot">
          <div className="first muted">{t('stock.postHint')}</div>
          <Button onClick={onClose}>{t('act.cancel')}</Button>
          <Button type="primary" loading={busy} onClick={() => form.submit()}>
            {t('delivery.ship')}
          </Button>
        </div>
      }
    >
      <FailureAlert code={failure} />
      <Form
        form={form}
        layout="vertical"
        initialValues={{
          date: localToday(),
          remark: '',
          lines: shipment.lines.map((l: Row) => ({ lineId: l.id, quantity: l.product.trackSerial ? undefined : l.quantity, serials: [] })),
        }}
        onFinish={save}
        onValuesChange={clearErrors}
      >
        <section className="form-card">
          <GridRow gutter={16}>
            <Col xs={12} md={6}>
              <DateItem name="date" label="f.shippedOn" required />
            </Col>
            <Col xs={24} md={18}>
              <Form.Item name="remark" label={t('f.remark')}>
                <Input maxLength={500} />
              </Form.Item>
            </Col>
          </GridRow>
        </section>
        <section className="form-card">
          <h2>
            {t('stock.lines')}
            {checked > 0 && <small className="muted"> {t('scan.checked', { n: checked, all: lines.length })}</small>}
          </h2>
          <ScanBar onScan={scan} hint={t('scan.checkHint')} />
          <Form.List name="lines">
            {(rows, { add, remove }, { errors }) => (
              <>
                {rows.map((r, i) => {
                  const line = lineOf(lines[r.name]?.lineId);
                  const p = line?.product;
                  const several = lines.filter((l) => l?.lineId === line?.id).length > 1;
                  return (
                    <div className="stock-line" key={r.key}>
                      <ScannedIndex n={i + 1} scanned={lines[r.name]?.scanned} />
                      <div className="cells">
                        {line && (
                          <div className="cell fixed" style={{ flex: '2 1 240px' }}>
                            <TitleCell
                              title={localName(locale, line)}
                              sub={`${line.productCode} · ${t('delivery.need', { quantity: `${grouped(line.quantity)} ${line.unitCode}` })}`}
                            />
                          </div>
                        )}
                        <PickFields path={['lines', r.name]} name={r.name} product={p} usableOnly>
                          {(c) => (
                            <>
                              {cell('f.locationId', c.location)}
                              {p?.trackBatch && cell('f.batchNo', c.batch)}
                              {cell(p?.trackSerial ? 'f.serials' : 'f.stockQuantity', c.quantity, p?.trackSerial ? 1.6 : 1)}
                            </>
                          )}
                        </PickFields>
                        <div className="cell" style={{ flex: '0 0 auto', paddingTop: 24 }}>
                          <Button type="link" title={t('delivery.splitHint')} onClick={() => {
                              add({ lineId: line?.id, serials: [] }, r.name + 1);
                              last.current = null;
                            }}>
                            {t('delivery.split')}
                          </Button>
                        </div>
                      </div>
                      {(several || (optional && lines.length > 1)) && <Button type="text" icon={<DeleteOutlined />} aria-label={t('act.remove')} title={t('act.remove')} onClick={() => remove(r.name)} />}
                    </div>
                  );
                })}
                <Form.ErrorList errors={errors} />
              </>
            )}
          </Form.List>
        </section>
      </Form>
    </Drawer>
  );
}
