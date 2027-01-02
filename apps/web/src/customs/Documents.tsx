import { useState } from 'react';
import { EditOutlined, PlusOutlined } from '@ant-design/icons';
import { Alert, Button, Col, Drawer, Form, Input, Modal, Result, Row as GridRow, Select, Skeleton, Table, Tabs } from 'antd';
import { useQuery } from '@tanstack/react-query';
import { Link } from 'react-router';
import { DOC_OPEN, DOC_STATUSES, DOC_TYPE_KEYS, DOC_TYPES, docSchema, docSendSchema, type DocStatus, type DocType } from '@erp/shared';
import { api, useCan, type Row } from '../api';
import { FailureAlert, useAction, useSubmit } from '../forms';
import { errorText, useI18n, type T } from '../i18n';
import { ListPage, OpenLink } from '../ListPage';
import { DateItem, localToday } from '../sales/common';
import { SalesFiles } from '../sales/SalesFiles';
import { DaysLeft, TitleCell } from '../ui';
import { ActionModal, History, StateTag } from './common';
import { ShipmentCredits } from './CreditsPage';

export const docName = (t: T, d: { type: string; name?: string }) => (d.type === 'OTHER' && d.name ? d.name : t(`doc.type.${d.type as DocType}`));
const isOpen = (d: Row) => DOC_OPEN.includes(d.status as DocStatus);

/** 所有发货单的单证放在一起,先办最急的 */
export function DocumentsPage() {
  const { t } = useI18n();
  return (
    <ListPage
      title={t('trade-documents')}
      name={t('doc.name')}
      url="/trade-documents"
      search={t('doc.search')}
      emptyText={t('doc.empty')}
      rowId={(r) => `${r.shipmentId}|${r.id}`}
      status={{
        label: t('doc.OPEN'),
        options: [{ value: 'LATE', label: t('doc.LATE') }, { value: 'SEND', label: t('doc.SEND') }, ...DOC_STATUSES.map((s) => ({ value: s, label: t(`doc.status.${s}`) })), { value: 'all', label: t('ui.all') }],
      }}
      filters={(tools) => (
        <Select
          allowClear
          aria-label={t('f.docType')}
          placeholder={t('f.docType')}
          style={{ width: 190 }}
          value={tools.params.get('type') ?? undefined}
          onChange={(type?: string) => tools.change({ type: type ?? null })}
          options={DOC_TYPE_KEYS.map((v) => ({ value: v, label: t(`doc.type.${v}`) }))}
        />
      )}
      columns={() => [
        {
          title: t('f.docType'),
          render: (_, r) => (
            <OpenLink id={`${r.shipmentId}|${r.id}`}>
              <TitleCell mark title={docName(t, r as { type: string })} sub={r.docNo} />
            </OpenLink>
          ),
        },
        { title: t('f.customer'), render: (_, r) => <TitleCell title={r.customerName} sub={r.shipmentCode} /> },
        { title: t('f.etd'), width: 120, render: (_, r) => <span className="num nowrap">{r.etd}</span> },
        { title: t('f.dueOn'), width: 130, render: (_, r) => (isOpen(r) ? <DaysLeft date={r.due} /> : <span className="num nowrap muted">{r.due}</span>) },
        { title: t('f.remark'), render: (_, r) => [r.trackingNo && [r.courier, r.trackingNo].filter(Boolean).join(' '), r.remark].filter(Boolean).join(' · ') },
        { title: t('ui.status'), width: 130, render: (_, r) => <StateTag of="doc" value={r.status} /> },
      ]}
    >
      {(id, { close }) => <DocumentsDrawer key={id} shipmentId={id.split('|')[0]!} onClose={close} />}
    </ListPage>
  );
}

function DocumentsDrawer({ shipmentId, onClose }: { shipmentId: string; onClose: () => void }) {
  const { t } = useI18n();
  const can = useCan();
  const list = useDocs(shipmentId);
  return (
    <Drawer
      open
      size={1120}
      className="record-drawer"
      onClose={onClose}
      title={list.data && t('doc.of', { name: list.data.shipmentCode })}
      extra={list.data && <Link to={`/shipments?open=${shipmentId}`}>{t('f.shipment')}</Link>}
      footer={
        <div className="drawer-foot">
          <div className="first" />
          <Button onClick={onClose}>{t('act.close')}</Button>
        </div>
      }
    >
      <Tabs
        items={[
          { key: 'details', label: t('trade-documents'), children: <ShipmentDocuments shipmentId={shipmentId} /> },
          { key: 'files', label: t('sales.files'), children: list.data && <SalesFiles kind="shipments" row={{ id: shipmentId, status: list.data.shipmentStatus }} canEdit={can('shipment.edit')} /> },
          { key: 'history', label: t('ui.history'), children: <History url={`/trade-documents/shipments/${shipmentId}/history`} /> },
        ]}
      />
    </Drawer>
  );
}

const useDocs = (shipmentId: string) => useQuery({ queryKey: ['trade-documents', shipmentId], queryFn: () => api<Row>('GET', `/trade-documents/shipments/${shipmentId}`) });

/** 一票货的单证清单。发货单的“报关和单证”里也用 */
export function ShipmentDocuments({ shipmentId }: { shipmentId: string }) {
  const { t } = useI18n();
  const act = useAction();
  const canEdit = useCan()('customs.edit');
  const list = useDocs(shipmentId);
  const [picked, setPicked] = useState<string[]>([]);
  const [editing, setEditing] = useState<Row | null>(null);
  const [adding, setAdding] = useState(false);
  const [sending, setSending] = useState(false);
  if (list.error) return <Result status="warning" title={errorText(t, list.error.message)} />;
  const data = list.data;
  if (!data) return <Skeleton active />;
  const items: Row[] = data.items;
  const editable = canEdit && data.shipmentStatus !== 'VOID';
  const toSend = items.filter((d) => picked.includes(d.id));
  const add = (types: string[], name = '') => api('POST', `/trade-documents/shipments/${shipmentId}`, { types, name });
  // 点一下就记成今天拿到
  const got = (d: Row) => act(() => api('PATCH', `/trade-documents/${d.id}`, { ...d, status: 'GOT', gotOn: d.gotOn ?? localToday() }));
  return (
    <>
      <div className="tab-tools">
        <span className="muted">{data.docsReleasedOn ? t('doc.released', { date: data.docsReleasedOn }) : t('doc.hint')}</span>
        {editable && (
          <span className="tags">
            {items.length === 0 && (
              <Button type="primary" onClick={() => void act(() => add(data.suggested))}>
                {t('doc.start')}
              </Button>
            )}
            <Button icon={<PlusOutlined />} onClick={() => setAdding(true)}>
              {t('doc.add')}
            </Button>
            {items.length > 0 && (
              <Button type="primary" disabled={toSend.length === 0} onClick={() => setSending(true)}>
                {toSend.length ? t('doc.sendN', { n: toSend.length }) : t('doc.send')}
              </Button>
            )}
          </span>
        )}
      </div>
      <div className="panel">
        <Table<Row>
          size="small"
          rowKey="id"
          pagination={false}
          dataSource={items}
          scroll={{ x: 'max-content' }}
          locale={{ emptyText: <p className="muted">{t('doc.none', { names: data.suggested.map((v: DocType) => t(`doc.type.${v}`)).join(t('ui.comma')) })}</p> }}
          rowSelection={
            editable
              ? { selectedRowKeys: picked, onChange: (keys) => setPicked(keys as string[]), getCheckboxProps: (d) => ({ disabled: !DOC_TYPES[d.type as DocType].customer || ['SENT', 'SKIP'].includes(d.status), 'aria-label': docName(t, d as { type: string }) }) }
              : undefined
          }
          columns={[
            { title: t('f.docType'), render: (_, d) => <TitleCell title={docName(t, d as { type: string })} sub={d.docNo} /> },
            {
              title: t('doc.for'),
              render: (_, d) => {
                const type = DOC_TYPES[d.type as DocType];
                return (
                  <span className="tags">
                    {type.customer && <span className="code-chip">{t('doc.customer')}</span>}
                    {type.filing && <span className="code-chip">{t('doc.filing')}</span>}
                  </span>
                );
              },
            },
            { title: t('f.dueOn'), render: (_, d) => (isOpen(d) ? <DaysLeft date={d.due} /> : <span className="num muted nowrap">{d.due}</span>) },
            { title: t('f.gotOn'), render: (_, d) => <span className="num nowrap">{d.gotOn}</span> },
            { title: t('f.docSentOn'), render: (_, d) => <TitleCell title={d.sentOn ?? ''} sub={[d.courier, d.trackingNo].filter(Boolean).join(' ')} /> },
            { title: t('f.remark'), dataIndex: 'remark' },
            { title: t('ui.status'), render: (_, d) => <StateTag of="doc" value={d.status} /> },
            {
              width: 130,
              align: 'right',
              render: (_, d) =>
                editable && (
                  <span className="tags nowrap">
                    {isOpen(d) && (
                      <Button size="small" onClick={() => void got(d)}>
                        {t('doc.got')}
                      </Button>
                    )}
                    <Button size="small" type="text" icon={<EditOutlined />} aria-label={t('act.edit')} title={t('act.edit')} onClick={() => setEditing(d)} />
                  </span>
                ),
            },
          ]}
        />
      </div>
      {editing && <DocModal doc={editing} onClose={() => setEditing(null)} />}
      {adding && <AddModal has={items.map((d) => d.type)} onClose={() => setAdding(false)} send={add} />}
      {sending && (
        <ActionModal
          title={t('doc.sendN', { n: toSend.length })}
          text={toSend.map((d) => docName(t, d as { type: string })).join(t('ui.comma'))}
          okText={t('act.save')}
          fields={[
            { name: 'sentOn', label: 'f.docSentOn', kind: 'date', required: true },
            { name: 'courier', label: 'f.courier', kind: 'text', hint: t('doc.courierHint') },
            { name: 'trackingNo', label: 'f.trackingNo', kind: 'text' },
          ]}
          onClose={() => {
            setSending(false);
            setPicked([]);
          }}
          send={(v) => {
            const input = { ...v, items: toSend.map((d) => ({ id: d.id, version: d.version })) };
            docSendSchema.parse(input);
            return api('POST', `/trade-documents/shipments/${shipmentId}/send`, input);
          }}
        />
      )}
    </>
  );
}

function AddModal({ has, onClose, send }: { has: string[]; onClose: () => void; send: (types: string[], name: string) => Promise<unknown> }) {
  const { t } = useI18n();
  const [form] = Form.useForm();
  const { submit, busy, failure } = useSubmit(form);
  const types: string[] = Form.useWatch('types', form) ?? [];
  return (
    <Modal open title={t('doc.add')} okText={t('act.save')} okButtonProps={{ loading: busy }} onOk={() => form.submit()} onCancel={onClose}>
      <FailureAlert code={failure === 'validation' ? null : failure} />
      <Form
        form={form}
        layout="vertical"
        onFinish={async (v: Row) => {
          if (!v.types?.length) return form.setFields([{ name: 'types', errors: [t('err.required')] }]);
          if (await submit(null, v, () => send(v.types, v.name ?? ''))) onClose();
        }}
      >
        <Form.Item name="types" label={t('f.docType')} required>
          <Select mode="multiple" options={DOC_TYPE_KEYS.filter((k) => k === 'OTHER' || !has.includes(k)).map((v) => ({ value: v, label: t(`doc.type.${v}`) }))} />
        </Form.Item>
        {types.includes('OTHER') && (
          <Form.Item name="name" label={t('f.docName')} required>
            <Input maxLength={100} />
          </Form.Item>
        )}
      </Form>
    </Modal>
  );
}

function DocModal({ doc, onClose }: { doc: Row; onClose: () => void }) {
  const { t } = useI18n();
  const [form] = Form.useForm();
  const { submit, busy, failure, clearErrors } = useSubmit(form);
  const status: string | undefined = Form.useWatch('status', form);
  return (
    <Modal open width={680} title={docName(t, doc as { type: string })} okText={t('act.save')} okButtonProps={{ loading: busy }} onOk={() => form.submit()} onCancel={onClose}>
      <FailureAlert code={failure} />
      <Form
        form={form}
        layout="vertical"
        initialValues={doc}
        onValuesChange={(changed: Row) => {
          clearErrors(changed);
          // 改了状态就带上今天的日期,可以再改
          if (changed.status === 'GOT' && !form.getFieldValue('gotOn')) form.setFieldValue('gotOn', localToday());
          if (changed.status === 'SENT' && !form.getFieldValue('sentOn')) form.setFieldValue('sentOn', localToday());
        }}
        onFinish={async (v: Row) => {
          const input = { ...doc, ...v, version: doc.version };
          if (await submit(docSchema, input, () => api('PATCH', `/trade-documents/${doc.id}`, input))) onClose();
        }}
      >
        <GridRow gutter={16}>
          <Col span={12}>
            <Form.Item name="status" label={t('ui.status')} required>
              <Select options={DOC_STATUSES.map((s) => ({ value: s, label: t(`doc.status.${s}`) }))} />
            </Form.Item>
          </Col>
          <Col span={12}>
            <Form.Item name="docNo" label={t('f.docNo')}>
              <Input />
            </Form.Item>
          </Col>
          {doc.type === 'OTHER' && (
            <Col span={24}>
              <Form.Item name="name" label={t('f.docName')} required>
                <Input />
              </Form.Item>
            </Col>
          )}
          <Col span={8}>
            <DateItem name="dueOn" label="f.dueOn" extra={t('doc.dueHint', { date: doc.due })} />
          </Col>
          <Col span={8}>
            <DateItem name="gotOn" label="f.gotOn" />
          </Col>
          <Col span={8}>
            <DateItem name="sentOn" label="f.docSentOn" required={status === 'SENT'} />
          </Col>
          <Col span={12}>
            <Form.Item name="courier" label={t('f.courier')}>
              <Input />
            </Form.Item>
          </Col>
          <Col span={12}>
            <Form.Item name="trackingNo" label={t('f.trackingNo')}>
              <Input />
            </Form.Item>
          </Col>
          <Col span={24}>
            <Form.Item name="remark" label={t('f.remark')}>
              <Input.TextArea autoSize={{ minRows: 1, maxRows: 4 }} />
            </Form.Item>
          </Col>
        </GridRow>
      </Form>
    </Modal>
  );
}

/** 发货单里的“报关和单证”:订舱、报关单和单证清单 */
export function ShipmentCustoms({ id, status }: { id: string; status: string }) {
  const { t } = useI18n();
  const canEdit = useCan()('customs.edit');
  const found = useQuery({ queryKey: ['customs', 'shipment', id], queryFn: () => api<Row>('GET', `/customs/shipments/${id}`) });
  const row = found.data;
  if (found.error) return <Result status="warning" title={errorText(t, found.error.message)} />;
  if (!row) return <Skeleton active />;
  const ready = ['READY', 'SHIPPED'].includes(status);
  const booking = row.bookings.find((b: Row) => b.status !== 'VOID');
  return (
    <>
      <div className="customs-cards">
        <section className="form-card">
          <h2>{t('booking.name')}</h2>
          {row.bookings.map((b: Row) => (
            <p key={b.id}>
              <Link to={`/bookings?open=${b.id}`}>{b.code}</Link> <StateTag of="booking" value={b.status} />
            </p>
          ))}
          {!booking && canEdit && status !== 'VOID' && (
            <Link to={`/bookings?open=new&shipmentId=${id}`}>
              <Button icon={<PlusOutlined />}>{t('booking.new')}</Button>
            </Link>
          )}
          {row.bookings.length === 0 && !canEdit && <p className="muted">{t('booking.noneYet')}</p>}
        </section>
        <section className="form-card">
          <h2>{t('declaration.name')}</h2>
          {row.declarations.map((d: Row) => (
            <p key={d.id}>
              <Link to={`/declarations?open=${d.id}`}>{d.code}</Link> <StateTag of="declaration" value={d.status} /> <span className="muted num">{[d.declarationNo, d.exportedOn].filter(Boolean).join(' · ')}</span>
            </p>
          ))}
          {canEdit && ready && (
            <Link to={`/declarations?open=new&shipmentId=${id}`}>
              <Button icon={<PlusOutlined />}>{t('declaration.new')}</Button>
            </Link>
          )}
          {row.declarations.length === 0 && !(canEdit && ready) && <p className="muted">{t(ready ? 'declaration.noneYet' : 'err.declareNotReady')}</p>}
        </section>
      </div>
      <ShipmentCredits shipmentId={id} />
      {ready ? <ShipmentDocuments shipmentId={id} /> : <Alert type="info" showIcon title={t('doc.notReady')} />}
    </>
  );
}
