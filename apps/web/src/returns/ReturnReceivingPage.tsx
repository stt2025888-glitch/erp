import { useState } from 'react';
import { DeleteOutlined } from '@ant-design/icons';
import { Alert, Button, Col, Drawer, Form, Input, InputNumber, Result, Row as GridRow, Skeleton, Table, Tabs } from 'antd';
import { useQuery } from '@tanstack/react-query';
import { shipSchema } from '@erp/shared';
import { api, newId, type Row } from '../api';
import { FailureAlert, useSubmit } from '../forms';
import { errorText, localName, useI18n, type Key } from '../i18n';
import { ListPage, OpenLink } from '../ListPage';
import { DateItem, localToday } from '../sales/common';
import { LocationSelect, Quantity, ReasonModal, SerialInput } from '../stock/common';
import { SourceDocuments } from '../stock/SourceDocuments';
import { grouped, Info, TitleCell } from '../ui';
import { ReturnStatusTag } from './common';

/** 仓库收客户退回来的货。看不到售价和扣款 */
export function ReturnReceivingPage() {
  const { t } = useI18n();
  return (
    <ListPage
      title={t('return-receiving')}
      name={t('returnReceiving.name')}
      emptyText={t('returnReceiving.empty')}
      url="/return-receiving"
      search={t('returnReceiving.search')}
      status={{
        label: t('returnReceiving.open'),
        options: [
          { value: 'DONE', label: t('return.status.DONE') },
          { value: 'all', label: t('ui.all') },
        ],
      }}
      columns={() => [
        {
          title: t('f.customer'),
          render: (_, r) => (
            <OpenLink id={r.id}>
              <TitleCell mark title={r.customerName} sub={`${r.code} · ${r.shipmentCode}`} />
            </OpenLink>
          ),
        },
        {
          title: t('return.lines'),
          render: (_, r) => (r.lineCount > r.products.length ? t('stock.products', { names: r.products.join(', '), n: r.lineCount }) : r.products.join(', ')),
        },
        { title: t('f.reason'), dataIndex: 'reason' },
        { title: t('f.returnDate'), width: 120, render: (_, r) => <span className="num nowrap">{r.doneOn ?? r.date}</span> },
        { title: t('ui.status'), width: 140, render: (_, r) => <ReturnStatusTag status={r.status} /> },
      ]}
    >
      {(id, { close }) => <ReceivingDrawer key={id} id={id} onClose={close} />}
    </ListPage>
  );
}

function ReceivingDrawer({ id, onClose }: { id: string; onClose: () => void }) {
  const { t, locale } = useI18n();
  const [posting, setPosting] = useState(false);
  const [reversing, setReversing] = useState<Row | null>(null);
  const record = useQuery({ queryKey: ['return-receiving', id], queryFn: () => api('GET', `/return-receiving/${id}`), refetchOnWindowFocus: false });
  const row = record.data;
  if (row && posting) return <ReceiveForm doc={row} onClose={() => setPosting(false)} />;
  return (
    <Drawer
      open
      size={1000}
      className="record-drawer"
      onClose={onClose}
      title={row && `${row.code} ${row.customerName}`}
      extra={row && <ReturnStatusTag status={row.status} />}
      footer={
        <div className="drawer-foot">
          <div className="first" />
          <Button onClick={onClose}>{t('act.close')}</Button>
          {row?.status === 'APPROVED' && (
            <Button type="primary" onClick={() => setPosting(true)}>
              {t('returnReceiving.receive')}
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
              label: t('return.lines'),
              children: (
                <>
                  <section className="form-card">
                    <dl className="infos tight">
                      <Info label={t('f.shipmentId')}>{row.shipmentCode}</Info>
                      <Info label={t('f.returnDate')}>{row.doneOn ?? row.date}</Info>
                      <Info label={t('f.reason')} wide>
                        {row.reason}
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
                          render: (_, l) => (
                            <TitleCell
                              title={localName(locale, l)}
                              sub={[l.productCode, l.spec, l.batches.length > 0 && t('returnReceiving.batches', { names: l.batches.join(', ') })].filter(Boolean).join(' · ')}
                            />
                          ),
                        },
                        { title: t('f.orderCode'), dataIndex: 'orderCode' },
                        { title: t('return.quantity'), align: 'right', render: (_, l) => <Quantity value={l.quantity} unit={l.unitCode} strong /> },
                      ]}
                    />
                  </div>
                </>
              ),
            },
            { key: 'moves', label: t('return.moves'), children: <SourceDocuments sourceId={id} empty={t('return.noMoves')} onReverse={setReversing} /> },
          ]}
        />
      )}
      {reversing && (
        <ReasonModal
          title={t('stock.reverseTitle', { name: reversing.code })}
          text={t('returnReceiving.reverseText')}
          okText={t('stock.reverse')}
          dated
          onClose={() => setReversing(null)}
          send={(v) => api('POST', `/return-receiving/${id}/reverse`, v)}
        />
      )}
    </Drawer>
  );
}

function ReceiveForm({ doc, onClose }: { doc: Row; onClose: () => void }) {
  const { t, locale } = useI18n();
  const [form] = Form.useForm();
  const [id] = useState(newId);
  const { submit, busy, failure, clearErrors } = useSubmit(form);
  const lines: Row[] = Form.useWatch('lines', { form, preserve: true }) ?? [];
  const lineOf = (lineId?: string): Row | undefined => doc.lines.find((l: Row) => l.id === lineId);
  // 退回来的货用退货单号当批次号,和仓库里已经合格的分开
  const blank = (l: Row) => ({ lineId: l.id, serials: [], ...(l.product.trackBatch && { batchNo: doc.code }) });
  const save = async () => {
    const input = { ...form.getFieldsValue(true), id };
    if (await submit(shipSchema, input, () => api('POST', `/return-receiving/${doc.id}/receive`, input))) onClose();
  };
  const cell = (label: Key, name: number, field: string, node: React.ReactNode, grow = 1) => (
    <div className="cell" style={{ flex: `${grow} 1 ${grow * 130}px` }}>
      <label>{t(label)}</label>
      <Form.Item name={[name, field]}>{node}</Form.Item>
    </div>
  );
  return (
    <Drawer
      open
      size={1000}
      className="record-drawer"
      onClose={onClose}
      mask={{ closable: false }}
      title={t('returnReceiving.title', { name: `${doc.code} ${doc.customerName}` })}
      footer={
        <div className="drawer-foot">
          <div className="first muted">{t('stock.postHint')}</div>
          <Button onClick={onClose}>{t('act.cancel')}</Button>
          <Button type="primary" loading={busy} onClick={() => form.submit()}>
            {t('returnReceiving.receive')}
          </Button>
        </div>
      }
    >
      <FailureAlert code={failure} />
      {doc.lines.some((l: Row) => l.product.trackBatch) && <Alert type="info" showIcon style={{ marginBottom: 16 }} title={t('returnReceiving.batchHint')} />}
      <Form
        form={form}
        layout="vertical"
        initialValues={{ date: localToday(), remark: '', lines: doc.lines.map((l: Row) => ({ ...blank(l), quantity: l.product.trackSerial ? undefined : l.quantity })) }}
        onFinish={save}
        onValuesChange={clearErrors}
      >
        <section className="form-card">
          <GridRow gutter={16}>
            <Col xs={12} md={6}>
              <DateItem name="date" label="f.date" required />
            </Col>
            <Col xs={24} md={18}>
              <Form.Item name="remark" label={t('f.remark')}>
                <Input maxLength={500} />
              </Form.Item>
            </Col>
          </GridRow>
        </section>
        <section className="form-card">
          <h2>{t('return.lines')}</h2>
          <Form.List name="lines">
            {(rows, { add, remove }, { errors }) => (
              <>
                {rows.map((r, i) => {
                  const line = lineOf(lines[r.name]?.lineId);
                  const p = line?.product;
                  const several = lines.filter((l) => l?.lineId === line?.id).length > 1;
                  return (
                    <div className="stock-line" key={r.key}>
                      <span className="muted num index">{i + 1}</span>
                      <div className="cells">
                        {line && (
                          <div className="cell fixed" style={{ flex: '2 1 240px' }}>
                            <TitleCell
                              title={localName(locale, line)}
                              sub={`${line.productCode} · ${t('returnReceiving.need', { quantity: `${grouped(line.quantity)} ${line.unitCode}` })}`}
                            />
                          </div>
                        )}
                        {cell('f.locationId', r.name, 'locationId', <LocationSelect aria-label={t('f.locationId')} />)}
                        {p?.trackBatch && cell('f.batchNo', r.name, 'batchNo', <Input aria-label={t('f.batchNo')} />)}
                        {p?.trackSerial
                          ? cell('f.serials', r.name, 'serials', <SerialInput aria-label={t('f.serials')} />, 1.6)
                          : cell('f.stockQuantity', r.name, 'quantity', <InputNumber aria-label={t('f.stockQuantity')} stringMode controls={false} style={{ width: '100%' }} />)}
                        <div className="cell" style={{ flex: '0 0 auto', paddingTop: 24 }}>
                          <Button type="link" title={t('returnReceiving.splitHint')} onClick={() => line && add(blank(line), r.name + 1)}>
                            {t('returnReceiving.split')}
                          </Button>
                        </div>
                      </div>
                      {several && <Button type="text" icon={<DeleteOutlined />} aria-label={t('act.remove')} title={t('act.remove')} onClick={() => remove(r.name)} />}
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
