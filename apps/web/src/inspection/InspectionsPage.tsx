import { useState } from 'react';
import { DeleteOutlined, PlusOutlined, PrinterOutlined } from '@ant-design/icons';
import { Alert, App, AutoComplete, Button, Col, Drawer, Form, Input, InputNumber, Modal, Radio, Result, Row as GridRow, Select, Skeleton, Table, Tabs } from 'antd';
import { useQuery } from '@tanstack/react-query';
import { Link, useLocation } from 'react-router';
import {
  AQLS, CHECK_RESULTS, INSPECTION_KINDS, INSPECTION_LEVELS, INSPECTION_RESULTS, INSPECTION_STATUSES, inspectionResultSchema, inspectionSchema, samplingPlan, SEVERITIES,
  type Aql, type AuditEntry, type InspectionKind, type InspectionLevel, type InspectionResult, type InspectionStatus, type Severity,
} from '@erp/shared';
import { api, newId, useCan, useLookups, useMe, type Row } from '../api';
import { AuditTable } from '../AuditTable';
import { DateRange } from '../finance/common';
import { FailureAlert, useSubmit } from '../forms';
import { errorText, localName, useI18n } from '../i18n';
import { ListPage, OpenLink } from '../ListPage';
import { Lessons } from '../quality/Lessons';
import { RemoteSelect, type RemoteSelectProps } from '../RemoteSelect';
import { DateItem, localToday } from '../sales/common';
import { SalesFiles } from '../sales/SalesFiles';
import { Quantity, ReasonModal } from '../stock/common';
import { grouped, Info, Person, TitleCell } from '../ui';

const RESULT_TONES: Record<InspectionResult, string> = { PASS: 'on', ACCEPTED: 'done', FAIL: 'wait' };
/** 有结论的写结论,没有的写状态 */
export function InspectionTag({ row }: { row: Row }) {
  const { t } = useI18n();
  if (row.status === 'DONE') return <span className={`status ${RESULT_TONES[row.result as InspectionResult]}`}>{t(`qc.result.${row.result as InspectionResult}`)}</span>;
  return <span className={`status ${row.status === 'VOID' ? 'off' : 'draft'}`}>{t(`qc.status.${row.status as InspectionStatus}`)}</span>;
}
/** 发现了几个,最多允许几个。超过的用红色 */
export const Found = ({ found, allowed }: { found: number; allowed: number }) => (
  <span className={`num nowrap${found > allowed ? ' negative' : ''}`}>
    <b>{found}</b> / {allowed}
  </span>
);

interface Source {
  id: string;
  kind: InspectionKind;
  sourceId: string;
  sourceCode: string;
  supplierName: string;
  productId: string;
  productCode: string;
  nameZh: string;
  nameEn: string;
  spec: string;
  unitCode: string;
  batchNo: string;
  quantity: string;
  here: boolean;
  last: InspectionResult | null;
  active: boolean;
}
const SourceSelect = ({ kind, ...props }: RemoteSelectProps<Source> & { kind: InspectionKind }) => {
  const { t, locale } = useI18n();
  return (
    <RemoteSelect<Source>
      {...props}
      key={kind}
      url={`/inspections/options/sources?kind=${kind}`}
      label={(s) => [s.sourceCode, s.supplierName, `· ${s.productCode} ${localName(locale, s)}`, `· ${grouped(s.quantity)} ${s.unitCode}`, s.batchNo && `· ${s.batchNo}`, !s.here && `(${t('qc.notHere')})`]}
    />
  );
};

/** 验货:来料、生产和出货前 */
export function InspectionsPage() {
  const { t, locale } = useI18n();
  const canEdit = useCan()('inspection.edit');
  const [waiting, setWaiting] = useState(false);
  const pending = useQuery({ queryKey: ['inspections', 'pending'], queryFn: () => api<Source[]>('GET', '/inspections/pending') });
  return (
    <ListPage
      title={t('inspections')}
      name={t('inspections')}
      emptyText={t('qc.empty')}
      url="/inspections"
      search={t('qc.search')}
      newLabel={canEdit ? t('qc.new') : undefined}
      tools={({ change }) => (
        <>
          <Button onClick={() => setWaiting(true)}>{pending.data?.length ? t('qc.pendingCount', { n: pending.data.length }) : t('qc.pending')}</Button>
          {canEdit && (
            <Button type="primary" icon={<PlusOutlined />} onClick={() => change({ open: 'new' }, false)}>
              {t('qc.new')}
            </Button>
          )}
        </>
      )}
      status={{ label: t('sales.notVoid'), options: [...INSPECTION_STATUSES.map((s) => ({ value: s, label: t(`qc.status.${s}`) })), { value: 'all', label: t('ui.all') }] }}
      filters={(tools) => (
        <>
          <Select allowClear aria-label={t('f.type')} placeholder={t('qc.anyKind')} style={{ minWidth: 130 }} value={tools.params.get('kind')} onChange={(kind?: string) => tools.change({ kind: kind ?? null })} options={INSPECTION_KINDS.map((k) => ({ value: k, label: t(`qc.kind.${k}`) }))} />
          <Select allowClear aria-label={t('f.inspectionResult')} placeholder={t('qc.anyResult')} style={{ minWidth: 130 }} value={tools.params.get('result')} onChange={(result?: string) => tools.change({ result: result ?? null })} options={INSPECTION_RESULTS.map((k) => ({ value: k, label: t(`qc.result.${k}`) }))} />
          <DateRange {...tools} />
        </>
      )}
      summary={(d) => {
        const done = INSPECTION_RESULTS.reduce((s, r) => s + d.results[r], 0);
        return (
          done > 0 && (
            <>
              <span>
                {t('qc.passRate')} <b>{`${Math.round((d.results.PASS / done) * 100)}%`}</b>
              </span>
              {INSPECTION_RESULTS.map((r) => (
                <span key={r} className={r === 'FAIL' && d.results[r] > 0 ? 'bad' : undefined}>
                  {t(`qc.result.${r}`)} <b>{d.results[r]}</b>
                </span>
              ))}
              {d.defects.length > 0 && <span>{`${t('qc.topDefects')}：${d.defects.map((x: Row) => `${x.name} ${x.quantity}`).join(t('ui.comma'))}`}</span>}
            </>
          )
        );
      }}
      top={() => waiting && <Waiting rows={pending.data} canEdit={canEdit} onClose={() => setWaiting(false)} />}
      columns={() => [
        {
          title: t('f.product'),
          render: (_, r) => (
            <OpenLink id={r.id}>
              <TitleCell mark title={localName(locale, r as { nameZh: string; nameEn: string })} sub={[r.code, r.productCode, r.batchNo].filter(Boolean).join(' · ')} />
            </OpenLink>
          ),
        },
        { title: t('f.sourceCode'), render: (_, r) => <TitleCell title={r.sourceCode} sub={[t(`qc.kind.${r.kind as InspectionKind}`), r.supplierName].filter(Boolean).join(' · ')} /> },
        { title: t('f.date'), width: 120, render: (_, r) => <span className="num nowrap">{r.date}</span> },
        { title: t('qc.lot'), align: 'right', render: (_, r) => <Quantity value={r.lotQuantity} unit={r.unitCode} /> },
        { title: t('qc.sample'), align: 'right', render: (_, r) => <span className="num">{r.sampleSize}</span> },
        {
          title: t('qc.defects'),
          render: (_, r) => <span className="num nowrap">{SEVERITIES.filter((s) => r[s.toLowerCase()] > 0).map((s) => `${t(`qc.severity.${s}`)} ${r[s.toLowerCase()]}`).join(' · ') || <span className="muted">–</span>}</span>,
        },
        { title: t('f.inspector'), render: (_, r) => <Person name={r.inspector} /> },
        { title: t('f.inspectionResult'), width: 130, render: (_, r) => <InspectionTag row={r} /> },
      ]}
    >
      {(id, { open, close }) => <InspectionDrawer key={id} id={id === 'new' ? null : id} onOpen={open} onClose={close} />}
    </ListPage>
  );
}

/** 等着验的货。点“验货”就带着来源去新建 */
function Waiting({ rows, canEdit, onClose }: { rows?: Source[]; canEdit: boolean; onClose: () => void }) {
  const { t, locale } = useI18n();
  return (
    <Modal open footer={null} width={820} title={t('qc.pending')} onCancel={onClose}>
      <p className="muted">{t('qc.pendingNote')}</p>
      <Table<Source>
        size="small"
        rowKey="id"
        loading={!rows}
        dataSource={rows}
        pagination={{ pageSize: 10, hideOnSinglePage: true }}
        locale={{ emptyText: t('qc.pendingNone') }}
        scroll={{ x: 'max-content' }}
        columns={[
          { title: t('f.product'), render: (_, s) => <TitleCell title={localName(locale, s)} sub={[s.productCode, s.batchNo].filter(Boolean).join(' · ')} /> },
          { title: t('f.sourceCode'), render: (_, s) => <TitleCell title={s.sourceCode} sub={[t(`qc.kind.${s.kind}`), s.supplierName].filter(Boolean).join(' · ')} /> },
          { title: t('qc.lot'), align: 'right', render: (_, s) => <Quantity value={s.quantity} unit={s.unitCode} /> },
          { title: '', render: (_, s) => s.last === 'FAIL' && <span className="code-chip warn">{t('qc.failedBefore')}</span> },
          ...(canEdit
            ? [{
                title: '',
                width: 90,
                render: (_: unknown, s: Source) => (
                  <Link to="/inspections?open=new" state={{ source: s }} onClick={onClose}>
                    {t('qc.inspect')}
                  </Link>
                ),
              }]
            : []),
        ]}
      />
    </Modal>
  );
}

const COMMON = ['quantity', 'look', 'size', 'function', 'label', 'packing', 'barcode', 'drop'] as const;
const USUAL: Record<InspectionKind, readonly (typeof COMMON)[number][]> = { INCOMING: ['quantity', 'look', 'size'], PROCESS: ['look', 'size', 'function'], FINAL: ['quantity', 'look', 'function', 'label', 'packing', 'barcode'] };
const sourceKey = (r: Row) => [r.sourceId, r.productId, r.batchNo].join('|');
const fromSource = (s: Source) => ({ kind: s.kind, source: s.id, sourceId: s.sourceId, productId: s.productId, batchNo: s.batchNo, lotQuantity: s.quantity });

function InspectionDrawer({ id, onOpen, onClose }: { id: string | null; onOpen: (id: string) => void; onClose: () => void }) {
  const { t } = useI18n();
  const { modal } = App.useApp();
  const me = useMe().data!;
  const canEdit = useCan()('inspection.edit');
  const { state } = useLocation() as { state: { source?: Source } | null };
  const [form] = Form.useForm();
  const { submit, busy, failure, clearFailure, clearErrors } = useSubmit(form);
  const [newDocId] = useState(newId);
  const [editing, setEditing] = useState(id === null);
  const [dirty, setDirty] = useState(false);
  const [asking, setAsking] = useState<'finish' | 'void' | null>(null);
  const path = `/inspections/${id}`;
  const record = useQuery({ queryKey: ['inspections', id], queryFn: () => api('GET', path), enabled: id !== null, refetchOnWindowFocus: false, staleTime: 0 });
  const row = record.data;
  const usual = (kind: InspectionKind) => USUAL[kind].map((c) => ({ name: t(`qc.common.${c}`), result: null }));

  const leave = () => {
    setDirty(false);
    setEditing(false);
    clearFailure();
  };
  const save = async (values: Row) => {
    const saved = await submit(inspectionSchema, values, () => (id === null ? api('POST', '/inspections', { ...values, id: newDocId }) : api('PATCH', path, { ...values, version: row!.version })));
    if (!saved) return;
    if (id !== null) return leave();
    setDirty(false);
    onOpen(newDocId);
  };
  const discard = (then: () => void) =>
    dirty
      ? void modal.confirm({ title: t('ui.unsavedTitle'), content: t('ui.unsavedText'), okText: t('act.discard'), cancelText: t('act.continue'), okButtonProps: { danger: true }, onOk: then })
      : then();

  const first: Source | undefined = state?.source;
  const initial =
    id === null
      ? { kind: 'FINAL', date: localToday(), inspector: me.name, level: 'II', aqlMajor: '2.5', aqlMinor: '4.0', ...(first && fromSource(first)), checks: usual(first?.kind ?? 'FINAL'), defects: [] }
      : row && { ...row, source: sourceKey(row) };
  return (
    <Drawer
      open
      size={1040}
      className="record-drawer"
      onClose={() => discard(onClose)}
      mask={{ closable: !dirty }}
      title={row ? `${row.code} ${row.nameZh}` : t('qc.new')}
      extra={row && <InspectionTag row={row} />}
      footer={
        (id === null || row) && (
          <div className="drawer-foot">
            <div className="first">
              {row && row.status !== 'VOID' && canEdit && !editing && (
                <Button danger onClick={() => setAsking('void')}>
                  {t('act.void')}
                </Button>
              )}
            </div>
            <Button onClick={() => discard(editing && id !== null ? leave : onClose)}>{t(editing ? 'act.cancel' : 'act.close')}</Button>
            {row?.status === 'DONE' && (
              <Button icon={<PrinterOutlined />} href={`/print/inspections/${id}`} target="_blank">
                {t('qc.print')}
              </Button>
            )}
            {row?.status === 'DRAFT' && canEdit && !editing && (
              <>
                <Button onClick={() => setEditing(true)}>{t('act.edit')}</Button>
                <Button type="primary" onClick={() => setAsking('finish')}>
                  {t('qc.finish')}
                </Button>
              </>
            )}
            {editing && (
              <Button type="primary" loading={busy} onClick={() => form.submit()}>
                {t('act.save')}
              </Button>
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
        <>
          <FailureAlert
            code={failure}
            onReload={() => {
              leave();
              void record.refetch();
            }}
          />
          <Form
            form={form}
            layout="vertical"
            initialValues={initial}
            onFinish={save}
            onValuesChange={(changed: Row) => {
              setDirty(true);
              clearErrors(changed);
            }}
          >
            <Fields known={first} onKind={(kind) => id === null && form.setFieldsValue({ checks: usual(kind) })} />
          </Form>
        </>
      ) : (
        <Tabs
          items={[
            { key: 'details', label: t('sales.content'), children: <InspectionView row={row!} /> },
            { key: 'files', label: t('quality.photos'), children: <SalesFiles kind="inspections" row={row!} canEdit={canEdit} /> },
            { key: 'history', label: t('ui.history'), children: <History id={id!} /> },
          ]}
        />
      )}
      {asking === 'finish' && <FinishModal row={row!} onClose={() => setAsking(null)} />}
      {asking === 'void' && (
        <ReasonModal title={t('sales.voidTitle', { name: row!.code })} text={t('qc.voidText')} okText={t('act.void')} onClose={() => setAsking(null)} send={(v) => api('POST', `${path}/void`, { version: row!.version, reason: v.reason })} />
      )}
    </Drawer>
  );
}

function Fields({ known, onKind }: { known?: Source; onKind: (kind: InspectionKind) => void }) {
  const { t, locale } = useI18n();
  const form = Form.useFormInstance();
  const kind: InspectionKind = Form.useWatch('kind') ?? 'FINAL';
  const productId: string | undefined = Form.useWatch('productId');
  const [lot, level, major, minor]: [string | undefined, InspectionLevel, Aql, Aql] = [Form.useWatch('lotQuantity'), Form.useWatch('level'), Form.useWatch('aqlMajor'), Form.useWatch('aqlMinor')];
  const plan = Number(lot) > 0 && level && major && minor ? samplingPlan(Number(lot), level, major, minor) : null;
  const types = (useLookups().data?.defectTypes ?? []).filter((d) => d.active).map((d) => localName(locale, d));
  const names = COMMON.map((c) => ({ value: t(`qc.common.${c}`) }));
  return (
    <>
      <section className="form-card">
        <h2>{t('sec.basic')}</h2>
        {['sourceId', 'productId', 'batchNo'].map((name) => (
          <Form.Item key={name} name={name} hidden noStyle>
            <Input />
          </Form.Item>
        ))}
        <Form.Item name="kind" label={t('f.type')} required>
          <Radio.Group
            optionType="button"
            options={INSPECTION_KINDS.map((k) => ({ value: k, label: t(`qc.kind.${k}`) }))}
            onChange={(e) => {
              form.setFieldsValue({ source: undefined, sourceId: undefined, productId: undefined, batchNo: undefined, lotQuantity: undefined });
              onKind(e.target.value);
            }}
          />
        </Form.Item>
        <GridRow gutter={16}>
          <Col xs={24} md={16}>
            {/* 后端按 sourceId 检查,错误标在这一格 */}
            <Form.Item noStyle dependencies={['sourceId']}>
              {() => (
                <Form.Item name="source" label={t('qc.source')} required extra={t('qc.sourceHint')} validateStatus={form.getFieldError('sourceId').length ? 'error' : undefined} help={form.getFieldError('sourceId')[0]}>
                  <SourceSelect kind={kind} known={known && { [known.id]: known }} onPick={(s) => form.setFieldsValue(fromSource(s))} />
                </Form.Item>
              )}
            </Form.Item>
          </Col>
          <Col xs={24} md={8}>
            <Form.Item name="lotQuantity" label={t('qc.lot')} required>
              <InputNumber stringMode controls={false} min="0" style={{ width: '100%' }} />
            </Form.Item>
          </Col>
          <Col xs={12} md={8}>
            <DateItem name="date" label="f.date" required />
          </Col>
          <Col xs={12} md={8}>
            <Form.Item name="inspector" label={t('f.inspector')} required>
              <Input maxLength={100} />
            </Form.Item>
          </Col>
          <Col xs={24} md={8}>
            <Form.Item name="place" label={t('f.place')}>
              <Input maxLength={200} />
            </Form.Item>
          </Col>
        </GridRow>
      </section>
      <section className="form-card">
        <h2>{t('qc.sampling')}</h2>
        <GridRow gutter={16}>
          <Col xs={24} md={8}>
            <Form.Item name="level" label={t('qc.level')}>
              <Select options={INSPECTION_LEVELS.map((l) => ({ value: l, label: t(`qc.level.${l}`) }))} />
            </Form.Item>
          </Col>
          {(['aqlMajor', 'aqlMinor'] as const).map((name) => (
            <Col xs={12} md={8} key={name}>
              <Form.Item name={name} label={t(`qc.${name}`)}>
                <Select disabled={level === 'FULL'} options={AQLS.map((a) => ({ value: a, label: a }))} />
              </Form.Item>
            </Col>
          ))}
        </GridRow>
        <Alert type="info" showIcon title={plan ? t('qc.plan', { n: grouped(String(plan.sampleSize)), major: plan.major, minor: plan.minor }) : t('qc.planNeed')} description={t('qc.planHint')} />
      </section>
      <section className="form-card">
        <h2>{t('qc.checks')}</h2>
        <Form.List name="checks">
          {(rows, { add, remove }) => (
            <>
              {rows.map((r) => (
                <div className="qc-row" key={r.key}>
                  <Form.Item name={[r.name, 'name']}>
                    <AutoComplete aria-label={t('qc.checkName')} placeholder={t('qc.checkName')} options={names} />
                  </Form.Item>
                  <Form.Item name={[r.name, 'result']}>
                    <Radio.Group optionType="button" options={CHECK_RESULTS.map((c) => ({ value: c, label: t(`qc.check.${c}`) }))} />
                  </Form.Item>
                  <Form.Item name={[r.name, 'note']}>
                    <Input aria-label={t('f.note')} placeholder={t('f.note')} maxLength={500} />
                  </Form.Item>
                  <Button type="text" icon={<DeleteOutlined />} aria-label={t('act.remove')} title={t('act.remove')} onClick={() => remove(r.name)} />
                </div>
              ))}
              <Button icon={<PlusOutlined />} onClick={() => add({ result: null })}>
                {t('qc.addCheck')}
              </Button>
            </>
          )}
        </Form.List>
      </section>
      <Lessons productId={productId} />
      <section className="form-card">
        <h2>{t('qc.defects')}</h2>
        <Form.List name="defects">
          {(rows, { add, remove }) => (
            <>
              {rows.map((r) => (
                <div className="qc-row defect" key={r.key}>
                  <Form.Item name={[r.name, 'name']}>
                    <AutoComplete aria-label={t('qc.defectName')} placeholder={t('qc.defectName')} options={types.map((value) => ({ value }))} showSearch={{ filterOption: (q, o) => o!.value.toLowerCase().includes(q.toLowerCase()) }} />
                  </Form.Item>
                  <Form.Item name={[r.name, 'severity']}>
                    <Radio.Group optionType="button" options={SEVERITIES.map((s) => ({ value: s, label: t(`qc.severity.${s}`) }))} />
                  </Form.Item>
                  <Form.Item name={[r.name, 'quantity']}>
                    <InputNumber aria-label={t('qc.defectCount')} placeholder={t('qc.defectCount')} min={1} precision={0} />
                  </Form.Item>
                  <Form.Item name={[r.name, 'note']}>
                    <Input aria-label={t('f.note')} placeholder={t('f.note')} maxLength={500} />
                  </Form.Item>
                  <Button type="text" icon={<DeleteOutlined />} aria-label={t('act.remove')} title={t('act.remove')} onClick={() => remove(r.name)} />
                </div>
              ))}
              <Button icon={<PlusOutlined />} onClick={() => add({ severity: 'MAJOR', quantity: 1 })}>
                {t('qc.addDefect')}
              </Button>
            </>
          )}
        </Form.List>
        <Form.Item name="remark" label={t('f.remark')} style={{ marginTop: 18 }}>
          <Input.TextArea autoSize={{ minRows: 1, maxRows: 6 }} maxLength={2000} />
        </Form.Item>
      </section>
    </>
  );
}

function InspectionView({ row }: { row: Row }) {
  const { t, locale } = useI18n();
  const allowed: Record<Severity, number> = { CRITICAL: 0, MAJOR: row.acceptMajor, MINOR: row.acceptMinor };
  return (
    <>
      {row.status === 'VOID' && <Alert type="info" showIcon style={{ marginBottom: 16 }} title={t('sales.voidNote', { note: row.voidReason })} />}
      {row.status === 'DONE' && (
        <Alert type={row.result === 'PASS' ? 'success' : row.result === 'FAIL' ? 'error' : 'warning'} showIcon style={{ marginBottom: 16 }} title={[t(`qc.result.${row.result as InspectionResult}`), row.conclusion].filter(Boolean).join('：')} description={t('qc.doneBy', { name: row.doneByName })} />
      )}
      <section className="form-card">
        <h2>{t('sec.basic')}</h2>
        <dl className="infos">
          <Info label={t('f.product')}>{`${row.productCode} ${localName(locale, row as { nameZh: string; nameEn: string })}`}</Info>
          <Info label={t('f.spec')}>{row.spec}</Info>
          <Info label={t('f.sourceCode')}>{`${row.sourceCode}（${t(`qc.kind.${row.kind as InspectionKind}`)}）`}</Info>
          <Info label={t('f.supplier')}>{row.supplierName}</Info>
          <Info label={t('f.batchNo')}>{row.batchNo}</Info>
          <Info label={t('qc.lot')}>
            <Quantity value={row.lotQuantity} unit={row.unitCode} />
          </Info>
          <Info label={t('f.date')}>{row.date}</Info>
          <Info label={t('f.inspector')}>{row.inspector}</Info>
          <Info label={t('f.place')}>{row.place}</Info>
          <Info label={t('qc.sampling')} wide>
            {row.level === 'FULL' ? t('qc.level.FULL') : `${t('qc.level')} ${row.level}，AQL ${row.aqlMajor} / ${row.aqlMinor}。${t('qc.plan', { n: grouped(String(row.sampleSize)), major: row.acceptMajor, minor: row.acceptMinor })}`}
          </Info>
          <Info label={t('f.remark')} wide>
            {row.remark}
          </Info>
        </dl>
      </section>
      {row.status === 'DRAFT' && <Lessons productId={row.productId} />}
      <section className="form-card">
        <h2>{t('qc.defects')}</h2>
        <dl className="infos tight">
          {SEVERITIES.map((s) => (
            <Info key={s} label={t(`qc.severity.${s}`)}>
              <Found found={row[s.toLowerCase()]} allowed={allowed[s]} />
            </Info>
          ))}
        </dl>
        {row.defects.length === 0 ? (
          <p className="muted">{t('qc.noDefects')}</p>
        ) : (
          <Table<Row>
            size="small"
            rowKey={(d) => row.defects.indexOf(d)}
            className="read-table"
            pagination={false}
            dataSource={row.defects}
            columns={[
              { title: t('qc.defectName'), render: (_, d) => <b>{d.name}</b> },
              { title: t('f.severity'), render: (_, d) => <span className={`code-chip severity-${d.severity}`}>{t(`qc.severity.${d.severity as Severity}`)}</span> },
              { title: t('qc.defectCount'), align: 'right', render: (_, d) => <span className="num">{d.quantity}</span> },
              { title: t('f.note'), dataIndex: 'note' },
            ]}
          />
        )}
      </section>
      {row.checks.length > 0 && (
        <section className="form-card">
          <h2>{t('qc.checks')}</h2>
          <Table<Row>
            size="small"
            rowKey={(c) => row.checks.indexOf(c)}
            className="read-table"
            pagination={false}
            dataSource={row.checks}
            columns={[
              { title: t('qc.checkName'), render: (_, c) => <b>{c.name}</b> },
              { title: t('f.result'), render: (_, c) => <span className={c.result === 'NG' ? 'negative' : c.result === 'OK' ? undefined : 'muted'}>{t(`qc.check.${(c.result ?? 'none') as 'OK'}`)}</span> },
              { title: t('f.note'), dataIndex: 'note' },
            ]}
          />
        </section>
      )}
    </>
  );
}

function FinishModal({ row, onClose }: { row: Row; onClose: () => void }) {
  const { t } = useI18n();
  const canAccept = useCan()('inspection.accept');
  const [form] = Form.useForm();
  const { submit, busy, failure, clearErrors } = useSubmit(form);
  const result: InspectionResult = Form.useWatch('result', form) ?? row.suggested;
  return (
    <Modal open title={t('qc.finishTitle', { name: row.code })} okText={t('act.save')} okButtonProps={{ loading: busy, danger: result === 'FAIL' }} onOk={() => form.submit()} onCancel={onClose}>
      <FailureAlert code={failure === 'validation' ? null : failure} />
      <p>{t(`qc.suggest.${row.suggested as 'PASS' | 'FAIL'}`)}</p>
      <Form
        form={form}
        layout="vertical"
        initialValues={{ result: row.suggested }}
        onValuesChange={clearErrors}
        onFinish={async (v: Row) => {
          if (await submit(inspectionResultSchema, v, () => api('POST', `/inspections/${row.id}/finish`, { ...v, version: row.version }))) onClose();
        }}
      >
        <Form.Item name="result" label={t('f.inspectionResult')}>
          <Radio.Group optionType="button" options={INSPECTION_RESULTS.map((r) => ({ value: r, label: t(`qc.result.${r}`), disabled: (r === 'PASS' && row.suggested !== 'PASS') || (r === 'ACCEPTED' && !canAccept) }))} />
        </Form.Item>
        <Form.Item name="conclusion" label={t('qc.conclusion')} required={result !== 'PASS'}>
          <Input.TextArea autoSize={{ minRows: 2, maxRows: 6 }} maxLength={1000} />
        </Form.Item>
      </Form>
      <p className="muted">{row.kind === 'FINAL' ? t('qc.finishFinal') : row.batchNo && t('qc.finishBatch', { batch: row.batchNo })}</p>
    </Modal>
  );
}

function History({ id }: { id: string }) {
  const history = useQuery({ queryKey: ['inspections', id, 'history'], queryFn: () => api<AuditEntry[]>('GET', `/inspections/${id}/history`) });
  return (
    <div className="panel">
      <AuditTable entries={history.data} loading={history.isPending} single />
    </div>
  );
}

/** 采购单、生产单和发货单里的“验货”页签 */
export function SourceInspections({ kind, id }: { kind: InspectionKind; id: string }) {
  const { t, locale } = useI18n();
  const can = useCan();
  const list = useQuery({ queryKey: ['inspections', 'of', kind, id], queryFn: () => api<Row[]>('GET', `/inspections/of/${kind}/${id}`) });
  return (
    <div className="panel">
      <Table<Row>
        size="small"
        rowKey="id"
        pagination={false}
        loading={list.isPending}
        dataSource={list.data}
        locale={{ emptyText: t('qc.none') }}
        scroll={{ x: 'max-content' }}
        columns={[
          { title: t('f.code'), render: (_, r) => (can('inspection.view') ? <Link to={`/inspections?open=${r.id}`}>{r.code}</Link> : r.code) },
          { title: t('f.date'), render: (_, r) => <span className="num nowrap">{r.date}</span> },
          { title: t('f.product'), render: (_, r) => <TitleCell title={localName(locale, r as { nameZh: string; nameEn: string })} sub={[r.productCode, r.batchNo].filter(Boolean).join(' · ')} /> },
          { title: t('qc.sample'), align: 'right', render: (_, r) => <span className="num">{r.sampleSize}</span> },
          { title: t('f.inspectionResult'), render: (_, r) => <InspectionTag row={r} /> },
          { title: t('qc.conclusion'), dataIndex: 'conclusion' },
        ]}
      />
    </div>
  );
}
