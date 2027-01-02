import { useEffect, useState } from 'react';
import { DeleteOutlined, PlusOutlined, PrinterOutlined } from '@ant-design/icons';
import { Alert, App, AutoComplete, Button, Col, Drawer, Form, Input, InputNumber, Modal, Radio, Result, Row as GridRow, Skeleton, Tabs } from 'antd';
import { useQuery } from '@tanstack/react-query';
import { useNavigate } from 'react-router';
import { compareDecimal, SAMPLE_PAYERS, SAMPLE_RESULTS, sampleFeedbackSchema, sampleSchema, sampleSentSchema, type AuditEntry, type BomProduct } from '@erp/shared';
import { api, newId, useCan, type Row } from '../api';
import { AuditTable } from '../AuditTable';
import { ProductSelect } from '../bom/ProductSelect';
import { FailureAlert, useAction, useSubmit } from '../forms';
import { errorText, localName, useI18n } from '../i18n';
import { SourceSelect } from '../master/fields';
import { RemoteSelect, type RemoteSelectProps } from '../RemoteSelect';
import { grouped, Info } from '../ui';
import { DateItem, localToday, type CustomerOption } from './common';
import { SampleEmail } from './EmailModal';
import type { SalesStart } from './SalesDrawer';
import { SalesFiles } from './SalesFiles';
import { SampleStatusTag } from './SamplesPage';

const COURIERS = ['DHL', 'FedEx', 'UPS', 'TNT', 'SF Express', 'EMS', 'Aramex'];
const addressText = (a: CustomerOption['addresses'][number]) => [a.consignee, a.address].filter(Boolean).join('\n');
const CustomerSelect = (props: RemoteSelectProps<CustomerOption>) => <RemoteSelect {...props} url="/samples/options/customers" label={(c) => [c.code, c.name]} />;

type Step = 'send' | 'feedback' | 'void';

/** 样品单。新建和准备中可以编辑;寄出后只能登记快递和反馈 */
export function SampleDrawer({
  id,
  from,
  onOpen,
  onAgain,
  onClose,
}: {
  id: string | null;
  /** 照这一张再寄一次 */
  from: string | null;
  onOpen: (id: string) => void;
  onAgain: (id: string) => void;
  onClose: () => void;
}) {
  const { t } = useI18n();
  const { modal } = App.useApp();
  const can = useCan();
  const canEdit = can('sample.edit');
  const navigate = useNavigate();
  const [editing, setEditing] = useState(id === null);
  const [dirty, setDirty] = useState(false);
  const [step, setStep] = useState<Step | null>(null);
  const [writing, setWriting] = useState(false);
  const [newSampleId] = useState(newId);
  const [form] = Form.useForm();
  const { submit, busy, failure, clearFailure, clearErrors } = useSubmit(form);
  const source = id ?? from;
  const record = useQuery({
    queryKey: ['samples', 'record', source],
    queryFn: () => api('GET', `/samples/${source}`),
    enabled: source !== null,
    refetchOnWindowFocus: false,
    staleTime: 0,
  });
  const row: Row | undefined = id ? record.data : undefined;
  const again: Row | undefined = id ? undefined : record.data;

  const [loaded, setLoaded] = useState<Row | null>(null);
  useEffect(() => {
    const data = record.data as Row | undefined;
    if (!data || !editing || dirty || data === loaded) return;
    // 再寄一次:内容照旧,日期是今天
    form.setFieldsValue(id ? data : { ...data, date: localToday(), needBy: null, items: data.items.map((x: Row) => ({ ...x, id: newId() })) });
    setLoaded(data);
  }, [record.data, editing, dirty, loaded, form, id]);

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
  /** 客户满意了:带着客户和有产品资料的样品去做报价单 */
  const quote = () => {
    const products = (row!.items as Row[])
      .filter((x) => x.productId)
      .map((x) => ({ id: x.productId, code: x.productCode, nameZh: x.name, nameEn: x.nameEn, spec: x.spec, unitCode: x.unitCode, type: 'FINISHED', active: true }) as BomProduct);
    const start: SalesStart = { customerId: row!.customerId, products, internalNote: t('sample.quoteNote', { code: row!.code }) };
    void navigate('/quotations?open=new', { state: { start } });
  };
  const save = async (values: Row) => {
    const saved = await submit(sampleSchema, values, () =>
      id === null
        ? api('POST', '/samples', { ...values, id: newSampleId, ...(from && { previousId: from }) })
        : api('PATCH', `/samples/${id}`, { ...values, version: loaded!.version }),
    );
    if (!saved) return;
    if (id === null) onOpen(newSampleId);
    else backToView();
  };

  const waiting = source !== null && !record.data;
  return (
    <Drawer
      open
      size={900}
      className="record-drawer"
      onClose={() => leave(onClose)}
      mask={{ closable: !dirty }}
      title={row ? `${row.code} ${row.customerName}` : t('sample.new')}
      extra={row && <SampleStatusTag status={row.status} />}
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
                {canEdit && row.status !== 'VOID' && (
                  <Button danger onClick={() => setStep('void')}>
                    {t('act.void')}
                  </Button>
                )}
                {canEdit && ['SENT', 'CLOSED'].includes(row.status) && <Button onClick={() => onAgain(row.id)}>{t('sample.again')}</Button>}
                {canEdit && ['SENT', 'CLOSED'].includes(row.status) && <Button onClick={() => setWriting(true)}>{t('email.title')}</Button>}
              </div>
              {row.result === 'APPROVED' && can('quotation.edit') && <Button onClick={quote}>{t('inquiry.quote')}</Button>}
              {row.status !== 'VOID' && (
                <Button icon={<PrinterOutlined />} href={`/print/sample/${row.id}`} target="_blank">
                  {t('sales.print')}
                </Button>
              )}
              <Button onClick={onClose}>{t('act.close')}</Button>
              {canEdit && row.status === 'PREPARING' && <Button onClick={() => setEditing(true)}>{t('act.edit')}</Button>}
              {canEdit && ['PREPARING', 'SENT'].includes(row.status) && (
                <Button type={row.status === 'PREPARING' ? 'primary' : 'default'} onClick={() => setStep('send')}>
                  {t(row.status === 'PREPARING' ? 'sample.send' : 'sample.fixShipping')}
                </Button>
              )}
              {canEdit && ['SENT', 'CLOSED'].includes(row.status) && (
                <Button type={row.status === 'SENT' ? 'primary' : 'default'} onClick={() => setStep('feedback')}>
                  {t(row.status === 'SENT' ? 'sample.feedback' : 'sample.fixFeedback')}
                </Button>
              )}
            </div>
          )
        )
      }
    >
      {record.error ? (
        <Result status="warning" title={errorText(t, record.error.message)} />
      ) : waiting ? (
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
          {again && <p className="muted">{t('sample.againFrom', { code: again.code })}</p>}
          <Form
            form={form}
            layout="vertical"
            initialValues={id === null && !from ? { date: localToday(), samplePayer: 'SELLER', freightPayer: 'BUYER', items: [{ id: newId(), quantity: '1' }] } : undefined}
            onFinish={save}
            onValuesChange={(changed: Row) => {
              setDirty(true);
              clearErrors(changed);
            }}
          >
            <SampleForm fixedCustomer={Boolean(from)} onTouched={() => setDirty(true)} />
          </Form>
        </>
      ) : (
        row && (
          <Tabs
            items={[
              { key: 'details', label: t('ui.details'), children: <SampleView row={row} onOpen={onOpen} /> },
              { key: 'files', label: t('sales.files'), children: <SalesFiles kind="samples" row={row} canEdit={canEdit} /> },
              { key: 'history', label: t('ui.history'), children: <History id={row.id} /> },
            ]}
          />
        )
      )}
      {writing && row && <SampleEmail row={row} onClose={() => setWriting(false)} />}
      {step && row && <StepModal step={step} row={row} onClose={() => setStep(null)} />}
    </Drawer>
  );
}

function SampleForm({ fixedCustomer, onTouched }: { fixedCustomer: boolean; onTouched: () => void }) {
  const { t, locale } = useI18n();
  const form = Form.useFormInstance();
  const [known, setKnown] = useState<Record<string, BomProduct>>({});
  const customerId: string | undefined = Form.useWatch('customerId');
  const items: Row[] = Form.useWatch('items') ?? [];
  const customer = useQuery({
    queryKey: ['options', 'sample-customer', customerId],
    queryFn: async () => (await api<CustomerOption[]>('GET', `/samples/options/customers?id=${customerId}`))[0] ?? null,
    enabled: Boolean(customerId),
  }).data;
  const set = (index: number, values: Row) => {
    const rows: Row[] = form.getFieldValue('items');
    form.setFieldValue('items', rows.map((x, i) => (i === index ? { ...x, ...values } : x)));
    onTouched();
  };
  const payer = SAMPLE_PAYERS.map((p) => ({ value: p, label: t(`sample.payer.${p}`) }));
  return (
    <>
      <section className="form-card">
        <h2>{t('sec.basic')}</h2>
        <GridRow gutter={16}>
          <Col xs={24} md={12}>
            <Form.Item name="customerId" label={t('f.customer')} required>
              <CustomerSelect
                disabled={fixedCustomer}
                onPick={(c) => form.setFieldsValue({ contactName: c.contacts[0]?.name ?? '', address: c.addresses[0] ? addressText(c.addresses[0]) : '' })}
              />
            </Form.Item>
          </Col>
          <Col xs={12} md={6}>
            <DateItem name="date" label="f.date" required />
          </Col>
          <Col xs={12} md={6}>
            <DateItem name="needBy" label="f.needBy" />
          </Col>
          <Col xs={24} md={12}>
            <Form.Item name="contactName" label={t('f.contactName')}>
              <AutoComplete options={(customer?.contacts ?? []).map((c) => ({ value: c.name }))} />
            </Form.Item>
          </Col>
          <Col xs={12} md={6}>
            <Form.Item name="samplePayer" label={t('f.samplePayer')} required>
              <Radio.Group options={payer} />
            </Form.Item>
          </Col>
          <Col xs={12} md={6}>
            <Form.Item name="freightPayer" label={t('f.freightPayer')} required>
              <Radio.Group options={payer} />
            </Form.Item>
          </Col>
          <Col span={24}>
            <Form.Item name="address" label={t('f.shipTo')}>
              <Input.TextArea autoSize={{ minRows: 2, maxRows: 6 }} />
            </Form.Item>
          </Col>
        </GridRow>
      </section>
      <section className="form-card">
        <h2>{t('sample.items')}</h2>
        <p className="muted">{t('sample.itemsHint')}</p>
        <Form.List name="items">
          {(rows, { add, remove }, { errors }) => (
            <>
              {rows.map((r) => {
                const item = items[r.name];
                return (
                  <div className="sample-row" key={r.key}>
                    <Form.Item name={[r.name, 'id']} hidden noStyle>
                      <Input />
                    </Form.Item>
                    <Form.Item name={[r.name, 'productId']} label={t('f.product')}>
                      <ProductSelect
                        url="/samples/options/products"
                        aria-label={t('f.product')}
                        allowClear
                        known={known}
                        onPick={(p) => {
                          setKnown((k) => ({ ...k, [p.id]: p }));
                          set(r.name, { productId: p.id, name: localName(locale, p), unitCode: p.unitCode });
                        }}
                      />
                    </Form.Item>
                    <Form.Item name={[r.name, 'name']} label={t('f.sampleName')}>
                      <Input aria-label={t('f.sampleName')} disabled={Boolean(item?.productId)} />
                    </Form.Item>
                    <Form.Item name={[r.name, 'quantity']} label={t('f.salesQuantity')} required>
                      <InputNumber aria-label={t('f.salesQuantity')} stringMode controls={false} />
                    </Form.Item>
                    <Form.Item name={[r.name, 'unitCode']} label={t('f.unitCode')} required>
                      <SourceSelect source={{ lookup: 'units', by: 'code' }} disabled={Boolean(item?.productId)} />
                    </Form.Item>
                    <Form.Item name={[r.name, 'remark']} label={t('f.sampleRemark')}>
                      <Input aria-label={t('f.sampleRemark')} />
                    </Form.Item>
                    <Button type="text" icon={<DeleteOutlined />} aria-label={t('act.remove')} title={t('act.remove')} onClick={() => remove(r.name)} />
                  </div>
                );
              })}
              <Form.ErrorList errors={errors} />
              <Button icon={<PlusOutlined />} onClick={() => add({ id: newId(), quantity: '1' })} style={{ marginBottom: 18 }}>
                {t('sample.addItem')}
              </Button>
            </>
          )}
        </Form.List>
      </section>
      <section className="form-card">
        <Form.Item name="remark" label={t('f.remark')} style={{ paddingTop: 18 }}>
          <Input.TextArea autoSize={{ minRows: 2, maxRows: 6 }} />
        </Form.Item>
      </section>
    </>
  );
}

function SampleView({ row, onOpen }: { row: Row; onOpen: (id: string) => void }) {
  const { t } = useI18n();
  const link = (s: Row) => (
    <Button key={s.id} type="link" size="small" onClick={() => onOpen(s.id)}>
      {s.code}
    </Button>
  );
  return (
    <>
      {(row.previous || row.next.length > 0) && (
        <div className="related">
          {row.previous && <span>{t('sample.previous')}{link(row.previous)}</span>}
          {row.next.length > 0 && <span>{t('sample.next')}{row.next.map(link)}</span>}
        </div>
      )}
      {row.status === 'VOID' && <p className="muted">{t('sample.voided', { reason: row.voidReason })}</p>}
      {row.result && (
        <section className="form-card">
          <h2>{t('sample.feedbackTitle')}</h2>
          <dl className="infos">
            <Info label={t('f.sampleResult')}>{t(`sample.result.${row.result as 'APPROVED'}`)}</Info>
            <Info label={t('f.date')}>{row.feedbackDate}</Info>
            <Info label={t('f.feedback')} wide>{row.feedback}</Info>
          </dl>
        </section>
      )}
      {row.sentDate && (
        <section className="form-card">
          <h2>{t('sample.shipping')}</h2>
          <dl className="infos">
            <Info label={t('f.sentDate')}>{row.sentDate}</Info>
            <Info label={t('f.courier')}>{row.courier}</Info>
            <Info label={t('f.trackingNo')}>
              {row.trackingNo && (
                <>
                  {row.trackingNo}{' '}
                  {/* 17TRACK 能查各家快递。只把单号带过去 */}
                  <a href={`https://www.17track.net/?nums=${encodeURIComponent(row.trackingNo)}`} target="_blank" rel="noreferrer">
                    {t('sample.track')}
                  </a>
                </>
              )}
            </Info>
          </dl>
        </section>
      )}
      <section className="form-card">
        <h2>{t('sample.items')}</h2>
        {row.items.map((x: Row) => (
          <div className="news" key={x.id}>
            <span className="news-text">
              <b>{x.name}</b>
              <small>{[x.productCode, x.spec, x.remark].filter(Boolean).join(' · ')}</small>
            </span>
            <span className="push num">
              {`${grouped(x.quantity)} ${x.unitCode}`}
              {Number(row.taken[x.id] ?? 0) > 0 && <small className="muted block">{t('sampleStock.taken', { n: grouped(row.taken[x.id]) })}</small>}
            </span>
          </div>
        ))}
      </section>
      <section className="form-card">
        <h2>{t('sec.basic')}</h2>
        <dl className="infos">
          <Info label={t('f.date')}>{row.date}</Info>
          <Info label={t('f.needBy')}>{row.needBy}</Info>
          <Info label={t('f.contactName')}>{row.contactName}</Info>
          <Info label={t('f.samplePayer')}>{t(`sample.payer.${row.samplePayer as 'SELLER'}`)}</Info>
          <Info label={t('f.freightPayer')}>{t(`sample.payer.${row.freightPayer as 'SELLER'}`)}</Info>
          <Info label={t('f.createdBy')}>{row.createdByName}</Info>
          <Info label={t('f.shipTo')} wide>{row.address && <span style={{ whiteSpace: 'pre-line' }}>{row.address}</span>}</Info>
          <Info label={t('f.remark')} wide>{row.remark}</Info>
        </dl>
      </section>
    </>
  );
}

function StepModal({ step, row, onClose }: { step: Step; row: Row; onClose: () => void }) {
  const { t } = useI18n();
  const [form] = Form.useForm();
  const { submit, busy, failure, clearErrors } = useSubmit(form);
  const act = useAction();
  const [reason, setReason] = useState('');
  if (step === 'void') {
    return (
      <Modal
        open
        title={t('sample.voidTitle', { name: row.code })}
        okText={t('act.void')}
        okButtonProps={{ danger: true, disabled: !reason.trim() }}
        onOk={async () => {
          await act(() => api('POST', `/samples/${row.id}/void`, { version: row.version, reason }));
          onClose();
        }}
        onCancel={onClose}
      >
        <Input.TextArea aria-label={t('f.voidReason')} placeholder={t('f.voidReason')} value={reason} maxLength={500} onChange={(e) => setReason(e.target.value)} autoSize={{ minRows: 2 }} />
      </Modal>
    );
  }
  const schema = step === 'send' ? sampleSentSchema : sampleFeedbackSchema;
  return (
    <Modal
      open
      title={t(step === 'send' ? 'sample.send' : 'sample.feedback')}
      okText={t('act.save')}
      okButtonProps={{ loading: busy }}
      onOk={() => form.submit()}
      onCancel={onClose}
    >
      <FailureAlert code={failure === 'validation' ? null : failure} />
      <Form
        form={form}
        layout="vertical"
        initialValues={{ ...row, sentDate: row.sentDate ?? localToday(), feedbackDate: row.feedbackDate ?? localToday() }}
        onValuesChange={clearErrors}
        onFinish={async (v: Row) => {
          if (await submit(schema, v, () => api('POST', `/samples/${row.id}/${step}`, { ...v, version: row.version }))) onClose();
        }}
      >
        {step === 'send' ? (
          <>
            <p className="muted">{t('sample.sendHint')}</p>
            {row.status === 'PREPARING' && row.items.some((x: Row) => x.productId && compareDecimal(row.taken[x.id] ?? '0', x.quantity) < 0) && (
              <Alert type="info" showIcon style={{ marginBottom: 16 }} title={t('sampleStock.notTaken')} />
            )}
            <DateItem name="sentDate" label="f.sentDate" required />
            <Form.Item name="courier" label={t('f.courier')} required>
              <AutoComplete options={COURIERS.map((value) => ({ value }))} />
            </Form.Item>
            <Form.Item name="trackingNo" label={t('f.trackingNo')}>
              <Input />
            </Form.Item>
          </>
        ) : (
          <>
            <Form.Item name="result" label={t('f.sampleResult')} required>
              <Radio.Group options={SAMPLE_RESULTS.map((r) => ({ value: r, label: t(`sample.result.${r}`) }))} />
            </Form.Item>
            <DateItem name="feedbackDate" label="f.date" required />
            <Form.Item name="feedback" label={t('f.feedback')}>
              <Input.TextArea autoSize={{ minRows: 3, maxRows: 10 }} />
            </Form.Item>
          </>
        )}
      </Form>
    </Modal>
  );
}

function History({ id }: { id: string }) {
  const history = useQuery({ queryKey: ['samples', 'history', id], queryFn: () => api<AuditEntry[]>('GET', `/samples/${id}/history`) });
  return (
    <div className="panel">
      <AuditTable entries={history.data} loading={history.isPending} single />
    </div>
  );
}
