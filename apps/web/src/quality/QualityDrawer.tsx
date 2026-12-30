import { useEffect, useMemo, useState } from 'react';
import { CopyOutlined, EditOutlined } from '@ant-design/icons';
import { Alert, App, Button, Drawer, Form, Input, InputNumber, Modal, Radio, Result, Select, Skeleton, Steps, Tabs, Timeline, type FormInstance } from 'antd';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import dayjs from 'dayjs';
import { Link } from 'react-router';
import {
  CAUSE_TYPES,
  missingForSolution,
  optionalText,
  QUALITY_FLOW,
  qualityAssignSchema,
  qualityFeedbackSchema,
  qualityReplySchema,
  qualitySolutionSchema,
  SEVERITIES,
  type AuditEntry,
  type QualityAction,
  type QualityStatus,
} from '@erp/shared';
import { api, newId, useCan, useLookups, useMe, type Row } from '../api';
import { AuditTable } from '../AuditTable';
import { FailureAlert, useAction, useSubmit } from '../forms';
import { errorText, isKey, localName, useI18n, type Key } from '../i18n';
import { DateItem } from '../sales/common';
import { grouped, Info, Person } from '../ui';
import {
  CasePhotos,
  CustomerSelect,
  localToday,
  OrderSelect,
  Photos,
  ProductSelect,
  QualityStatusTag,
  SeverityTag,
  SolverSelect,
  uploadFile,
  type OrderOption,
  type PendingFile,
} from './common';

const STEPS = ['OPEN', 'PROCESSING', 'REVIEW', 'CLOSED'] as const;
const FEEDBACK_FIELDS = Object.keys(qualityFeedbackSchema.shape);
const SOLUTION_FIELDS = Object.keys(qualitySolutionSchema.shape);
const REPLY_FIELDS = Object.keys(qualityReplySchema.shape);
/** 提交方案时必填的格子也要标红 */
const submitSchema = qualitySolutionSchema.superRefine((v, ctx) => {
  for (const { path, code } of missingForSolution(v)) ctx.addIssue({ code: 'custom', path: [path], message: code });
});

/** 标题留空会自动补上,所以表单里不算漏填 */
const formSchema = qualityFeedbackSchema.extend({ title: optionalText(100) });

const pick = (row: Row, fields: string[]) => Object.fromEntries(fields.map((f) => [f, row[f]]));

function useDiscard() {
  const { t } = useI18n();
  const { modal } = App.useApp();
  return (dirty: boolean, then: () => void) => {
    if (!dirty) return then();
    modal.confirm({
      title: t('ui.unsavedTitle'),
      content: t('ui.unsavedText'),
      okText: t('act.discard'),
      cancelText: t('act.continue'),
      okButtonProps: { danger: true },
      onOk: then,
    });
  };
}

/**
 * 抽屉里有几张互不相关的小表单(反馈、方案、回复),各存各的。
 * 自己这几格没被别人改过,就跟上最新版本;被改过就保留旧版本号,保存时会提示冲突。
 */
function useSection(row: Row | undefined, fields: string[], active: boolean) {
  const [form] = Form.useForm();
  const [dirty, setDirty] = useState(false);
  const [loaded, setLoaded] = useState<Row | null>(null);
  const submit = useSubmit(form);
  useEffect(() => {
    if (!active || !row || row === loaded) return;
    const same = loaded && JSON.stringify(pick(loaded, fields)) === JSON.stringify(pick(row, fields));
    if (!same && dirty) return;
    if (!same) {
      form.resetFields();
      form.setFieldsValue(pick(row, fields));
    }
    setLoaded(row);
  }, [active, row, loaded, dirty, fields, form]);
  const onValuesChange = (changed: Row) => {
    setDirty(true);
    submit.clearErrors(changed);
  };
  const reset = () => {
    setDirty(false);
    setLoaded(null);
    submit.clearFailure();
  };
  return { form, dirty: active && dirty, setDirty, version: loaded?.version as number, onValuesChange, reset, ...submit };
}
type Section = ReturnType<typeof useSection>;

// ───────────── 反馈内容的表单 ─────────────

function FeedbackForm({ form, onOrder }: { form: FormInstance; onOrder: (order: OrderOption) => void }) {
  const { t, locale } = useI18n();
  const defectTypes = useLookups().data?.defectTypes ?? [];
  const customerId = Form.useWatch('customerId', form) as string | undefined;
  const orderId = Form.useWatch('orderId', form) as string | undefined;
  const defectTypeId = Form.useWatch('defectTypeId', form) as string | undefined;
  return (
    <>
      <section className="form-card">
        <h2>{t('quality.where')}</h2>
        <div className="form-grid">
          <Form.Item name="orderId" label={t('f.orderId')}>
            <OrderSelect allowClear customerId={customerId} onPick={onOrder} />
          </Form.Item>
          <Form.Item name="customerId" label={t('f.customerId')} required>
            <CustomerSelect
              onPick={(c) => {
                form.setFieldValue('orderId', null);
                form.setFieldValue('contactName', c.contacts[0] ?? '');
              }}
            />
          </Form.Item>
          <Form.Item name="productId" label={t('f.productId')}>
            <ProductSelect allowClear orderId={orderId} />
          </Form.Item>
          <Form.Item name="contactName" label={t('f.contactName')}>
            <Input />
          </Form.Item>
          <Form.Item name="quantity" label={t('f.defectQuantity')}>
            <InputNumber stringMode min="0" style={{ width: '100%' }} />
          </Form.Item>
          <Form.Item name="batchNo" label={t('f.batchNo')}>
            <Input />
          </Form.Item>
          <DateItem name="date" label="f.feedbackDate" required />
        </div>
      </section>
      <section className="form-card">
        <h2>{t('quality.problem')}</h2>
        <div className="form-grid">
          <Form.Item name="defectTypeId" label={t('f.defectTypeId')} required>
            <Select
              placeholder={t('ui.select')}
              showSearch={{ optionFilterProp: 'label' }}
              options={defectTypes.filter((d) => d.active || d.id === defectTypeId).map((d) => ({ value: d.id, label: localName(locale, d) }))}
            />
          </Form.Item>
          <Form.Item name="severity" label={t('f.severity')} required>
            <Radio.Group optionType="button" options={SEVERITIES.map((s) => ({ value: s, label: t(`quality.severity.${s}`) }))} />
          </Form.Item>
        </div>
        <Form.Item name="title" label={t('f.caseTitle')}>
          <Input placeholder={t('quality.titleHint')} maxLength={100} />
        </Form.Item>
        <Form.Item name="description" label={t('f.caseDescription')} required>
          <Input.TextArea autoSize={{ minRows: 3, maxRows: 12 }} />
        </Form.Item>
        <Form.Item name="customerRequest" label={t('f.customerRequest')}>
          <Input.TextArea autoSize={{ minRows: 1, maxRows: 6 }} />
        </Form.Item>
        <Form.Item name="sourceText" label={t('f.sourceText')} extra={t('quality.sourceHint')}>
          <Input.TextArea autoSize={{ minRows: 2, maxRows: 10 }} />
        </Form.Item>
      </section>
    </>
  );
}

/** 选了订单就带出客户;订单里只有一个产品时连产品也带出 */
const fillFromOrder = async (form: FormInstance, order: OrderOption) => {
  const values: Row = { customerId: order.customerId };
  const productId = form.getFieldValue('productId') as string | undefined;
  if (order.productIds.length === 1) values.productId = order.productIds[0];
  else if (productId && !order.productIds.includes(productId)) values.productId = null;
  if (!form.getFieldValue('contactName')) {
    const [customer] = await api<{ contacts: string[] }[]>('GET', `/quality/options/customers?id=${order.customerId}`).catch(() => []);
    values.contactName = customer?.contacts[0] ?? '';
  }
  form.setFieldsValue(values);
  form.setFields(Object.keys(values).map((name) => ({ name, errors: [] })) as never);
};

/** 标题留空时用“产品 + 问题类型”,少打一次字 */
function useAutoTitle() {
  const { locale } = useI18n();
  const defectTypes = useLookups().data?.defectTypes ?? [];
  return async (values: Row): Promise<Row> => {
    const type = defectTypes.find((d) => d.id === values.defectTypeId);
    if (values.title?.trim() || !type) return values;
    const [product] = values.productId
      ? await api<{ nameZh: string; nameEn: string }[]>('GET', `/quality/options/products?id=${values.productId}`).catch(() => [])
      : [];
    return { ...values, title: [product && localName(locale, product), localName(locale, type)].filter(Boolean).join(' ').slice(0, 100) };
  };
}

export function NewCase({ orderId, onOpen, onClose }: { orderId: string | null; onOpen: (id: string) => void; onClose: () => void }) {
  const { t } = useI18n();
  const { message } = App.useApp();
  const discard = useDiscard();
  const autoTitle = useAutoTitle();
  const [form] = Form.useForm();
  const [id] = useState(newId);
  const [dirty, setDirty] = useState(false);
  const [files, setFiles] = useState<PendingFile[]>([]);
  const { submit, busy, failure, clearErrors } = useSubmit(form);

  useEffect(() => {
    if (!orderId) return;
    void api<OrderOption[]>('GET', `/quality/options/orders?id=${orderId}`)
      .then(([order]) => {
        if (!order) return;
        form.setFieldsValue({ orderId });
        return fillFromOrder(form, order);
      })
      .catch(() => undefined);
  }, [orderId, form]);

  const save = async (entered: Row) => {
    const values = await autoTitle(entered);
    const saved = await submit(formSchema.extend(qualityAssignSchema.partial().shape), values, async () => {
      await api('POST', '/quality/cases', { ...values, id });
      let failed = 0;
      for (const file of files) await uploadFile(id, 'FEEDBACK', file).catch(() => failed++);
      return failed;
    });
    if (!saved) return;
    if (saved.result) void message.warning(t('quality.uploadFailed', { n: saved.result }), 8);
    onOpen(id);
  };
  const changed = dirty || files.length > 0;
  return (
    <Drawer
      open
      size={960}
      className="record-drawer"
      title={t('quality.new')}
      onClose={() => discard(changed, onClose)}
      mask={{ closable: !changed }}
      footer={
        <div className="drawer-foot">
          <Button onClick={() => discard(changed, onClose)}>{t('act.cancel')}</Button>
          <Button type="primary" loading={busy} onClick={() => form.submit()}>
            {t('act.save')}
          </Button>
        </div>
      }
    >
      <FailureAlert code={failure} />
      <Form
        form={form}
        layout="vertical"
        initialValues={{ date: localToday(), severity: 'MAJOR' }}
        onFinish={save}
        onValuesChange={(v: Row) => {
          setDirty(true);
          clearErrors(v);
        }}
      >
        <FeedbackForm form={form} onOrder={(order) => void fillFromOrder(form, order)} />
        <section className="form-card">
          <h2>{t('quality.photos')}</h2>
          <Photos
            paste
            pending={files}
            hint={files.length ? t('quality.photoLater') : undefined}
            onAdd={(list) => setFiles((all) => [...all, ...list])}
            onRemove={(fileId) => setFiles((all) => all.filter((f) => f.id !== fileId))}
          />
        </section>
        <section className="form-card">
          <h2>{t('quality.assignCard')}</h2>
          <div className="form-grid">
            <Form.Item name="assigneeId" label={t('f.assigneeId')} extra={t('quality.assignLater')}>
              <SolverSelect
                allowClear
                onChange={(v) => {
                  form.setFieldValue('assigneeId', v);
                  if (v && !form.getFieldValue('dueDate')) form.setFieldValue('dueDate', suggestedDue());
                }}
              />
            </Form.Item>
            <DateItem name="dueDate" label="f.dueDate" />
          </div>
        </section>
      </Form>
    </Drawer>
  );
}
/** 建议期限:7 天后 */
const suggestedDue = () => dayjs().add(7, 'day').format('YYYY-MM-DD');

// ───────────── 打开一张反馈 ─────────────

export function QualityDrawer({ id, onClose }: { id: string; onClose: () => void }) {
  const { t } = useI18n();
  const { modal } = App.useApp();
  const me = useMe().data!;
  const can = useCan();
  const canEdit = can('quality.edit');
  const canSolve = can('quality.solve');
  const act = useAction();
  const discard = useDiscard();
  const autoTitle = useAutoTitle();
  const queryClient = useQueryClient();
  const [editing, setEditing] = useState(false);
  const [assigning, setAssigning] = useState(false);
  const [note, setNote] = useState<'REJECT' | 'REOPEN' | 'VOID' | null>(null);
  const path = `/quality/cases/${id}`;
  const recordKey = ['quality', 'record', id];
  const record = useQuery({ queryKey: recordKey, queryFn: () => api('GET', path) });
  const row = record.data;
  const status = row?.status as QualityStatus | undefined;
  const live = status === 'OPEN' || status === 'PROCESSING' || status === 'REVIEW';
  const solving = canSolve && status === 'PROCESSING' && !editing;
  const replying = (canEdit || canSolve) && (status === 'PROCESSING' || status === 'REVIEW') && !editing;

  const feedback = useSection(row, FEEDBACK_FIELDS, editing && live);
  const solution = useSection(row, SOLUTION_FIELDS, solving);
  const reply = useSection(row, REPLY_FIELDS, replying);
  const dirty = feedback.dirty || solution.dirty || reply.dirty;

  const reload = (section: Section) => async () => {
    section.reset();
    await record.refetch();
  };
  const saveFeedback = async (entered: Row) => {
    const values = await autoTitle(entered);
    if (!(await feedback.submit(formSchema, values, () => api('PATCH', path, { ...values, version: feedback.version })))) return;
    feedback.reset();
    setEditing(false);
  };
  const saveReply = async (values: Row) => {
    if (await reply.submit(qualityReplySchema, values, () => api('PATCH', `${path}/reply`, { ...values, version: reply.version }))) {
      reply.setDirty(false);
    }
  };
  /** 提交方案时先存下刚写的内容 */
  const saveSolution = async (andSubmit: boolean) => {
    const values: Row = solution.form.getFieldsValue(true);
    await solution.submit(andSubmit ? submitSchema : qualitySolutionSchema, values, async () => {
      let version = solution.version;
      if (solution.dirty) {
        const saved = await api('PATCH', `${path}/solution`, { ...values, version });
        queryClient.setQueryData(recordKey, saved);
        solution.setDirty(false);
        version = saved.version;
      }
      if (andSubmit) await api('POST', `${path}/status`, { version, action: 'SUBMIT' });
    });
  };

  const setStatus = (action: QualityAction, extra: Row = {}) => api('POST', `${path}/status`, { version: row!.version, action, ...extra });
  const allowed = (action: QualityAction) =>
    status !== undefined && QUALITY_FLOW[action].from.includes(status) && QUALITY_FLOW[action].any.some(can);
  const confirm = (name: 'take' | 'withdraw' | 'close', run: () => Promise<unknown>) =>
    modal.confirm({
      title: t(`quality.${name}Title`, { name: row!.code }),
      content: t(`quality.${name}Text`),
      okText: t(`quality.${name}`),
      onOk: () => act(run),
    });

  const main = editing ? (
    <>
      <Button onClick={() => discard(feedback.dirty, () => { feedback.reset(); setEditing(false); })}>{t('act.cancel')}</Button>
      <Button type="primary" loading={feedback.busy} onClick={() => feedback.form.submit()}>
        {t('act.save')}
      </Button>
    </>
  ) : (
    row && (
      <>
        <Button onClick={() => discard(dirty, onClose)}>{t('act.close')}</Button>
        {!dirty && status === 'OPEN' && canSolve && (
          <Button
            type={canEdit ? 'default' : 'primary'}
            onClick={() => confirm('take', () => setStatus('ASSIGN', { assigneeId: me.id, dueDate: row.dueDate ?? suggestedDue() }))}
          >
            {t('quality.take')}
          </Button>
        )}
        {!dirty && allowed('ASSIGN') && (
          <Button type={status === 'OPEN' && canEdit ? 'primary' : 'default'} onClick={() => setAssigning(true)}>
            {t(status === 'OPEN' ? 'quality.assign' : 'quality.reassign')}
          </Button>
        )}
        {!dirty && allowed('WITHDRAW') && (
          <Button onClick={() => confirm('withdraw', () => setStatus('WITHDRAW'))}>{t('quality.withdraw')}</Button>
        )}
        {!dirty && allowed('REJECT') && <Button onClick={() => setNote('REJECT')}>{t('quality.reject')}</Button>}
        {!dirty && allowed('CLOSE') && (
          <Button type="primary" onClick={() => confirm('close', () => setStatus('CLOSE'))}>
            {t('quality.close')}
          </Button>
        )}
        {allowed('REOPEN') && <Button onClick={() => setNote('REOPEN')}>{t('quality.reopen')}</Button>}
        {solving && (
          <>
            <Button loading={solution.busy} disabled={!solution.dirty} onClick={() => void saveSolution(false)}>
              {t('act.save')}
            </Button>
            <Button type="primary" loading={solution.busy} disabled={reply.dirty} onClick={() => void saveSolution(true)}>
              {t('quality.submit')}
            </Button>
          </>
        )}
      </>
    )
  );

  return (
    <Drawer
      open
      size={1040}
      className="record-drawer"
      title={row ? `${row.code} ${row.title}` : ''}
      extra={status && <QualityStatusTag status={status} />}
      onClose={() => discard(dirty, onClose)}
      mask={{ closable: !dirty }}
      footer={
        row && (
          <div className="drawer-foot">
            <div className="first">
              {!dirty && !editing && allowed('VOID') && (
                <Button danger onClick={() => setNote('VOID')}>
                  {t('act.void')}
                </Button>
              )}
            </div>
            {main}
          </div>
        )
      }
    >
      {record.error && !row ? (
        <Result status="warning" title={errorText(t, record.error.message)} />
      ) : !row ? (
        <Skeleton active />
      ) : editing ? (
        <>
          <FailureAlert code={feedback.failure} onReload={() => void reload(feedback)()} />
          <Form form={feedback.form} layout="vertical" onFinish={saveFeedback} onValuesChange={feedback.onValuesChange}>
            <FeedbackForm form={feedback.form} onOrder={(order) => void fillFromOrder(feedback.form, order)} />
          </Form>
        </>
      ) : (
        <Tabs
          items={[
            {
              key: 'content',
              label: t('sales.content'),
              children: (
                <>
                  {status !== 'VOID' && (
                    <Steps size="small" current={STEPS.indexOf(status as never) + (status === 'CLOSED' ? 1 : 0)} items={STEPS.map((s) => ({ title: t(`quality.status.${s}`) }))} />
                  )}
                  {status === 'VOID' && <Alert type="info" showIcon style={{ marginBottom: 16 }} title={t('quality.voidNote', { note: row.statusNote })} />}
                  {status === 'PROCESSING' && row.statusNote && (
                    <Alert type="warning" showIcon style={{ marginBottom: 16 }} title={t('quality.returned', { note: row.statusNote })} />
                  )}
                  <FeedbackCard row={row} onEdit={canEdit && live && !dirty ? () => setEditing(true) : undefined}>
                    <CasePhotos row={row} stage="FEEDBACK" editable={canEdit && live} paste={canEdit && live && !solving} />
                  </FeedbackCard>
                  {status !== 'OPEN' && (
                    <SolutionCard row={row} section={solution} editable={solving} onReload={reload(solution)}>
                      <CasePhotos row={row} stage="SOLUTION" editable={solving} paste={solving} />
                    </SolutionCard>
                  )}
                  {(replying || row.customerReply) && (
                    <ReplyCard row={row} section={reply} editable={replying} save={saveReply} onReload={reload(reply)} />
                  )}
                </>
              ),
            },
            {
              key: 'notes',
              label: `${t('quality.notes')}${row.notes.length ? ` (${row.notes.length})` : ''}`,
              children: <Notes row={row} canWrite={(canEdit || canSolve) && status !== 'VOID'} />,
            },
            { key: 'history', label: t('ui.history'), children: <History id={id} /> },
          ]}
        />
      )}
      {assigning && row && <AssignModal row={row} send={(v) => setStatus('ASSIGN', v)} onClose={() => setAssigning(false)} />}
      {note && row && <NoteModal action={note} name={row.code} send={(text) => setStatus(note, { note: text })} onClose={() => setNote(null)} />}
    </Drawer>
  );
}

function FeedbackCard({ row, onEdit, children }: { row: Row; onEdit?: () => void; children: React.ReactNode }) {
  const { t, locale } = useI18n();
  const canOrder = useCan()('order.view');
  return (
    <section className="form-card">
      <div className="card-head">
        <h2>{t('quality.feedback')}</h2>
        {onEdit && (
          <Button size="small" icon={<EditOutlined />} onClick={onEdit}>
            {t('act.edit')}
          </Button>
        )}
      </div>
      <dl className="infos">
        <Info label={t('f.customer')}>{`${row.customerCode} ${row.customerName}`}</Info>
        <Info label={t('f.orderId')}>
          {row.orderCode && (canOrder ? <Link to={`/orders?open=${row.orderId}`}>{row.orderCode}</Link> : row.orderCode)}
        </Info>
        <Info label={t('f.product')}>
          {row.productCode && [row.productCode, localName(locale, { nameZh: row.productNameZh, nameEn: row.productNameEn }), row.productSpec].filter(Boolean).join(' ')}
        </Info>
        <Info label={t('f.defectTypeId')}>
          <span className="tags">
            {localName(locale, { nameZh: row.defectTypeZh, nameEn: row.defectTypeEn })}
            <SeverityTag severity={row.severity} />
          </span>
        </Info>
        <Info label={t('f.defectQuantity')}>{row.quantity && `${grouped(row.quantity)} ${row.unitCode}`}</Info>
        <Info label={t('f.batchNo')}>{row.batchNo}</Info>
        <Info label={t('f.feedbackDate')}>{row.date}</Info>
        <Info label={t('f.contactName')}>{row.contactName}</Info>
        <Info label={t('f.owner')}>{row.ownerName}</Info>
        <Info label={t('f.assigneeId')}>{row.assigneeName}</Info>
        <Info label={t('f.dueDate')}>{row.dueDate}</Info>
        <Info label={t('f.closedAt')}>{row.closedAt && dayjs(row.closedAt).format('YYYY-MM-DD')}</Info>
        <Info label={t('f.caseDescription')} wide>{row.description}</Info>
        <Info label={t('f.customerRequest')} wide>{row.customerRequest}</Info>
        <Info label={t('f.sourceText')} wide>{row.sourceText}</Info>
      </dl>
      {children}
    </section>
  );
}

function SolutionCard({ row, section, editable, onReload, children }: { row: Row; section: Section; editable: boolean; onReload: () => Promise<void>; children: React.ReactNode }) {
  const { t } = useI18n();
  const { modal } = App.useApp();
  const { form } = section;
  const similar = useQuery({
    queryKey: ['quality', 'similar', row.id, row.version],
    queryFn: () => api<Row[]>('GET', `/quality/cases/${row.id}/similar`),
    enabled: editable,
  });
  const apply = (from: Row) => {
    const values = pick(from, SOLUTION_FIELDS);
    const run = () => {
      form.setFieldsValue(values);
      section.onValuesChange(values);
      section.clearFailure();
    };
    const filled = SOLUTION_FIELDS.some((f) => form.getFieldValue(f));
    if (!filled) return run();
    modal.confirm({ title: t('quality.useTitle'), content: t('quality.useText', { name: from.code }), okText: t('quality.use'), onOk: run });
  };
  const area = (name: string, minRows = 2) => (
    <Form.Item name={name} label={t(`f.${name}` as Key)} required={['rootCause', 'corrective'].includes(name)}>
      <Input.TextArea autoSize={{ minRows, maxRows: 14 }} />
    </Form.Item>
  );
  return (
    <section className="form-card">
      <h2>{t('quality.solution')}</h2>
      {editable ? (
        <>
          <FailureAlert code={section.failure} onReload={() => void onReload()} />
          {Boolean(similar.data?.length) && (
            <div className="similar">
              <b>{t('quality.similar')}</b>
              {similar.data!.map((s) => (
                <div className="similar-row" key={s.id}>
                  <div>
                    <Link to={`/quality-cases?open=${s.id}`} target="_blank">{`${s.code} ${s.title}`}</Link>{' '}
                    <span className="muted">{[s.customerName, s.date].join(' · ')}</span>
                    <p>{`${t('f.rootCause')}：${s.rootCause}`}</p>
                    <p>{`${t('f.corrective')}：${s.corrective}`}</p>
                  </div>
                  <Button size="small" onClick={() => apply(s)}>
                    {t('quality.use')}
                  </Button>
                </div>
              ))}
            </div>
          )}
          <Form form={form} layout="vertical" onValuesChange={section.onValuesChange}>
            {area('containment', 1)}
            {area('rootCause')}
            <Form.Item name="causeType" label={t('f.causeType')} required>
              <Radio.Group optionType="button" options={CAUSE_TYPES.map((c) => ({ value: c, label: t(`quality.cause.${c}`) }))} />
            </Form.Item>
            {area('corrective')}
            {area('preventive', 1)}
          </Form>
        </>
      ) : row.rootCause || row.corrective || row.containment || row.preventive ? (
        <dl className="infos">
          <Info label={t('f.containment')} wide>{row.containment}</Info>
          <Info label={t('f.rootCause')} wide>{row.rootCause}</Info>
          <Info label={t('f.causeType')} wide>{row.causeType && t(`quality.cause.${row.causeType}` as Key)}</Info>
          <Info label={t('f.corrective')} wide>{row.corrective}</Info>
          <Info label={t('f.preventive')} wide>{row.preventive}</Info>
        </dl>
      ) : (
        <p className="muted">{t('quality.noSolution')}</p>
      )}
      {children}
    </section>
  );
}

function ReplyCard({ row, section, editable, save, onReload }: { row: Row; section: Section; editable: boolean; save: (v: Row) => Promise<void>; onReload: () => Promise<void> }) {
  const { t, locale } = useI18n();
  const { message } = App.useApp();
  const typed = Form.useWatch('customerReply', section.form) as string | undefined;
  const text = editable ? (typed ?? '') : row.customerReply;
  const draft = () => {
    const subject = [row.orderCode, localName(locale, { nameZh: row.productNameZh, nameEn: row.productNameEn }) || row.title].filter(Boolean).join(' ');
    const values = {
      customerReply: t('quality.replyDraft', {
        contact: row.contactName || t('quality.replyCustomer'),
        subject,
        cause: row.rootCause,
        corrective: row.corrective,
        preventive: row.preventive ? t('quality.replyPreventive', { text: row.preventive }) : '',
      }),
    };
    section.form.setFieldsValue(values);
    section.onValuesChange(values);
  };
  const copy = async () => {
    try {
      // 没有 HTTPS 的内网地址上 navigator.clipboard 不存在
      await navigator.clipboard.writeText(text);
      void message.success(t('quality.copied'));
    } catch {
      void message.info(t('quality.copyFailed'));
    }
  };
  return (
    <section className="form-card">
      <div className="card-head">
        <h2>{t('quality.reply')}</h2>
        <span className="tags">
          {editable && !text && row.rootCause && row.corrective && (
            <Button size="small" onClick={draft}>
              {t('quality.draftReply')}
            </Button>
          )}
          {text && (
            <Button size="small" icon={<CopyOutlined />} onClick={() => void copy()}>
              {t('quality.copyReply')}
            </Button>
          )}
          {section.dirty && (
            <Button size="small" type="primary" loading={section.busy} onClick={() => section.form.submit()}>
              {t('act.save')}
            </Button>
          )}
        </span>
      </div>
      {editable ? (
        <>
          <FailureAlert code={section.failure} onReload={() => void onReload()} />
          <Form form={section.form} layout="vertical" onFinish={save} onValuesChange={section.onValuesChange}>
            <Form.Item name="customerReply">
              <Input.TextArea aria-label={t('f.customerReply')} autoSize={{ minRows: 3, maxRows: 18 }} />
            </Form.Item>
          </Form>
        </>
      ) : (
        <p className="follow-text">{row.customerReply}</p>
      )}
    </section>
  );
}

function Notes({ row, canWrite }: { row: Row; canWrite: boolean }) {
  const { t } = useI18n();
  const act = useAction();
  const [text, setText] = useState('');
  const [noteId, setNoteId] = useState(newId);
  const [busy, setBusy] = useState(false);
  const send = async () => {
    setBusy(true);
    if (await act(() => api('POST', `/quality/cases/${row.id}/notes`, { id: noteId, text }))) {
      setText('');
      setNoteId(newId());
    }
    setBusy(false);
  };
  const entries: Row[] = useMemo(
    () => [...row.notes, { id: 'created', action: 'CREATE', text: '', createdByName: row.createdByName, createdAt: row.createdAt }],
    [row],
  );
  return (
    <section className="form-card">
      {canWrite && (
        <div className="follow">
          <Input.TextArea
            aria-label={t('quality.notes')}
            placeholder={t('quality.notePlaceholder')}
            autoSize={{ minRows: 2, maxRows: 8 }}
            maxLength={5000}
            value={text}
            onChange={(e) => setText(e.target.value)}
          />
          <Button type="primary" loading={busy} disabled={!text.trim()} onClick={() => void send()}>
            {t('act.save')}
          </Button>
        </div>
      )}
      <Timeline
        items={entries.map((n) => {
          const action = ['NOTE', 'ASSIGN', 'CREATE'].includes(n.action) ? `action.${n.action}` : `action.QUALITY_${n.action}`;
          return {
            key: n.id,
            content: (
              <>
                <span className="tags">
                  <Person name={n.createdByName} />
                  <span className={`act act-${action.slice(7)}`}>{isKey(action) ? t(action) : n.action}</span>
                  <span className="muted num">{dayjs(n.createdAt).format('YYYY-MM-DD HH:mm')}</span>
                </span>
                {n.text && <div className="follow-text">{n.text}</div>}
              </>
            ),
          };
        })}
      />
    </section>
  );
}

function History({ id }: { id: string }) {
  const history = useQuery({ queryKey: ['quality', 'history', id], queryFn: () => api<AuditEntry[]>('GET', `/quality/cases/${id}/history`) });
  return (
    <div className="panel">
      <AuditTable entries={history.data} loading={history.isPending} single />
    </div>
  );
}

function AssignModal({ row, send, onClose }: { row: Row; send: (v: Row) => Promise<unknown>; onClose: () => void }) {
  const { t } = useI18n();
  const [form] = Form.useForm();
  const { submit, busy, failure, clearErrors } = useSubmit(form);
  return (
    <Modal
      open
      title={t(row.status === 'OPEN' ? 'quality.assign' : 'quality.reassign')}
      okText={t('act.save')}
      okButtonProps={{ loading: busy }}
      onOk={() => form.submit()}
      onCancel={onClose}
    >
      <FailureAlert code={failure === 'validation' ? null : failure} />
      <Form
        form={form}
        layout="vertical"
        initialValues={{ assigneeId: row.assigneeId, dueDate: row.dueDate ?? suggestedDue() }}
        onValuesChange={clearErrors}
        onFinish={async (v: Row) => {
          if (await submit(qualityAssignSchema, v, () => send(v))) onClose();
        }}
      >
        <Form.Item name="assigneeId" label={t('f.assigneeId')} required>
          <SolverSelect />
        </Form.Item>
        <DateItem name="dueDate" label="f.dueDate" />
      </Form>
    </Modal>
  );
}

function NoteModal({ action, name, send, onClose }: { action: 'REJECT' | 'REOPEN' | 'VOID'; name: string; send: (note: string) => Promise<unknown>; onClose: () => void }) {
  const { t } = useI18n();
  const [form] = Form.useForm();
  const { submit, busy, failure } = useSubmit(form);
  const key = { REJECT: 'reject', REOPEN: 'reopen', VOID: 'void' }[action] as 'reject' | 'reopen' | 'void';
  return (
    <Modal
      open
      title={t(`quality.${key}Title`, { name })}
      okText={key === 'void' ? t('act.void') : t(`quality.${key}`)}
      okButtonProps={{ danger: key === 'void', loading: busy }}
      onOk={() => form.submit()}
      onCancel={onClose}
    >
      <FailureAlert code={failure === 'validation' ? null : failure} />
      {key === 'void' && <p>{t('quality.voidText')}</p>}
      <Form
        form={form}
        layout="vertical"
        onFinish={async (v: Row) => {
          if (!v.note?.trim()) return form.setFields([{ name: 'note', errors: [t('err.required')] }]);
          if (await submit(null, v, () => send(v.note))) onClose();
        }}
      >
        <Form.Item name="note" label={t('f.reason')} required>
          <Input.TextArea autoFocus autoSize={{ minRows: 2, maxRows: 6 }} maxLength={2000} />
        </Form.Item>
      </Form>
    </Modal>
  );
}
