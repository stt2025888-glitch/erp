import { useEffect, useMemo, useState, type ReactNode } from 'react';
import { BulbOutlined, FileTextOutlined, CheckOutlined, CopyOutlined, DownOutlined, EditOutlined, HistoryOutlined, LeftOutlined, RightOutlined } from '@ant-design/icons';
import { Alert, App, AutoComplete, Button, Drawer, Form, Input, InputNumber, Modal, Radio, Result, Select, Skeleton, type FormInstance } from 'antd';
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
import { FailureAlert, useAction, useSubmit, useCopy } from '../forms';
import { errorText, isKey, localName, useI18n, type Key } from '../i18n';
import { Tasks } from './Tasks';
import { Trace } from './Trace';
import { DateItem } from '../sales/common';
import { grouped, Info, Monogram, Person } from '../ui';
import {
  CasePhotos,
  CustomerSelect,
  localToday,
  OrderSelect,
  Photos,
  ProductSelect,
  QualityStatusTag,
  DueDate,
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

function FeedbackForm({ form, failed, onOrder, assign, children }: { form: FormInstance; failed: boolean; onOrder: (order: OrderOption) => void; assign?: ReactNode; children?: ReactNode }) {
  const { t, locale } = useI18n();
  const defectTypes = useLookups().data?.defectTypes ?? [];
  const customerId = Form.useWatch('customerId', form) as string | undefined;
  const orderId = Form.useWatch('orderId', form) as string | undefined;
  const productId = Form.useWatch('productId', form) as string | undefined;
  const defectTypeId = Form.useWatch('defectTypeId', form) as string | undefined;
  const [more, setMore] = useState(false);
  // “其他”放最后
  const types = defectTypes
    .filter((d) => d.active || d.id === defectTypeId)
    .sort((a, b) => Number(a.code === 'OTHER') - Number(b.code === 'OTHER'))
    .map((d) => ({ value: d.id, label: localName(locale, d) }));
  // 出错的格子可能收起来了,要让人看得到
  const showMore = more || failed;
  return (
    <div className="case-form">
      <section className="form-card">
        <h2>{t('quality.where')}</h2>
        <div className="pair">
          <Form.Item name="orderId" label={t('f.orderId')} className="both" extra={t('quality.orderHint')}>
            <OrderSelect allowClear customerId={customerId} onPick={onOrder} />
          </Form.Item>
          <Form.Item name="customerId" label={t('f.customerId')} className="both" required>
            <CustomerSelect
              onPick={(c) => {
                form.setFieldValue('orderId', null);
                form.setFieldValue('contactName', c.contacts[0] ?? '');
              }}
            />
          </Form.Item>
          <Form.Item name="productId" label={t('f.productId')} className="both">
            <ProductSelect allowClear orderId={orderId} />
          </Form.Item>
          <Form.Item name="quantity" label={t('f.defectQuantity')}>
            <InputNumber stringMode min="0" style={{ width: '100%' }} />
          </Form.Item>
          <Form.Item name="batchNo" label={t('f.batchNo')}>
            <BatchInput customerId={customerId} productId={productId} orderId={orderId} />
          </Form.Item>
          <div className="both">
            <DateItem name="date" label="f.feedbackDate" required />
          </div>
        </div>
      </section>
      <section className="form-card">
        <h2>{t('quality.problem')}</h2>
        <Form.Item name="defectTypeId" label={t('f.defectTypeId')} required>
          {types.length <= 12 ? (
            // 类型不多时全部摆出来,点一下就好
            <Radio.Group className="chips" optionType="button" options={types} />
          ) : (
            <Select placeholder={t('ui.select')} showSearch={{ optionFilterProp: 'label' }} options={types} />
          )}
        </Form.Item>
        <Form.Item name="severity" label={t('f.severity')} required>
          <Radio.Group
            className="chips severities"
            optionType="button"
            options={SEVERITIES.map((s) => ({ value: s, label: t(`quality.severity.${s}`), className: `pick-${s}` }))}
          />
        </Form.Item>
        <div className={children ? 'describe' : undefined}>
          <Form.Item name="description" label={t('f.caseDescription')} required>
            <Input.TextArea autoSize={{ minRows: children ? 6 : 4, maxRows: 12 }} placeholder={t('quality.descriptionHint')} />
          </Form.Item>
          {children && <div>{children}</div>}
        </div>
      </section>
      {assign}
      <section className="form-card">
        <button type="button" className="more-toggle" aria-expanded={showMore} onClick={() => setMore(!showMore)}>
          {showMore ? <DownOutlined /> : <RightOutlined />}
          <b>{t('quality.more')}</b>
          <span className="muted">{t('quality.moreText')}</span>
        </button>
        <div hidden={!showMore}>
          <div className="form-grid">
            <Form.Item name="title" label={t('f.caseTitle')}>
              <Input placeholder={t('quality.titleHint')} maxLength={100} />
            </Form.Item>
            <Form.Item name="contactName" label={t('f.contactName')}>
              <Input />
            </Form.Item>
          </div>
          <Form.Item name="customerRequest" label={t('f.customerRequest')}>
            <Input.TextArea autoSize={{ minRows: 1, maxRows: 6 }} />
          </Form.Item>
          <Form.Item name="sourceText" label={t('f.sourceText')} extra={t('quality.sourceHint')}>
            <Input.TextArea autoSize={{ minRows: 2, maxRows: 10 }} />
          </Form.Item>
        </div>
      </section>
    </div>
  );
}

/** 批次可以自己打,也可以从给这个客户出过的批次里选 */
function BatchInput({ customerId, productId, orderId, ...props }: { id?: string; value?: string; onChange?: (v: string) => void; customerId?: string; productId?: string; orderId?: string }) {
  const query = new URLSearchParams({ customerId: customerId ?? '', productId: productId ?? '', ...(orderId && { orderId }) }).toString();
  const found = useQuery({
    queryKey: ['quality', 'batches', query],
    queryFn: () => api<{ batchNo: string; code: string; shippedOn: string }[]>('GET', `/quality/options/batches?${query}`),
    enabled: Boolean(customerId && productId),
  });
  return (
    <AutoComplete
      {...props}
      popupMatchSelectWidth={300}
      value={props.value ?? ''}
      showSearch={{ filterOption: (typed, o) => String(o?.value).includes(typed.trim().toUpperCase()) }}
      options={customerId && productId ? found.data?.map((b) => ({ value: b.batchNo, label: <span className="num">{b.batchNo} <small className="muted">{`${b.code} · ${b.shippedOn}`}</small></span> })) : []}
    />
  );
}

/** 收起来的几格里有没有标红的 */
const hiddenError = (form: FormInstance) =>
  form.getFieldsError(['title', 'contactName', 'customerRequest', 'sourceText']).some((f) => f.errors.length > 0);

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
  const assign = (
    <section className="form-card">
      <h2>{t('quality.assignCard')}</h2>
      <div className="pair">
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
  );
  return (
    <Drawer
      open
      size={1180}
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
        <FeedbackForm form={form} failed={failure === 'validation' && !busy && hiddenError(form)} onOrder={(order) => void fillFromOrder(form, order)} assign={assign}>
          <div className="field-label">{t('quality.photos')}</div>
          <Photos
            paste
            pending={files}
            hint={files.length ? t('quality.photoLater') : undefined}
            onAdd={(list) => setFiles((all) => [...all, ...list])}
            onRemove={(fileId) => setFiles((all) => all.filter((f) => f.id !== fileId))}
          />
        </FeedbackForm>
      </Form>
    </Drawer>
  );
}
/** 建议期限:7 天后 */
const suggestedDue = () => dayjs().add(7, 'day').format('YYYY-MM-DD');

// ───────────── 打开一张反馈 ─────────────

export function QualityDrawer({ id, around, still, onGo, onClose }: { id: string; around: string[]; still: boolean; onGo: (id: string) => void; onClose: () => void }) {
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
  const [history, setHistory] = useState(false);
  const [assigning, setAssigning] = useState(false);
  const [note, setNote] = useState<'REJECT' | 'REOPEN' | 'VOID' | null>(null);
  const path = `/quality/cases/${id}`;
  const recordKey = ['quality', 'record', id];
  const record = useQuery({ queryKey: recordKey, queryFn: () => api('GET', path) });
  const row = record.data;
  const status = row?.status as QualityStatus | undefined;
  const at = around.indexOf(id);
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
        <Button className="hide-small" onClick={() => discard(dirty, onClose)}>{t('act.close')}</Button>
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
      size={1180}
      className="record-drawer"
      // 换到上一条、下一条时不要再滑一次
      rootClassName={still ? 'still' : undefined}
      title={
        row && (
          <div className="case-title">
            <span>
              {row.title} <SeverityTag severity={row.severity} />
            </span>
            <small className="num">
              {row.code}
              <span className="wide-only">{[row.customerName, row.orderCode].filter(Boolean).map((x) => ` · ${x}`)}</span>
            </small>
          </div>
        )
      }
      extra={
        status && (
          <div className="case-extra">
            {at >= 0 && around.length > 1 && (
              <span className="case-go">
                <Button type="text" icon={<LeftOutlined />} disabled={at === 0} aria-label={t('quality.previous')} title={t('quality.previous')} onClick={() => discard(dirty, () => onGo(around[at - 1]!))} />
                <small className="num">
                  {at + 1} / {around.length}
                </small>
                <Button type="text" icon={<RightOutlined />} disabled={at === around.length - 1} aria-label={t('quality.following')} title={t('quality.following')} onClick={() => discard(dirty, () => onGo(around[at + 1]!))} />
              </span>
            )}
            {!editing && status !== 'VOID' && (
              <Button icon={<FileTextOutlined />} href={`/print/quality-report/${id}`} target="_blank" aria-label={t('qreport.open')}>
                <span className="wide-only">{t('qreport.open')}</span>
              </Button>
            )}
            {!editing && (
              <Button icon={<HistoryOutlined />} type={history ? 'primary' : 'default'} ghost={history} aria-pressed={history} aria-label={t('ui.history')} onClick={() => setHistory(!history)}>
                <span className="wide-only">{t('ui.history')}</span>
              </Button>
            )}
            <QualityStatusTag status={status} />
          </div>
        )
      }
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
            <FeedbackForm form={feedback.form} failed={hiddenError(feedback.form)} onOrder={(order) => void fillFromOrder(feedback.form, order)} />
          </Form>
        </>
      ) : (
        <>
          {history && <History id={id} />}
          {/* 看操作记录时只是藏起来,写到一半的内容不会丢 */}
          <div hidden={history}>
            <section className="flow-card">
              {status !== 'VOID' && <Progress row={row} />}
              <NextStep row={row} mine={row.assigneeId === me.id} canEdit={canEdit} canSolve={canSolve} />
              <Facts row={row} />
            </section>
            <div className="case-layout">
              <div>
                <FeedbackCard row={row} onEdit={canEdit && live && !dirty ? () => setEditing(true) : undefined}>
                  <CasePhotos row={row} stage="FEEDBACK" editable={canEdit && live} paste={!history && canEdit && live && !solving} />
                </FeedbackCard>
                {status !== 'OPEN' && (
                  <SolutionCard row={row} section={solution} editable={solving} onReload={reload(solution)}>
                    <CasePhotos row={row} stage="SOLUTION" editable={solving} paste={!history && solving} />
                  </SolutionCard>
                )}
                {status !== 'OPEN' && <Tasks row={row} editable={(canEdit || canSolve) && status !== 'VOID'} me={me.id} />}
                {(replying || row.customerReply) && (
                  <ReplyCard row={row} section={reply} editable={replying} save={saveReply} onReload={reload(reply)} />
                )}
              </div>
              <aside>
                <Trace row={row} />
                <Notes row={row} canWrite={(canEdit || canSolve) && status !== 'VOID'} />
              </aside>
            </div>
          </div>
        </>
      )}
      {assigning && row && <AssignModal row={row} send={(v) => setStatus('ASSIGN', v)} onClose={() => setAssigning(false)} />}
      {note && row && <NoteModal action={note} name={row.code} send={(text) => setStatus(note, { note: text })} onClose={() => setNote(null)} />}
    </Drawer>
  );
}

/** 走到哪一步,每一步是谁在哪天做的 */
function Progress({ row }: { row: Row }) {
  const { t } = useI18n();
  const last = (action: string): Row | undefined => row.notes.find((n: Row) => n.action === action); // 后端按时间倒序返回
  const current = STEPS.indexOf(row.status);
  const done = [
    { by: row.createdByName, at: row.createdAt },
    { by: row.assigneeName, at: last('ASSIGN')?.createdAt ?? row.createdAt },
    { by: last('SUBMIT')?.createdByName, at: row.submittedAt },
    { by: last('CLOSE')?.createdByName, at: row.closedAt },
  ];
  const names = ['quality.step.created', 'quality.step.assigned', 'quality.step.submitted', 'quality.step.closed'] as const;
  return (
    <ol className="progress">
      {names.map((name, i) => {
        // 做完的写谁做的;被退回时,后面的步骤要重新来
        const finished = i <= current;
        return (
          <li key={name} className={finished ? 'done' : i === current + 1 ? 'next' : ''} aria-current={i === current ? 'step' : undefined}>
            <i aria-hidden>{finished ? <CheckOutlined /> : i + 1}</i>
            <span>
              <b>{t(name)}</b>
              <small>{finished && done[i]!.at ? `${done[i]!.by ?? ''} ${dayjs(done[i]!.at).format('MM-DD')}` : i === current + 1 ? t('quality.step.next') : ''}</small>
            </span>
          </li>
        );
      })}
    </ol>
  );
}

/** 一句话说明轮到谁、该做什么 */
function NextStep({ row, mine, canEdit, canSolve }: { row: Row; mine: boolean; canEdit: boolean; canSolve: boolean }) {
  const { t } = useI18n();
  const status = row.status as QualityStatus;
  if (status === 'VOID') return <div className="next-step off">{t('quality.voidNote', { note: row.statusNote })}</div>;
  if (status === 'CLOSED') {
    const days = Math.max(0, dayjs(row.closedAt).startOf('day').diff(row.date, 'day'));
    return <div className="next-step ok">{t('quality.next.closed', { n: days })}</div>;
  }
  const yours = status === 'OPEN' ? canEdit || canSolve : status === 'PROCESSING' ? mine : canEdit;
  const key: Key =
    status === 'OPEN'
      ? canEdit ? 'quality.next.assign' : canSolve ? 'quality.next.take' : 'quality.next.waitAssign'
      : status === 'PROCESSING'
        ? mine ? 'quality.next.solve' : 'quality.next.waitSolve'
        : canEdit ? 'quality.next.confirm' : 'quality.next.waitConfirm';
  return (
    <div className={`next-step${yours ? ' yours' : ''}`}>
      <div>
        {yours && <b>{t('quality.next.you')}</b>}
        {t(key, { name: row.assigneeName ?? '' })}
        {status === 'PROCESSING' && row.statusNote && <p>{t('quality.returned', { note: row.statusNote })}</p>}
      </div>
      <DueDate row={row} />
    </div>
  );
}

function FeedbackCard({ row, onEdit, children }: { row: Row; onEdit?: () => void; children: ReactNode }) {
  const { t } = useI18n();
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
      <p className="lead">{row.description}</p>
      {row.customerRequest && (
        <Block tone="ask" label={t('f.customerRequest')}>
          {row.customerRequest}
        </Block>
      )}
      {row.sourceText && <blockquote className="quote" aria-label={t('f.sourceText')}>{row.sourceText}</blockquote>}
      {children}
    </section>
  );
}

/** 一段有名称的文字,左边一条颜色 */
const Block = ({ label, tone = '', children }: { label: string; tone?: string; children?: ReactNode }) =>
  children ? (
    <div className={`text-block ${tone}`}>
      <b>{label}</b>
      <p>{children}</p>
    </div>
  ) : null;

/** 这张反馈的基本情况,排成横条 */
function Facts({ row }: { row: Row }) {
  const { t, locale } = useI18n();
  const canOrder = useCan()('order.view');
  return (
    <dl className="facts">
      <Info label={t('f.product')}>
        {row.productCode && (
          <>
            {localName(locale, { nameZh: row.productNameZh, nameEn: row.productNameEn })}
            <small>{[row.productCode, row.productSpec].filter(Boolean).join(' · ')}</small>
          </>
        )}
      </Info>
      <Info label={t('f.customer')}>
        {row.customerName}
        <small>{[row.customerCode, row.contactName].filter(Boolean).join(' · ')}</small>
      </Info>
      <Info label={t('f.defectTypeId')}>{localName(locale, { nameZh: row.defectTypeZh, nameEn: row.defectTypeEn })}</Info>
      <Info label={t('f.defectQuantity')}>{row.quantity && `${grouped(row.quantity)} ${row.unitCode}`}</Info>
      <Info label={t('f.batchNo')}>{row.batchNo}</Info>
      <Info label={t('f.orderId')}>
        {row.orderCode && (canOrder ? <Link to={`/orders?open=${row.orderId}`}>{row.orderCode}</Link> : row.orderCode)}
      </Info>
      <Info label={t('f.assigneeId')}>{row.assigneeName ? <Person name={row.assigneeName} /> : <span className="muted">{t('quality.nobody')}</span>}</Info>
      <Info label={t('f.dueDate')}>{row.dueDate}</Info>
      <Info label={t('f.owner')}>{row.ownerName}</Info>
      <Info label={t('f.feedbackDate')}>{row.date}</Info>
    </dl>
  );
}

function SolutionCard({ row, section, editable, onReload, children }: { row: Row; section: Section; editable: boolean; onReload: () => Promise<void>; children: ReactNode }) {
  const { t } = useI18n();
  const { modal } = App.useApp();
  const { form } = section;
  const similar = useQuery({
    queryKey: ['quality', 'similar', row.id, row.version],
    queryFn: () => api<Row[]>('GET', `/quality/cases/${row.id}/similar`),
    enabled: editable,
  });
  const found = similar.data ?? [];
  const [allSimilar, setAllSimilar] = useState(false);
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
          {found.length > 0 && (
            <div className="similar">
              <div className="similar-head">
                <BulbOutlined />
                <b>{t('quality.similar')}</b>
                <span className="muted">{t('quality.similarText')}</span>
              </div>
              {(allSimilar ? found : found.slice(0, 2)).map((s) => (
                <div className="similar-row" key={s.id}>
                  <div>
                    <Link to={`/quality-cases?open=${s.id}`} target="_blank">
                      {s.title}
                    </Link>
                    <small className="muted">{[s.code, s.customerName].join(' · ')}</small>
                    <p>
                      <span className="muted">{t('f.rootCause')}</span> {s.rootCause}
                    </p>
                    <p>
                      <span className="muted">{t('f.corrective')}</span> {s.corrective}
                    </p>
                  </div>
                  <Button size="small" onClick={() => apply(s)}>
                    {t('quality.use')}
                  </Button>
                </div>
              ))}
              {found.length > 2 && !allSimilar && (
                <Button type="link" size="small" onClick={() => setAllSimilar(true)}>
                  {t('quality.similarMore', { n: found.length - 2 })}
                </Button>
              )}
            </div>
          )}
          <Form form={form} layout="vertical" onValuesChange={section.onValuesChange}>
            {area('rootCause')}
            <Form.Item name="causeType" label={t('f.causeType')} required>
              <Radio.Group className="chips" optionType="button" options={CAUSE_TYPES.map((c) => ({ value: c, label: t(`quality.cause.${c}`) }))} />
            </Form.Item>
            {area('corrective')}
            <div className="pair">
              {area('containment')}
              {area('preventive')}
            </div>
          </Form>
        </>
      ) : row.rootCause || row.corrective || row.containment || row.preventive ? (
        <>
          <Block tone="cause" label={[t('f.rootCause'), row.causeType && t(`quality.cause.${row.causeType}` as Key)].filter(Boolean).join(' · ')}>
            {row.rootCause}
          </Block>
          <Block tone="fix" label={t('f.corrective')}>{row.corrective}</Block>
          <Block label={t('f.containment')}>{row.containment}</Block>
          <Block label={t('f.preventive')}>{row.preventive}</Block>
        </>
      ) : (
        <p className="muted">{t('quality.noSolution')}</p>
      )}
      {children}
    </section>
  );
}

function ReplyCard({ row, section, editable, save, onReload }: { row: Row; section: Section; editable: boolean; save: (v: Row) => Promise<void>; onReload: () => Promise<void> }) {
  const { t, locale } = useI18n();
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
  const copy = useCopy();
  return (
    <section className="form-card">
      <div className="card-head">
        <h2>{t('quality.reply')}</h2>
        <span className="tags">
          {editable && (!text || (row.replyOutdated && !section.dirty)) && row.rootCause && row.corrective && (
            <Button size="small" onClick={draft}>
              {t(text ? 'quality.draftReplyAgain' : 'quality.draftReply')}
            </Button>
          )}
          {text && (
            <Button size="small" icon={<CopyOutlined />} onClick={() => void copy(text)}>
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
      {row.replyOutdated && !section.dirty && <Alert className="reply-check" type="warning" showIcon title={t('quality.replyOutdated')} />}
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
      <h2>{t('quality.notes')}</h2>
      {canWrite && (
        <div className="follow">
          <Input.TextArea
            aria-label={t('quality.notes')}
            placeholder={t('quality.notePlaceholder')}
            autoSize={{ minRows: 1, maxRows: 8 }}
            maxLength={5000}
            value={text}
            onChange={(e) => setText(e.target.value)}
          />
          <Button loading={busy} disabled={!text.trim()} onClick={() => void send()}>
            {t('quality.addNote')}
          </Button>
        </div>
      )}
      <ol className="log">
        {entries.map((n) => {
          const action = ['NOTE', 'ASSIGN', 'CREATE'].includes(n.action) ? `action.${n.action}` : `action.QUALITY_${n.action}`;
          return (
            <li key={n.id}>
              <Monogram text={n.createdByName} round />
              <div>
                <div className="log-head">
                  <b>{n.createdByName}</b>
                  {n.action !== 'NOTE' && <span className={`act act-${action.slice(7)}`}>{isKey(action) ? t(action) : n.action}</span>}
                  <time className="muted num" title={dayjs(n.createdAt).format('YYYY-MM-DD HH:mm')}>
                    {dayjs(n.createdAt).format('MM-DD HH:mm')}
                  </time>
                </div>
                {n.text && <div className="follow-text">{n.text}</div>}
              </div>
            </li>
          );
        })}
      </ol>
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
