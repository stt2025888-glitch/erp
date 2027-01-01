import { useRef, useState } from 'react';
import { DeleteOutlined, PlusOutlined } from '@ant-design/icons';
import { Button, Checkbox, Col, Drawer, Form, Input, InputNumber, Result, Row as GridRow, Select, Skeleton, Table, Tabs } from 'antd';
import { useQuery } from '@tanstack/react-query';
import { purchaseReturnSchema, receiveSchema } from '@erp/shared';
import { api, newId, type Row } from '../api';
import { FailureAlert, useSubmit } from '../forms';
import { errorText, localName, useI18n, type Key } from '../i18n';
import { ListPage, OpenLink } from '../ListPage';
import { DateItem, localToday, SalesStatusTag } from '../sales/common';
import { Quantity, ReasonModal, SerialInput } from '../stock/common';
import { InboundPlace } from '../stock/DocumentForm';
import { PickFields } from '../stock/Pick';
import { receiveInto, ScanBar, ScannedIndex, type Hit } from '../stock/Scan';
import { SourceDocuments } from '../stock/SourceDocuments';
import { Info, TitleCell } from '../ui';
import { ReceiveProgress } from './common';

/** 仓库收货:等收货的采购单,按交货日期排。看不到采购价 */
export function ReceivingPage() {
  const { t } = useI18n();
  const today = localToday();
  return (
    <ListPage
      title={t('receiving')}
      name={t('receiving.name')}
      emptyText={t('receiving.empty')}
      url="/purchase/receiving"
      search={t('receiving.search')}
      status={{
        label: t('receiving.open'),
        options: [
          { value: 'DONE', label: t('receiving.closed') },
          { value: 'all', label: t('ui.all') },
        ],
      }}
      columns={() => [
        {
          title: t('f.supplier'),
          render: (_, r) => (
            <OpenLink id={r.id}>
              <TitleCell mark title={r.supplierName} sub={r.code} />
            </OpenLink>
          ),
        },
        {
          title: t('stock.lines'),
          render: (_, r) =>
            r.lineCount > r.products.length ? t('stock.products', { names: r.products.join(', '), n: r.lineCount }) : r.products.join(', '),
        },
        {
          title: t('f.deliveryDate'),
          width: 200,
          render: (_, r) => (
            <span className="tags">
              <span className="num nowrap">{r.deliveryDate}</span>
              {r.status === 'EFFECTIVE' && r.deliveryDate < today && <span className="code-chip warn">{t('purchase.late')}</span>}
            </span>
          ),
        },
        { title: t('receiving'), width: 150, render: (_, r) => <ReceiveProgress row={r} /> },
        { title: t('ui.status'), width: 110, render: (_, r) => <SalesStatusTag status={r.status} /> },
      ]}
    >
      {(id, { close }) => <ReceivingDrawer key={id} id={id} onClose={close} />}
    </ListPage>
  );
}

function ReceivingDrawer({ id, onClose }: { id: string; onClose: () => void }) {
  const { t, locale } = useI18n();
  const [posting, setPosting] = useState<'receive' | 'return' | null>(null);
  const [reversing, setReversing] = useState<Row | null>(null);
  const record = useQuery({ queryKey: ['purchase', 'receiving', id], queryFn: () => api('GET', `/purchase/receiving/${id}`), refetchOnWindowFocus: false });
  const row = record.data;
  if (row && posting) return <PostForm kind={posting} order={row} onClose={() => setPosting(null)} />;
  return (
    <Drawer
      open
      size={1080}
      className="record-drawer"
      onClose={onClose}
      title={row && `${row.code} ${row.supplierName}`}
      extra={row && <SalesStatusTag status={row.status} />}
      footer={
        <div className="drawer-foot">
          <div className="first">
            {row?.lines.some((l: Row) => l.received !== '0') && <Button onClick={() => setPosting('return')}>{t('receiving.return')}</Button>}
          </div>
          <Button onClick={onClose}>{t('act.close')}</Button>
          {row?.status === 'EFFECTIVE' && (
            <Button type="primary" onClick={() => setPosting('receive')}>
              {t('receiving.receive')}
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
                <>
                  <section className="form-card">
                    <dl className="infos tight">
                      <Info label={t('f.deliveryDate')}>{row.deliveryDate}</Info>
                      <Info label={t('f.receiveTolerance')}>{row.tolerancePercent === '0' ? '' : row.tolerancePercent}</Info>
                      <Info label={t('f.deliverTo')}>{row.deliverTo}</Info>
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
                        {
                          title: t('f.product'),
                          render: (_, l) => <TitleCell title={localName(locale, l)} sub={[l.productCode, l.spec, l.remark].filter(Boolean).join(' · ')} />,
                        },
                        { title: t('f.salesLineId'), dataIndex: 'salesOrderCode' },
                        { title: t('receiving.quantity'), align: 'right', render: (_, l) => <Quantity value={l.quantity} unit={l.unitCode} /> },
                        { title: t('receiving.received'), align: 'right', render: (_, l) => <Quantity value={l.received} /> },
                        { title: t('receiving.left'), align: 'right', render: (_, l) => <Quantity value={l.left} strong /> },
                      ]}
                    />
                  </div>
                </>
              ),
            },
            {
              key: 'receipts',
              label: t('purchase.receipts'),
              children: <SourceDocuments sourceId={id} empty={t('purchase.noReceipts')} onReverse={setReversing} />,
            },
          ]}
        />
      )}
      {reversing && (
        <ReasonModal
          title={t('stock.reverseTitle', { name: reversing.code })}
          text={t('stock.reverseText')}
          okText={t('stock.reverse')}
          dated
          onClose={() => setReversing(null)}
          send={(v) => api('POST', `/purchase/receiving/${id}/reverse/${reversing.id}`, v)}
        />
      )}
    </Drawer>
  );
}

/** 收货和退货的表单。收货先带出全部没收的,没到的那几行去掉 */
function PostForm({ kind, order, onClose }: { kind: 'receive' | 'return'; order: Row; onClose: () => void }) {
  const { t, locale } = useI18n();
  const [form] = Form.useForm();
  const [id] = useState(newId);
  const { submit, busy, failure, clearErrors } = useSubmit(form);
  const lines: Row[] = Form.useWatch('lines', { form, preserve: true }) ?? [];
  const receiving = kind === 'receive';
  const lineOf = (lineId?: string): Row | undefined => order.lines.find((l: Row) => l.id === lineId);
  const open: Row[] = order.lines.filter((l: Row) => (receiving ? l.left !== '0' : l.received !== '0'));
  const batched = lines.some((l) => lineOf(l?.lineId)?.product.trackBatch);
  const last = useRef<number | null>(null);
  const scan = (hit: Hit) => {
    const rows: Row[] = form.getFieldValue('lines') ?? [];
    if (hit.kind === 'LOCATION') {
      if (last.current === null || !rows[last.current]) return 'scanProductFirst';
      form.setFieldValue(['lines', last.current, 'locationId'], hit.location.id);
      return null;
    }
    const result = receiveInto(rows, (r) => lineOf(r?.lineId)?.productId === hit.product.id, hit);
    if ('error' in result) return result.error;
    form.setFieldValue('lines', result.rows);
    last.current = result.at;
    return null;
  };
  const save = async (values: Row) => {
    const input = { ...values, id, lines: values.lines ?? [] };
    if (await submit(receiving ? receiveSchema : purchaseReturnSchema, input, () => api('POST', `/purchase/receiving/${order.id}/${kind}`, input))) onClose();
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
      title={t(receiving ? 'receiving.receiveTitle' : 'receiving.returnTitle', { name: `${order.code} ${order.supplierName}` })}
      footer={
        <div className="drawer-foot">
          <div className="first muted">{t('stock.postHint')}</div>
          <Button onClick={onClose}>{t('act.cancel')}</Button>
          <Button type="primary" loading={busy} onClick={() => form.submit()}>
            {t(receiving ? 'receiving.receive' : 'receiving.return')}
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
          inspect: false,
          replace: true,
          lines: receiving
            ? open.map((l) => ({ lineId: l.id, quantity: l.product.trackSerial ? undefined : l.left }))
            : [{ lineId: open.length === 1 ? open[0]!.id : undefined }],
        }}
        onFinish={save}
        onValuesChange={clearErrors}
      >
        <section className="form-card">
          <GridRow gutter={16}>
            <Col xs={12} md={6}>
              <DateItem name="date" label="f.date" required />
            </Col>
            <Col xs={24} md={18}>
              <Form.Item name="remark" label={t(receiving ? 'receiving.note' : 'f.reason')} required={!receiving}>
                <Input maxLength={500} />
              </Form.Item>
            </Col>
            {receiving
              ? batched && (
                  <Col span={24}>
                    <Form.Item name="inspect" valuePropName="checked">
                      <Checkbox>{t('receiving.inspect')}</Checkbox>
                    </Form.Item>
                  </Col>
                )
              : (
                  <Col span={24}>
                    <Form.Item name="replace" valuePropName="checked">
                      <Checkbox>{t('receiving.replace')}</Checkbox>
                    </Form.Item>
                  </Col>
                )}
          </GridRow>
        </section>
        <section className="form-card">
          <h2>{t('stock.lines')}</h2>
          {receiving && <ScanBar onScan={scan} hint={t('scan.receiveHint')} />}
          <Form.List name="lines">
            {(rows, { add, remove }, { errors }) => (
              <>
                {rows.map((r, i) => {
                  const line = lineOf(lines[r.name]?.lineId);
                  const p = line?.product;
                  return (
                    <div className="stock-line" key={r.key}>
                      <ScannedIndex n={i + 1} scanned={lines[r.name]?.scanned} />
                      <div className="cells">
                        {receiving ? (
                          <>
                            <Form.Item name={[r.name, 'lineId']} hidden noStyle>
                              <Input />
                            </Form.Item>
                            {line && (
                              <div className="cell fixed" style={{ flex: '2 1 240px' }}>
                                <TitleCell title={localName(locale, line)} sub={[line.productCode, line.spec].filter(Boolean).join(' · ')} />
                              </div>
                            )}
                            {cell('f.locationId', <InboundPlace path={['lines', r.name]} name={[r.name, 'locationId']} productId={line?.productId} />)}
                            {p?.trackBatch && cell('f.batchNo', <Form.Item name={[r.name, 'batchNo']}><Input aria-label={t('f.batchNo')} /></Form.Item>)}
                            {p?.trackSerial
                              ? cell('f.serials', <Form.Item name={[r.name, 'serials']}><SerialInput aria-label={t('f.serials')} /></Form.Item>, 1.6)
                              : cell(
                                  'f.stockQuantity',
                                  <Form.Item name={[r.name, 'quantity']}>
                                    <InputNumber aria-label={t('f.stockQuantity')} stringMode controls={false} suffix={<span className="muted">{line?.unitCode}</span>} />
                                  </Form.Item>,
                                )}
                            <div className="cell" style={{ flex: '0 0 auto', paddingTop: 24 }}>
                              <Button type="link" title={t('receiving.splitHint')} onClick={() => {
                                add({ lineId: line?.id }, r.name + 1);
                                last.current = null;
                              }}>
                                {t('receiving.split')}
                              </Button>
                            </div>
                          </>
                        ) : (
                          <>
                            {cell(
                              'receiving.line',
                              <Form.Item name={[r.name, 'lineId']}>
                                <Select
                                  aria-label={t('receiving.line')}
                                  popupMatchSelectWidth={false}
                                  placeholder={t('ui.select')}
                                  options={open.map((l) => ({ value: l.id, label: `${l.productCode} ${localName(locale, l)} · ${t('receiving.received')} ${l.received}` }))}
                                />
                              </Form.Item>,
                              2,
                            )}
                            <PickFields key={line?.id} path={['lines', r.name]} name={r.name} product={p}>
                              {(c) => (
                                <>
                                  {cell('f.locationId', c.location)}
                                  {p?.trackBatch && cell('f.batchNo', c.batch)}
                                  {cell(p?.trackSerial ? 'f.serials' : 'f.stockQuantity', c.quantity, p?.trackSerial ? 1.6 : 1)}
                                </>
                              )}
                            </PickFields>
                          </>
                        )}
                      </div>
                      <Button type="text" icon={<DeleteOutlined />} aria-label={t('act.remove')} title={t('act.remove')} onClick={() => {
                          remove(r.name);
                          last.current = null;
                        }}
                      />
                    </div>
                  );
                })}
                <Form.ErrorList errors={errors} />
                {(!receiving || rows.length === 0) && (
                  <Button icon={<PlusOutlined />} onClick={() => (receiving ? open.forEach((l) => add({ lineId: l.id, quantity: l.left })) : add({}))} style={{ marginBottom: 18 }}>
                    {t('stock.addLine')}
                  </Button>
                )}
              </>
            )}
          </Form.List>
        </section>
      </Form>
    </Drawer>
  );
}
