import { useEffect, useState } from 'react';
import { PrinterOutlined } from '@ant-design/icons';
import { Alert, App, Button, Drawer, Form, Input, Modal, Radio, Result, Segmented, Skeleton, Table, Tabs } from 'antd';
import { useQuery } from '@tanstack/react-query';
import dayjs from 'dayjs';
import { Link, useLocation, useNavigate } from 'react-router';
import { compareDecimal, salesSchema, text, type AuditEntry, type BomProduct, type SalesAction, type SalesKind } from '@erp/shared';
import { api, newId, useCan, useMe, type Row } from '../api';
import { OrderCredits } from '../customs/CreditsPage';
import { AuditTable, Changes } from '../AuditTable';
import { FailureAlert, useAction, useSubmit } from '../forms';
import { errorText, useI18n, type Key } from '../i18n';
import { OrderProgress } from '../stock/OrderProgress';
import { grouped } from '../ui';
import { EmailModal } from './EmailModal';
import { CreditLine, daysBetween, localToday, OverdueLine, Reasons, SalesStatusTag } from './common';
import { LossModal } from './LossModal';
import { Receipts } from './Receipts';
import { OrderTasks } from './OrderTasks';
import { SalesFiles } from './SalesFiles';
import { SalesForm } from './SalesForm';
import { MarginLine, PackingLine, SalesView } from './SalesView';

const changeSchema = salesSchema.extend({ reason: text(500) });
/** 要写原因的操作 */
interface NoteRequest {
  action: SalesAction;
  title: string;
  text?: string;
  extra?: React.ReactNode;
  required: boolean;
}

/** 从别的页面带内容来新建,例如客户满意的样品 */
export interface SalesStart {
  customerId: string;
  products: BomProduct[];
  internalNote?: string;
}

export function SalesDrawer({
  kind,
  id,
  tab,
  canEdit,
  onOpen,
  onClose,
}: {
  kind: SalesKind;
  id: string | null;
  /** 一打开就显示哪一页,例如从收款页面点进来 */
  tab?: string;
  canEdit: boolean;
  onOpen: (id: string) => void;
  onClose: () => void;
}) {
  const { t } = useI18n();
  const { modal } = App.useApp();
  const navigate = useNavigate();
  const can = useCan();
  const { company } = useMe().data!;
  const canApprove = can('sales.approve');
  const canComplete = kind === 'orders' && (can('order.complete') || canApprove);
  const [form] = Form.useForm();
  const [dirty, setDirty] = useState(false);
  const [changing, setChanging] = useState(false);
  const [losing, setLosing] = useState(false);
  const [writing, setWriting] = useState(false);
  const [note, setNote] = useState<NoteRequest | null>(null);
  const [showing, setShowing] = useState<'now' | 'after'>('after');
  const [newDocId] = useState(newId);
  const [orderId] = useState(newId);
  const [copyId] = useState(newId);
  const [changeId, setChangeId] = useState(newId);
  const { state } = useLocation() as { state: { start?: SalesStart } | null };
  const start = id === null ? state?.start : undefined;
  const [known, setKnown] = useState<Record<string, BomProduct>>(() => Object.fromEntries((start?.products ?? []).map((p) => [p.id, p])));
  const { submit, busy, failure, clearFailure, clearErrors } = useSubmit(form);
  const act = useAction();
  const path = `/sales/${kind}/${id}`;

  const record = useQuery({
    queryKey: ['sales', kind, 'record', id],
    queryFn: () => api('GET', path),
    enabled: id !== null,
    // 正在编辑时不自动更新,否则版本号会悄悄变新,覆盖别人的修改
    refetchOnWindowFocus: false,
    staleTime: 0,
  });
  const row = record.data;
  const pending: Row | undefined = row?.changes.find((c: Row) => c.status === 'PENDING');
  const editing = canEdit && (id === null || row?.status === 'DRAFT' || changing);

  const [loaded, setLoaded] = useState<Row | null>(null);
  useEffect(() => {
    if (!editing || !row || dirty || row === loaded) return;
    const products = row.lines.map((l: Row) => [l.productId, { ...l, id: l.productId, code: l.productCode, active: true }]);
    setKnown((k) => ({ ...k, ...Object.fromEntries(products) }));
    form.resetFields();
    form.setFieldsValue(row);
    setLoaded(row);
  }, [editing, row, dirty, loaded, form]);

  const leaveEditing = () => {
    setDirty(false);
    setLoaded(null);
    setChanging(false);
    clearFailure();
  };
  const reload = async () => {
    leaveEditing();
    await record.refetch();
  };

  const save = async (values: Row) => {
    if (changing) {
      const done = await submit(changeSchema, values, () =>
        api('POST', `${path}/change`, { ...values, id: changeId, version: loaded!.version }),
      );
      if (done) {
        leaveEditing();
        setChangeId(newId());
      }
      return;
    }
    const saved = await submit(salesSchema, values, () =>
      id === null
        ? api('POST', `/sales/${kind}`, { ...values, id: newDocId })
        : api('PATCH', path, { ...values, version: loaded!.version }),
    );
    if (!saved) return;
    setDirty(false);
    if (id === null) onOpen(newDocId);
  };

  const discard = (then: () => void) => {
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
  const cancel = () => discard(changing ? leaveEditing : onClose);

  const setStatus = (action: SalesAction, noteText?: string) =>
    api('POST', `${path}/status`, { version: row!.version, action, note: noteText });
  const confirm = (action: SalesAction, name: 'submit' | 'approve' | 'withdraw' | 'complete' | 'reopen') =>
    modal.confirm({
      title: t(`sales.${name}Title` as Key, { name: row!.code }),
      content: (
        <>
          <p>{t(`sales.${name}Text` as Key)}</p>
          {action === 'SUBMIT' && <SameRef rows={row!.sameRef} />}
          {action === 'COMPLETE' && <OpenWork work={row!.openWork} action={action} />}
          {action === 'COMPLETE' && <Unpaid id={row!.id} />}
        </>
      ),
      okText: t(`sales.${name}` as Key),
      // 提交时没填好的格子要标红,所以走表单的提交流程
      onOk: () => (action === 'SUBMIT' ? submit(null, {}, () => setStatus(action)) : act(() => setStatus(action))),
    });
  const copy = () =>
    modal.confirm({
      title: t('sales.copyTitle', { name: row!.code }),
      content: t('sales.copyText'),
      okText: t('sales.copy'),
      onOk: async () => {
        if (await act(() => api('POST', `${path}/copy`, { id: copyId, date: localToday() }))) onOpen(copyId);
      },
    });
  const convert = () => {
    const orders: Row[] = row!.orders.filter((o: Row) => o.status !== 'VOID');
    const left = row!.lines.some((l: Row) => compareDecimal(l.quantity, row!.ordered?.[l.id] ?? '0') > 0);
    let mode = left ? 'rest' : 'all';
    modal.confirm({
      title: t('sales.convertTitle', { name: row!.code }),
      content: orders.length ? (
        <>
          <p>{t('sales.convertAgain', { n: orders.length, codes: orders.map((o) => o.code).join(', ') })}</p>
          <Radio.Group
            defaultValue={mode}
            onChange={(e) => (mode = e.target.value)}
            vertical
            options={[
              { value: 'rest', label: t(left ? 'sales.convertRest' : 'sales.convertNoRest'), disabled: !left },
              { value: 'all', label: t('sales.convertAll') },
            ]}
          />
        </>
      ) : (
        t('sales.convertText')
      ),
      okText: t('sales.convert'),
      onOk: async () => {
        if (await act(() => api('POST', `${path}/order`, { id: orderId, date: localToday(), mode }))) {
          void navigate(`/orders?open=${orderId}`);
        }
      },
    });
  };

  const notices = row && !editing && (
    <>
      <SameRef rows={row.sameRef} />
      {row.rateDrop && (
        <Alert type="warning" showIcon style={{ marginBottom: 16 }} title={t('rateDrop.text', { ...row.rateDrop, rate: grouped(row.rateDrop.rate), less: grouped(row.rateDrop.less), base: row.baseCurrencyCode })} />
      )}
      {row.status === 'PENDING' && (
        <Alert type="warning" showIcon style={{ marginBottom: 16 }} title={t('sales.pendingInfo')} description={<><Reasons reasons={row.approvalReasons} /><CreditLine credit={row.credit} /><OverdueLine overdue={row.overdue} /></>} />
      )}
      {row.status === 'VOID' && row.statusNote && (
        <Alert type="info" showIcon style={{ marginBottom: 16 }} title={t('sales.voidNote', { note: row.statusNote })} />
      )}
      {row.loss && (
        <Alert
          type="info"
          showIcon
          style={{ marginBottom: 16 }}
          title={t('loss.info', { reason: t(`loss.${row.loss.reason}` as Key), name: row.loss.name })}
          description={row.loss.note}
          action={
            canEdit && (
              <Button size="small" onClick={() => act(() => api('POST', `/quotation-loss/${id}/undo`))}>
                {t('loss.undo')}
              </Button>
            )
          }
        />
      )}
      {pending && (
        <>
          <Alert
            type="warning"
            showIcon
            style={{ marginBottom: 16 }}
            title={t('sales.pendingChange')}
            description={
              <>
                <div>{t('sales.changeReason', { reason: pending.reason, name: pending.createdByName })}</div>
                <Reasons reasons={pending.approvalReasons} />
                <CreditLine credit={row.credit} />
                <OverdueLine overdue={row.overdue} />
                <PendingDiff kind={kind} id={id!} />
              </>
            }
          />
          <Segmented
            style={{ marginBottom: 16 }}
            value={showing}
            onChange={setShowing}
            options={[
              { value: 'after', label: t('sales.after') },
              { value: 'now', label: t('sales.now') },
            ]}
          />
        </>
      )}
      <Related kind={kind} row={row} />
      <MarginLine
        margin={pending && showing === 'after' ? pending.margin : row.margin}
        base={row.baseCurrencyCode}
      />
      {!(pending && showing === 'after') && <PackingLine packing={row.packing} lines={row.lines.length} link={`/container-loading?from=${kind}&id=${row.id}`} />}
    </>
  );

  const details = editing ? (
    <>
      <FailureAlert code={failure} onReload={() => void reload()} />
      {!dirty && <SameRef rows={row?.sameRef} />}
      {row?.status === 'DRAFT' && row.statusNote && (
        <Alert type="warning" showIcon style={{ marginBottom: 16 }} title={t('sales.returned', { note: row.statusNote })} />
      )}
      <Form
        form={form}
        layout="vertical"
        initialValues={
          id === null
            ? {
                date: localToday(),
                customerId: start?.customerId,
                internalNote: start?.internalNote,
                discount: '0',
                tolerancePercent: '0',
                lines: start?.products.length ? start.products.map((p) => ({ id: newId(), productId: p.id })) : [{ id: newId() }],
                charges: [],
                remark: company[kind === 'orders' ? 'orderRemark' : 'quotationRemark'],
              }
            : undefined
        }
        onFinish={save}
        onValuesChange={(changed: Row) => {
          setDirty(true);
          clearErrors(changed);
        }}
      >
        {changing && (
          <section className="form-card">
            <h2>{t('sales.change')}</h2>
            <Form.Item name="reason" label={t('f.changeReason')} required extra={t('sales.changing')}>
              <Input />
            </Form.Item>
          </section>
        )}
        <SalesForm
          kind={kind}
          fixed={changing}
          prefilled={Boolean(start)}
          doc={row}
          known={known}
          onKnown={(p) => setKnown((k) => ({ ...k, [p.id]: p }))}
          onTouched={(changed) => {
            setDirty(true);
            if (changed) clearErrors(changed);
          }}
        />
      </Form>
      {row && !dirty && !changing && <PackingLine packing={row.packing} lines={row.lines.length} link={`/container-loading?from=${kind}&id=${row.id}`} />}
      {row?.status === 'DRAFT' && !dirty && <MarginLine margin={row.margin} base={row.baseCurrencyCode} />}
    </>
  ) : (
    row && (
      <>
        {notices}
        <SalesView kind={kind} doc={pending && showing === 'after' ? pending.content : row} ordered={row.ordered} />
        {kind === 'orders' && can('customs.view') && <OrderCredits orderId={row.id} />}
      </>
    )
  );

  const waiting = row && (row.status === 'PENDING' || pending);
  const first = row && !dirty && !changing && !waiting && (
    <>
      {canEdit && ['DRAFT', 'EFFECTIVE'].includes(row.status) && (
        <Button
          danger
          onClick={() =>
            setNote({
              action: 'VOID',
              title: t('sales.voidTitle', { name: row.code }),
              text: t('sales.voidText'),
              extra: <OpenWork work={row.openWork} action="VOID" />,
              required: row.status === 'EFFECTIVE',
            })
          }
        >
          {t('act.void')}
        </Button>
      )}
      {canComplete && row.status === 'EFFECTIVE' && (
        <Button onClick={() => confirm('COMPLETE', 'complete')}>{t('sales.complete')}</Button>
      )}
      {canEdit && kind === 'quotations' && row.status === 'EFFECTIVE' && !row.loss && !row.orders.some((o: Row) => o.status !== 'VOID') && (
        <Button onClick={() => setLosing(true)}>{t('loss.mark')}</Button>
      )}
      {canEdit && <Button onClick={copy}>{t('sales.copy')}</Button>}
      {canEdit && ['EFFECTIVE', 'DONE'].includes(row.status) && <Button onClick={() => setWriting(true)}>{t('email.title')}</Button>}
      {(canComplete || canEdit) && row.status === 'DONE' && <Button onClick={() => confirm('REOPEN', 'reopen')}>{t('sales.reopen')}</Button>}
    </>
  );
  const main = (
    <>
      <Button onClick={cancel}>{t(editing ? 'act.cancel' : 'act.close')}</Button>
      {row && !changing && ['EFFECTIVE', 'DONE'].includes(row.status) && (
        <Button icon={<PrinterOutlined />} href={`/print/${kind}/${id}`} target="_blank">
          {t('sales.print')}
        </Button>
      )}
      {kind === 'orders' && row && !changing && ['EFFECTIVE', 'DONE'].includes(row.status) && can('quality.edit') && (
        <Button onClick={() => void navigate(`/quality-cases?open=new&orderId=${id}`)}>{t('quality.fromOrder')}</Button>
      )}
      {waiting && canEdit && <Button onClick={() => confirm('WITHDRAW', 'withdraw')}>{t('sales.withdraw')}</Button>}
      {waiting && canApprove && (
        <>
          <Button
            danger
            onClick={() => setNote({ action: 'REJECT', title: t('sales.rejectTitle', { name: row.code }), required: true })}
          >
            {t('sales.reject')}
          </Button>
          <Button type="primary" onClick={() => confirm('APPROVE', 'approve')}>
            {t('sales.approve')}
          </Button>
        </>
      )}
      {row?.status === 'EFFECTIVE' && !pending && canEdit && !changing && (
        <Button
          type={kind === 'orders' ? 'primary' : 'default'}
          onClick={() => {
            setLoaded(null);
            setChanging(true);
          }}
        >
          {t('sales.change')}
        </Button>
      )}
      {kind === 'quotations' && row?.status === 'EFFECTIVE' && !row.loss && !pending && !changing && can('order.edit') && (
        <Button type="primary" onClick={convert}>
          {t('sales.convert')}
        </Button>
      )}
      {editing && (
        <Button type={row && !dirty && !changing ? 'default' : 'primary'} loading={busy} onClick={() => form.submit()}>
          {t(changing ? 'sales.submitChange' : 'act.save')}
        </Button>
      )}
      {row?.status === 'DRAFT' && editing && !dirty && (
        <Button type="primary" onClick={() => confirm('SUBMIT', 'submit')}>
          {t('sales.submit')}
        </Button>
      )}
    </>
  );

  return (
    <Drawer
      open
      size={1120}
      className="record-drawer"
      onClose={() => discard(onClose)}
      mask={{ closable: !dirty }}
      title={row ? `${row.code}${row.revision > 1 ? ` V${row.revision}` : ''} ${row.customerName}` : t(`sales.new.${kind}`)}
      extra={row && <SalesStatusTag status={row.status} />}
      footer={
        (id === null || row) && (
          <div className="drawer-foot">
            <div className="first">{first}</div>
            {main}
          </div>
        )
      }
    >
      {record.error ? (
        <Result status="warning" title={errorText(t, record.error.message)} />
      ) : id !== null && !row ? (
        <Skeleton active />
      ) : id === null || changing ? (
        details
      ) : (
        <Tabs
          defaultActiveKey={tab}
          items={[
            { key: 'details', label: t('sales.content'), children: details, forceRender: true },
            ...(kind === 'orders' && ['EFFECTIVE', 'DONE'].includes(row!.status)
              ? [{ key: 'progress', label: t('stock.orderTab'), children: <OrderProgress id={id} canReserve={canEdit} /> }]
              : []),
            ...(kind === 'orders' && ['EFFECTIVE', 'DONE'].includes(row!.status) ? [{ key: 'tasks', label: t('task.tab'), children: <OrderTasks order={row!} /> }] : []),
            ...(row!.changes.length
              ? [{ key: 'versions', label: t('sales.versions'), children: <Versions kind={kind} row={row!} /> }]
              : []),
            ...(kind === 'orders' && ['EFFECTIVE', 'DONE'].includes(row!.status)
              ? [{ key: 'receipts', label: t('receipt.title'), children: <Receipts order={row!} /> }]
              : []),
            { key: 'files', label: t('sales.files'), children: <SalesFiles kind={kind} row={row!} canEdit={canEdit} /> },
            { key: 'history', label: t('ui.history'), children: <History kind={kind} id={id} /> },
          ]}
        />
      )}
      {writing && row && <EmailModal kind={kind} doc={row} asking={kind === 'quotations' && !row.loss && row.orders.length === 0 && daysBetween(row.date, localToday()) >= 5} onClose={() => setWriting(false)} />}
      {losing && row && <LossModal doc={row} onClose={() => setLosing(false)} />}
      {note && <NoteModal request={note} onClose={() => setNote(null)} send={(text) => setStatus(note.action, text)} />}
    </Drawer>
  );
}

/** 标为完成前提醒还有多少钱没收到,因为完成后不再占用信用额度 */
function Unpaid({ id }: { id: string }) {
  const { t } = useI18n();
  const { data } = useQuery({ queryKey: ['sales', 'receipts', id], queryFn: () => api('GET', `/sales-receipts/order/${id}`) });
  if (!data || compareDecimal(data.received, data.total) >= 0) return null;
  return <Alert type="warning" showIcon title={t('sales.completeUnpaid', { amount: `${grouped(data.outstanding)} ${data.currencyCode}` })} />;
}

/** 作废或完成前提醒:还有为它开的采购单、生产单和发货单没做完 */
function OpenWork({ work, action }: { work?: Record<'purchases' | 'production' | 'shipments', string[]>; action: 'VOID' | 'COMPLETE' }) {
  const { t } = useI18n();
  const kinds = (['purchases', 'production', 'shipments'] as const).filter((k) => work?.[k].length);
  if (kinds.length === 0) return null;
  return (
    <Alert
      type="warning"
      showIcon
      style={{ marginBottom: 12 }}
      title={t('sales.openWork')}
      description={
        <>
          {kinds.map((k) => (
            <div key={k}>{`${t(`sales.openWork.${k}`)} ${work![k].join(t('ui.comma'))}`}</div>
          ))}
          {t(action === 'VOID' ? 'sales.openWorkVoid' : 'sales.openWorkDone')}
        </>
      }
    />
  );
}

/** 同一个客户的订单号已经用在别的订单上 */
function SameRef({ rows }: { rows?: { id: string; code: string }[] }) {
  const { t } = useI18n();
  if (!rows?.length) return null;
  return (
    <Alert
      type="warning"
      showIcon
      style={{ marginBottom: 16 }}
      title={t('sales.sameRef', { codes: rows.map((r) => r.code).join(t('ui.comma')) })}
    />
  );
}

/** 上一张和下一张单据 */
function Related({ kind, row }: { kind: SalesKind; row: Row }) {
  const { t } = useI18n();
  const canQuotation = useCan()('quotation.view');
  const orders: Row[] = row.orders;
  if (kind === 'orders' ? !row.source : orders.length === 0) return null;
  return (
    <div className="related">
      <span className="muted">{t(kind === 'orders' ? 'f.sourceId' : 'orders')}</span>
      {kind === 'orders' ? (
        canQuotation ? <Link to={`/quotations?open=${row.source.id}`}>{row.source.code}</Link> : row.source.code
      ) : (
        orders.map((o) => (
          <span key={o.id}>
            <Link to={`/orders?open=${o.id}`}>{o.code}</Link> <SalesStatusTag status={o.status} />
          </span>
        ))
      )}
    </div>
  );
}

const useHistory = (kind: SalesKind, id: string) =>
  useQuery({
    queryKey: ['sales', kind, 'history', id],
    queryFn: () => api<AuditEntry[]>('GET', `/sales/${kind}/${id}/history`),
  });

function History({ kind, id }: { kind: SalesKind; id: string }) {
  const history = useHistory(kind, id);
  return (
    <div className="panel">
      <AuditTable entries={history.data} loading={history.isPending} single />
    </div>
  );
}

/** 等待审批的变更改了什么 */
function PendingDiff({ kind, id }: { kind: SalesKind; id: string }) {
  const entry = useHistory(kind, id).data?.find((e) => e.action === 'CHANGE_SUBMIT');
  if (!entry) return null;
  // 明细只列有变化的行,行数多时才看得出改了哪里
  const changes = Object.fromEntries(
    Object.entries(entry.changes)
      .filter(([field]) => field !== 'reason')
      .map(([field, [from, to]]) => {
        if (!Array.isArray(from) || !Array.isArray(to)) return [field, [from, to]];
        const [removed, added] = [from.filter((x) => !to.includes(x)), to.filter((x) => !from.includes(x))];
        return [field, removed.length || added.length ? [removed, added] : [from, to]];
      }),
  ) as AuditEntry['changes'];
  return <Changes entry={{ ...entry, changes }} />;
}

/** 每一次变更和当时的完整内容,最下面是最初版本 */
function Versions({ kind, row }: { kind: SalesKind; row: Row }) {
  const { t } = useI18n();
  const applied: Row[] = row.changes.filter((c: Row) => c.status === 'APPLIED');
  const first = applied.at(-1);
  const rows = [
    ...row.changes,
    { id: 'first', status: 'APPLIED', revision: 1, reason: t('sales.original'), content: first?.before ?? row, createdAt: row.createdAt },
  ];
  return (
    <div className="panel">
      <Table<Row>
        size="small"
        rowKey="id"
        pagination={false}
        dataSource={rows}
        expandable={{
          expandRowByClick: true,
          expandedRowRender: (c) => (
            <div className="version-content">
              <SalesView kind={kind} doc={c.content} />
            </div>
          ),
        }}
        columns={[
          { title: t('f.revision'), width: 80, render: (_, c) => c.revision && <span className="code-chip">V{c.revision}</span> },
          { title: t('f.reason'), render: (_, c) => [c.reason, c.note].filter(Boolean).join(' → ') },
          { title: t('f.total'), width: 160, align: 'right', render: (_, c) => <span className="num">{`${c.content.total} ${c.content.currencyCode}`}</span> },
          { title: t('ui.status'), width: 110, render: (_, c) => t(`sales.change.${c.status}` as Key) },
          { title: t('f.user'), width: 110, dataIndex: 'createdByName' },
          { title: t('f.at'), width: 150, render: (_, c) => <span className="num nowrap">{dayjs(c.createdAt).format('YYYY-MM-DD HH:mm')}</span> },
        ]}
      />
    </div>
  );
}

function NoteModal({
  request,
  send,
  onClose,
}: {
  request: NoteRequest;
  send: (note: string) => Promise<unknown>;
  onClose: () => void;
}) {
  const { t } = useI18n();
  const [form] = Form.useForm();
  const { submit, busy, failure } = useSubmit(form);
  return (
    <Modal
      open
      title={request.title}
      okText={t(request.action === 'VOID' ? 'act.void' : 'sales.reject')}
      okButtonProps={{ danger: true, loading: busy }}
      onOk={() => form.submit()}
      onCancel={onClose}
    >
      <FailureAlert code={failure === 'validation' ? null : failure} />
      {request.text && <p>{request.text}</p>}
      {request.extra}
      <Form
        form={form}
        layout="vertical"
        onFinish={async (v: Row) => {
          if (request.required && !v.note?.trim()) {
            return form.setFields([{ name: 'note', errors: [t('err.required')] }]);
          }
          if (await submit(null, v, () => send(v.note ?? ''))) onClose();
        }}
      >
        <Form.Item name="note" label={t('f.reason')} required={request.required}>
          <Input.TextArea autoFocus autoSize={{ minRows: 2, maxRows: 6 }} maxLength={500} />
        </Form.Item>
      </Form>
    </Modal>
  );
}
