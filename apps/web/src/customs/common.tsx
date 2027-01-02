import { useState } from 'react';
import { EditOutlined } from '@ant-design/icons';
import { Alert, App, Button, Col, DatePicker, Drawer, Form, Input, InputNumber, Modal, Result, Row as GridRow, Select, Skeleton, Tabs, type TabsProps } from 'antd';
import { useQuery } from '@tanstack/react-query';
import dayjs from 'dayjs';
import type { AuditEntry } from '@erp/shared';
import { api, newId, type Row } from '../api';
import { AuditTable } from '../AuditTable';
import { FailureAlert, useSubmit } from '../forms';
import { errorText, useI18n, type Key } from '../i18n';
import { RemoteSelect, type RemoteSelectProps } from '../RemoteSelect';
import { DateItem, localToday } from '../sales/common';

// 订舱、报关和退税几个页面共用的小组件

const TONES: Record<string, string> = {
  DRAFT: 'draft', BOOKED: 'on', DECLARED: 'wait', RELEASED: 'on', VOID: 'off',
  SUBMITTED: 'wait', APPROVED: 'wait', REFUNDED: 'on', VALID: 'on',
  ACTIVE: 'on', CLOSED: 'done', PRESENTED: 'wait', ACCEPTED: 'done', PAID: 'on', REFUSED: 'off',
  TODO: 'draft', DOING: 'wait', GOT: 'done', SENT: 'on', SKIP: 'off',
  NONE: 'off', WAITING: 'draft', NO_RATE: 'wait', NO_INVOICE: 'wait', READY: 'done', CLAIMED: 'wait', DONE: 'on',
};
export function StateTag({ of, value }: { of: 'booking' | 'declaration' | 'doc' | 'claim' | 'refund' | 'lc' | 'presentation'; value: string }) {
  const { t } = useI18n();
  return <span className={`status ${TONES[value] ?? 'draft'}`}>{t(`${of}.status.${value}` as Key)}</span>;
}

export type ShipmentOption = { id: string; code: string; customerName: string; active: boolean } & Row;
export const ShipmentSelect = ({ of, ...props }: RemoteSelectProps<ShipmentOption> & { of: 'bookings' | 'declarations' }) => (
  <RemoteSelect<ShipmentOption> {...props} url={`/${of}/options/shipments`} label={(s) => [s.code, s.customerName]} />
);
export type SupplierOption = { id: string; code: string; name: string; active: boolean };
export const SupplierSelect = ({ url = '/customs/options/suppliers', ...props }: RemoteSelectProps<SupplierOption> & { url?: string }) => (
  <RemoteSelect<SupplierOption> {...props} url={url} label={(s) => [s.code, s.name]} />
);

/** 货代、报关行:登记成供应商的选出来,没登记的直接写名称 */
export function PartyItems({ nameField, label, span = 12 }: { nameField: string; label: Key; span?: number }) {
  const { t } = useI18n();
  const form = Form.useFormInstance();
  const supplierId = Form.useWatch('supplierId');
  return (
    <>
      <Col xs={24} md={span}>
        <Form.Item name="supplierId" label={t('customs.registered', { name: t(label) })} extra={t('customs.registeredHint')}>
          <SupplierSelect allowClear onPick={(s) => form.setFieldValue(nameField, s.name)} />
        </Form.Item>
      </Col>
      <Col xs={24} md={span}>
        <Form.Item name={nameField} label={t(label)}>
          <Input disabled={Boolean(supplierId)} />
        </Form.Item>
      </Col>
    </>
  );
}

/** 截单、截港这样的时间:写当地的钟点 */
export function ClockItem({ name, label }: { name: string; label: Key }) {
  const { t } = useI18n();
  return (
    <Form.Item
      name={name}
      label={t(label)}
      getValueProps={(v?: string) => ({ value: v ? dayjs(v, 'YYYY-MM-DD HH:mm') : undefined })}
      normalize={(v: dayjs.Dayjs | null) => v?.format('YYYY-MM-DD HH:mm') ?? ''}
    >
      <DatePicker showTime={{ format: 'HH:mm', minuteStep: 5 }} format="YYYY-MM-DD HH:mm" style={{ width: '100%' }} />
    </Form.Item>
  );
}

interface Schema {
  safeParse(input: unknown): { success: boolean; error?: { issues: { path: PropertyKey[]; message: string }[] } };
}

/** 打开的单据:先只读,点“编辑”才变成表单;新建时直接是表单 */
export function RecordDrawer({
  id,
  url,
  newTitle,
  titleOf,
  tag,
  schema,
  initial,
  editable,
  toInput = (v) => v,
  formOf,
  viewOf,
  tabs,
  first,
  actions,
  onOpen,
  onClose,
}: {
  id: string | null;
  url: string;
  newTitle: string;
  titleOf: (row: Row) => string;
  tag: (row: Row) => React.ReactNode;
  schema: Schema;
  initial: Row;
  editable: (row: Row) => boolean;
  /** 表单的值换成要提交的内容 */
  toInput?: (values: Row, row?: Row) => Row;
  formOf: (row: Row | undefined, touch: () => void) => React.ReactNode;
  viewOf: (row: Row) => React.ReactNode;
  tabs?: (row: Row) => NonNullable<TabsProps['items']>;
  /** 底部左边的按钮,例如作废 */
  first?: (row: Row) => React.ReactNode;
  /** 底部右边的按钮 */
  actions?: (row: Row) => React.ReactNode;
  onOpen: (id: string) => void;
  onClose: () => void;
}) {
  const { t } = useI18n();
  const { modal } = App.useApp();
  const [form] = Form.useForm();
  const [newDocId] = useState(newId);
  const [editing, setEditing] = useState(id === null);
  const [dirty, setDirty] = useState(false);
  const { submit, busy, failure, clearFailure, clearErrors } = useSubmit(form);
  const record = useQuery({ queryKey: [url, 'record', id], queryFn: () => api('GET', `${url}/${id}`), enabled: id !== null, refetchOnWindowFocus: false, staleTime: 0 });
  const row = record.data;
  // 开始编辑时的那一份,保存时带它的版本号
  const [loaded, setLoaded] = useState<Row | null>(null);
  const edit = (from: Row) => {
    form.resetFields();
    form.setFieldsValue(from);
    setLoaded(from);
    setEditing(true);
  };
  const save = async () => {
    const values = toInput(form.getFieldsValue(true), loaded ?? undefined);
    const saved = await submit(schema, values, () =>
      id === null ? api('POST', url, { ...values, id: newDocId }) : api('PATCH', `${url}/${id}`, { ...values, version: loaded!.version, ...('shipmentVersion' in loaded! && { shipmentVersion: loaded!.shipmentVersion }) }),
    );
    if (!saved) return;
    setDirty(false);
    if (id === null) onOpen(newDocId);
    else setEditing(false);
  };
  const discard = (then: () => void) =>
    dirty
      ? void modal.confirm({
          title: t('ui.unsavedTitle'),
          content: t('ui.unsavedText'),
          okText: t('act.discard'),
          cancelText: t('act.continue'),
          okButtonProps: { danger: true },
          onOk: then,
        })
      : then();
  const stop = () => {
    setDirty(false);
    clearFailure();
    setEditing(false);
  };
  const formPart = (
    <>
      <FailureAlert
        code={failure}
        onReload={() => {
          setDirty(false);
          clearFailure();
          void record.refetch().then((r) => r.data && edit(r.data));
        }}
      />
      <Form
        form={form}
        layout="vertical"
        initialValues={id === null ? initial : undefined}
        onFinish={save}
        onValuesChange={(changed: Row) => {
          setDirty(true);
          clearErrors(changed);
        }}
      >
        {formOf(loaded ?? undefined, () => setDirty(true))}
      </Form>
    </>
  );
  return (
    <Drawer
      open
      size={1120}
      className="record-drawer"
      onClose={() => discard(onClose)}
      mask={{ closable: !dirty }}
      title={row ? titleOf(row) : newTitle}
      extra={row && tag(row)}
      footer={
        (id === null || row) && (
          <div className="drawer-foot">
            <div className="first">{row && !editing && first?.(row)}</div>
            <Button onClick={() => discard(editing && id !== null ? stop : onClose)}>{t(editing ? 'act.cancel' : 'act.close')}</Button>
            {editing ? (
              <Button type="primary" loading={busy} onClick={() => form.submit()}>
                {t('act.save')}
              </Button>
            ) : (
              <>
                {row && editable(row) && (
                  <Button icon={<EditOutlined />} onClick={() => edit(row)}>
                    {t('act.edit')}
                  </Button>
                )}
                {row && actions?.(row)}
              </>
            )}
          </div>
        )
      }
    >
      {record.error ? (
        <Result status="warning" title={errorText(t, record.error.message)} />
      ) : id !== null && !row ? (
        <Skeleton active />
      ) : editing ? (
        formPart
      ) : (
        <Tabs
          items={[
            {
              key: 'details',
              label: t('sales.content'),
              children: (
                <>
                  {row!.statusNote && <Alert type={row!.status === 'VOID' ? 'info' : 'warning'} showIcon style={{ marginBottom: 16 }} title={row!.statusNote} />}
                  {viewOf(row!)}
                </>
              ),
            },
            ...(tabs?.(row!) ?? []),
            { key: 'history', label: t('ui.history'), children: <History url={`${url}/${id}/history`} /> },
          ]}
        />
      )}
    </Drawer>
  );
}

export function History({ url }: { url: string }) {
  const history = useQuery({ queryKey: ['history', url], queryFn: () => api<AuditEntry[]>('GET', url) });
  return (
    <div className="panel">
      <AuditTable entries={history.data} loading={history.isPending} single />
    </div>
  );
}

export interface ActionField {
  name: string;
  label: Key;
  kind: 'date' | 'text' | 'area' | 'decimal' | 'select';
  /** select 的选项 */
  options?: { value: string; label: string }[];
  required?: boolean;
  initial?: string | null;
  hint?: string;
}
/** 推进单据状态时要填几个格子的小窗 */
export function ActionModal({
  title,
  text,
  okText,
  danger,
  fields,
  schema,
  onClose,
  send,
}: {
  title: string;
  text?: React.ReactNode;
  okText: string;
  danger?: boolean;
  fields: ActionField[];
  schema?: Schema;
  onClose: () => void;
  send: (values: Row) => Promise<unknown>;
}) {
  const { t } = useI18n();
  const [form] = Form.useForm();
  const { submit, busy, failure, clearErrors } = useSubmit(form);
  return (
    <Modal open title={title} okText={okText} okButtonProps={{ loading: busy, danger }} onOk={() => form.submit()} onCancel={onClose}>
      <FailureAlert code={failure === 'validation' ? null : failure} />
      {text && <p>{text}</p>}
      <Form
        form={form}
        layout="vertical"
        initialValues={Object.fromEntries(fields.map((f) => [f.name, f.initial ?? (f.kind === 'date' && f.required ? localToday() : undefined)]))}
        onValuesChange={clearErrors}
        onFinish={async (v: Row) => {
          const empty = fields.filter((f) => f.required && !String(v[f.name] ?? '').trim());
          if (empty.length) return form.setFields(empty.map((f) => ({ name: f.name, errors: [t('err.required')] })));
          if (await submit(schema ?? null, v, () => send(v))) onClose();
        }}
      >
        <GridRow gutter={16}>
          {fields.map((f) => (
            <Col span={f.kind === 'area' || f.kind === 'select' || fields.length < 2 ? 24 : 12} key={f.name}>
              {f.kind === 'date' ? (
                <DateItem name={f.name} label={f.label} required={f.required} extra={f.hint} />
              ) : (
                <Form.Item name={f.name} label={t(f.label)} required={f.required} extra={f.hint}>
                  {f.kind === 'decimal' ? <InputNumber stringMode controls={false} style={{ width: '100%' }} /> : f.kind === 'area' ? <Input.TextArea autoSize={{ minRows: 2, maxRows: 6 }} maxLength={500} /> : f.kind === 'select' ? <Select allowClear options={f.options} placeholder={t('ui.select')} /> : <Input />}
                </Form.Item>
              )}
            </Col>
          ))}
        </GridRow>
      </Form>
    </Modal>
  );
}

export const isNumber = (v: unknown): v is string => typeof v === 'string' && /^\d{1,14}(\.\d{1,8})?$/.test(v);
