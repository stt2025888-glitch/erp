import { useEffect, useState } from 'react';
import { Alert, App, AutoComplete, Button, Col, Drawer, Form, Input, Modal, Radio, Result, Row as GridRow, Select, Skeleton, Tabs } from 'antd';
import dayjs from 'dayjs';
import { useQuery } from '@tanstack/react-query';
import { useNavigate } from 'react-router';
import { CUSTOMER_SOURCES, INQUIRY_CLOSE_REASONS, inquiryCloseSchema, inquirySchema, type AuditEntry } from '@erp/shared';
import { api, newId, useCan, useMe, type Row } from '../api';
import { AuditTable } from '../AuditTable';
import { FailureAlert, useAction, useSubmit } from '../forms';
import { errorText, useI18n } from '../i18n';
import { SourceSelect } from '../master/fields';
import { owners } from '../master/pages';
import { RemoteSelect } from '../RemoteSelect';
import { Info } from '../ui';
import { DateItem, localToday, type CustomerOption } from './common';
import { SalesFiles } from './SalesFiles';
import { InquiryStatusTag } from './InquiriesPage';

const CUSTOMERS = '/inquiries/options/customers';

/** 询盘。待处理的可以改;做成报价单或标为不报价后只读 */
export function InquiryDrawer({ id, onOpen, onClose }: { id: string | null; onOpen: (id: string) => void; onClose: () => void }) {
  const { t } = useI18n();
  const { modal } = App.useApp();
  const can = useCan();
  const me = useMe().data!;
  const navigate = useNavigate();
  const act = useAction();
  const canEdit = can('inquiry.edit');
  const [editing, setEditing] = useState(id === null);
  const [dirty, setDirty] = useState(false);
  const [step, setStep] = useState<'close' | 'void' | null>(null);
  const [quoting, setQuoting] = useState(false);
  const [newInquiryId] = useState(newId);
  const [quotationId] = useState(newId);
  const [form] = Form.useForm();
  const { submit, busy, failure, clearFailure, clearErrors } = useSubmit(form);
  const record = useQuery({
    queryKey: ['inquiries', 'record', id],
    queryFn: () => api('GET', `/inquiries/${id}`),
    enabled: id !== null,
    refetchOnWindowFocus: false,
    staleTime: 0,
  });
  const row: Row | undefined = id ? record.data : undefined;
  const [loaded, setLoaded] = useState<Row | null>(null);
  useEffect(() => {
    if (!row || !editing || dirty || row === loaded) return;
    form.setFieldsValue(row);
    setLoaded(row);
  }, [row, editing, dirty, loaded, form]);

  const leave = (then: () => void) =>
    dirty
      ? modal.confirm({ title: t('ui.unsavedTitle'), content: t('ui.unsavedText'), okText: t('act.discard'), cancelText: t('act.continue'), okButtonProps: { danger: true }, onOk: then })
      : then();
  const backToView = () => {
    setDirty(false);
    setLoaded(null);
    clearFailure();
    setEditing(false);
  };
  const save = async (values: Row) => {
    const saved = await submit(inquirySchema, values, () =>
      id === null ? api('POST', '/inquiries', { ...values, id: newInquiryId }) : api('PATCH', `/inquiries/${id}`, { ...values, version: loaded!.version }),
    );
    if (!saved) return;
    if (id === null) onOpen(newInquiryId);
    else backToView();
  };
  const quote = async () => {
    setQuoting(true);
    const done = await act(() => api('POST', `/inquiries/${id}/quote`, { version: row!.version, quotationId, date: localToday() }));
    setQuoting(false);
    if (done) void navigate(`/quotations?open=${quotationId}`);
  };

  const again = row?.status === 'QUOTED' && row.quotation?.status === 'VOID';
  return (
    <Drawer
      open
      size={760}
      className="record-drawer"
      onClose={() => leave(onClose)}
      mask={{ closable: !dirty }}
      title={row ? `${row.code} ${row.companyName}` : t('inquiry.new')}
      extra={row && <InquiryStatusTag status={row.status} />}
      footer={
        editing ? (
          <div className="drawer-foot">
            <Button onClick={() => leave(id === null ? onClose : backToView)}>{t('act.cancel')}</Button>
            <Button type="primary" loading={busy} onClick={() => form.submit()}>
              {t('act.save')}
            </Button>
          </div>
        ) : (
          row && (
            <div className="drawer-foot">
              <div className="first">
                {canEdit && ['OPEN', 'CLOSED'].includes(row.status) && (
                  <Button danger onClick={() => setStep('void')}>
                    {t('act.void')}
                  </Button>
                )}
              </div>
              <Button onClick={onClose}>{t('act.close')}</Button>
              {canEdit && row.status === 'CLOSED' && (
                <Button onClick={() => void act(() => api('POST', `/inquiries/${id}/reopen`, { version: row.version }))}>{t('inquiry.reopen')}</Button>
              )}
              {canEdit && row.status === 'OPEN' && (
                <>
                  <Button onClick={() => setStep('close')}>{t('inquiry.close')}</Button>
                  <Button onClick={() => setEditing(true)}>{t('act.edit')}</Button>
                </>
              )}
              {canEdit && can('quotation.edit') && (row.status === 'OPEN' || again) && (
                <Button type="primary" loading={quoting} disabled={!row.customerId} onClick={() => void quote()}>
                  {t(again ? 'inquiry.quoteAgain' : 'inquiry.quote')}
                </Button>
              )}
            </div>
          )
        )
      }
    >
      {record.error ? (
        <Result status="warning" title={errorText(t, record.error.message)} />
      ) : id !== null && !row ? (
        <Skeleton active />
      ) : editing ? (
        <>
          <FailureAlert
            code={failure}
            onReload={() => {
              setDirty(false);
              setLoaded(null);
              clearFailure();
              void record.refetch();
            }}
          />
          <Form
            form={form}
            layout="vertical"
            initialValues={id === null ? { date: localToday(), replyBy: dayjs().add(1, 'day').format('YYYY-MM-DD'), ownerId: me.id } : undefined}
            onFinish={save}
            onValuesChange={(changed: Row) => {
              setDirty(true);
              clearErrors(changed);
            }}
          >
            <InquiryForm />
          </Form>
        </>
      ) : (
        row && (
          <Tabs
            items={[
              { key: 'details', label: t('ui.details'), children: <InquiryView row={row} canEdit={canEdit} /> },
              { key: 'files', label: t('sales.files'), children: <SalesFiles kind="inquiries" row={row} canEdit={canEdit} /> },
              { key: 'history', label: t('ui.history'), children: <History id={row.id} /> },
            ]}
          />
        )
      )}
      {step && row && <StepModal step={step} row={row} onClose={() => setStep(null)} />}
    </Drawer>
  );
}

function InquiryForm() {
  const { t } = useI18n();
  const form = Form.useFormInstance();
  const customerId: string | undefined = Form.useWatch('customerId') ?? undefined;
  const customer = useQuery({
    queryKey: ['options', 'inquiry-customer', customerId],
    queryFn: async () => (await api<CustomerOption[]>('GET', `${CUSTOMERS}?id=${customerId}`))[0] ?? null,
    enabled: Boolean(customerId),
  }).data;
  return (
    <>
      <section className="form-card">
        <h2>{t('inquiry.from')}</h2>
        <GridRow gutter={16}>
          <Col xs={24} md={12}>
            <Form.Item name="customerId" label={t('f.customer')} extra={t('inquiry.customerHint')}>
              <RemoteSelect<CustomerOption>
                allowClear
                url={CUSTOMERS}
                label={(c) => [c.code, c.name]}
                onPick={(c) => {
                  form.setFieldValue('companyName', c.name);
                  if (!form.getFieldValue('contactName')) form.setFieldValue('contactName', c.contacts[0]?.name ?? '');
                }}
              />
            </Form.Item>
          </Col>
          <Col xs={24} md={12}>
            <Form.Item name="companyName" label={t('f.companyName')} required>
              <Input disabled={Boolean(customerId)} />
            </Form.Item>
          </Col>
          <Col xs={24} md={12}>
            <Form.Item name="contactName" label={t('f.contactName')}>
              <AutoComplete options={(customer?.contacts ?? []).map((c) => ({ value: c.name }))} />
            </Form.Item>
          </Col>
          <Col xs={24} md={12}>
            <Form.Item name="contact" label={t('f.contact')}>
              <Input />
            </Form.Item>
          </Col>
          <Col xs={24} md={12}>
            <Form.Item name="source" label={t('f.inquirySource')}>
              <Select allowClear placeholder={t('ui.select')} options={CUSTOMER_SOURCES.map((s) => ({ value: s, label: t(`source.${s}`) }))} />
            </Form.Item>
          </Col>
          {!customerId && (
            <Col xs={24} md={12}>
              <Form.Item name="ownerId" label={t('f.ownerId')}>
                <SourceSelect source={owners} />
              </Form.Item>
            </Col>
          )}
        </GridRow>
      </section>
      <section className="form-card">
        <h2>{t('f.need')}</h2>
        <GridRow gutter={16}>
          <Col span={24}>
            <Form.Item name="need" label={t('f.need')} required>
              <Input.TextArea autoSize={{ minRows: 4, maxRows: 14 }} maxLength={4000} />
            </Form.Item>
          </Col>
          <Col xs={24} md={8}>
            <DateItem name="date" label="f.receivedOn" required />
          </Col>
          <Col xs={24} md={8}>
            <DateItem name="replyBy" label="f.replyBy" required />
          </Col>
          <Col xs={24} md={8}>
            <Form.Item name="reference" label={t('f.inquiryRef')}>
              <Input />
            </Form.Item>
          </Col>
        </GridRow>
        <p className="muted">{t('inquiry.replyHint')}</p>
      </section>
    </>
  );
}

/** 建立客户时把询盘上写的带过去,不用再打一遍 */
function prospect(row: Row) {
  const email = /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(row.contact);
  const contact = { id: newId(), name: row.contactName, ...(row.contact && (email ? { email: row.contact } : { phone: row.contact.slice(0, 50) })) };
  return { name: row.companyName, source: row.source ?? undefined, ownerId: row.ownerId, ...(row.contactName && { contacts: [contact] }) };
}

function InquiryView({ row, canEdit }: { row: Row; canEdit: boolean }) {
  const { t } = useI18n();
  const can = useCan();
  const navigate = useNavigate();
  const text = (v: string) => v && <span style={{ whiteSpace: 'pre-line' }}>{v}</span>;
  return (
    <>
      {row.quotation && (
        <div className="related">
          <span>
            {t('inquiry.quotation')}
            <Button type="link" size="small" disabled={!can('quotation.view')} onClick={() => void navigate(`/quotations?open=${row.quotation.id}`)}>
              {row.quotation.code}
            </Button>
          </span>
        </div>
      )}
      {row.status === 'VOID' && <p className="muted">{t('inquiry.voided', { reason: row.note })}</p>}
      {row.status === 'CLOSED' && (
        <p className="muted">{t('inquiry.closed', { reason: [t(`inquiry.reason.${row.closeReason as 'SPAM'}`), row.note].filter(Boolean).join(' · ') })}</p>
      )}
      {canEdit && row.status === 'OPEN' && !row.customerId && (
        <Alert
          type="info"
          showIcon
          style={{ marginBottom: 16 }}
          title={t('inquiry.noCustomer')}
          action={
            can('customer.edit') && (
              <Button size="small" onClick={() => void navigate('/customers?open=new', { state: { defaults: prospect(row) } })}>
                {t('inquiry.newCustomer')}
              </Button>
            )
          }
        />
      )}
      <section className="form-card">
        <h2>{t('f.need')}</h2>
        <p style={{ whiteSpace: 'pre-line', overflowWrap: 'anywhere' }}>{row.need}</p>
      </section>
      <section className="form-card">
        <h2>{t('sec.basic')}</h2>
        <dl className="infos">
          <Info label={t('f.companyName')}>{[row.customerCode, row.companyName].filter(Boolean).join(' ')}</Info>
          <Info label={t('f.contactName')}>{row.contactName}</Info>
          <Info label={t('f.contact')}>{text(row.contact)}</Info>
          <Info label={t('f.inquirySource')}>{row.source && t(`source.${row.source as 'FAIR'}`)}</Info>
          <Info label={t('f.receivedOn')}>{row.date}</Info>
          <Info label={t('f.replyBy')}>{row.replyBy}</Info>
          <Info label={t('f.inquiryRef')}>{row.reference}</Info>
          <Info label={t('f.ownerId')}>{row.ownerName}</Info>
          <Info label={t('f.createdBy')}>{row.createdByName}</Info>
        </dl>
      </section>
    </>
  );
}

function StepModal({ step, row, onClose }: { step: 'close' | 'void'; row: Row; onClose: () => void }) {
  const { t } = useI18n();
  const [form] = Form.useForm();
  const { submit, busy, failure, clearErrors } = useSubmit(form);
  const closing = step === 'close';
  const reason: string | undefined = Form.useWatch('reason', form);
  return (
    <Modal
      open
      title={t(closing ? 'inquiry.closeTitle' : 'inquiry.voidTitle', { name: row.code })}
      okText={t(closing ? 'act.save' : 'act.void')}
      okButtonProps={{ loading: busy, danger: !closing, disabled: !closing && !reason?.trim() }}
      onOk={() => form.submit()}
      onCancel={onClose}
    >
      <FailureAlert code={failure === 'validation' ? null : failure} />
      <Form
        form={form}
        layout="vertical"
        onValuesChange={clearErrors}
        onFinish={async (v: Row) => {
          if (await submit(closing ? inquiryCloseSchema : null, v, () => api('POST', `/inquiries/${row.id}/${step}`, { ...v, version: row.version }))) onClose();
        }}
      >
        {closing ? (
          <>
            <Form.Item name="closeReason" label={t('f.closeReason')} required>
              <Radio.Group className="loss-reasons" options={INQUIRY_CLOSE_REASONS.map((r) => ({ value: r, label: t(`inquiry.reason.${r}`) }))} />
            </Form.Item>
            <Form.Item name="note" label={t('f.note')}>
              <Input.TextArea autoSize={{ minRows: 2, maxRows: 6 }} maxLength={500} />
            </Form.Item>
          </>
        ) : (
          <Form.Item name="reason" label={t('f.voidReason')} required>
            <Input.TextArea autoSize={{ minRows: 2, maxRows: 6 }} maxLength={500} />
          </Form.Item>
        )}
      </Form>
    </Modal>
  );
}

function History({ id }: { id: string }) {
  const history = useQuery({ queryKey: ['inquiries', 'history', id], queryFn: () => api<AuditEntry[]>('GET', `/inquiries/${id}/history`) });
  return (
    <div className="panel">
      <AuditTable entries={history.data} loading={history.isPending} single />
    </div>
  );
}
