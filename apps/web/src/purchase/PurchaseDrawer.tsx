import { useEffect, useState } from 'react';
import { PrinterOutlined } from '@ant-design/icons';
import { Alert, App, Button, Drawer, Form, Input, Result, Segmented, Skeleton, Table, Tabs } from 'antd';
import { useQuery } from '@tanstack/react-query';
import dayjs from 'dayjs';
import { useNavigate } from 'react-router';
import { purchaseSchema, text, type AuditEntry, type SalesAction } from '@erp/shared';
import { api, newId, useCan, type Row } from '../api';
import { AuditTable } from '../AuditTable';
import { FailureAlert, useAction, useSubmit } from '../forms';
import { SourceInspections } from '../inspection/InspectionsPage';
import { errorText, useI18n, type Key } from '../i18n';
import { localToday, SalesStatusTag } from '../sales/common';
import { SalesFiles } from '../sales/SalesFiles';
import { ReasonModal } from '../stock/common';
import { SourceDocuments } from '../stock/SourceDocuments';
import { PaymentRecords } from '../finance/common';
import { PurchaseReasons, type PurchaseProduct } from './common';
import { PurchaseForm } from './PurchaseForm';
import { PurchaseView } from './PurchaseView';

const changeSchema = purchaseSchema.extend({ reason: text(500) });
type Asking = { action: 'REJECT' | 'VOID'; required: boolean };

export function PurchaseDrawer({ id, onOpen, onClose }: { id: string | null; onOpen: (id: string) => void; onClose: () => void }) {
  const { t } = useI18n();
  const { modal } = App.useApp();
  const navigate = useNavigate();
  const can = useCan();
  const [canEdit, canApprove] = [can('purchase.edit'), can('purchase.approve')];
  const [form] = Form.useForm();
  const [dirty, setDirty] = useState(false);
  const [changing, setChanging] = useState(false);
  const [asking, setAsking] = useState<Asking | null>(null);
  const [showing, setShowing] = useState<'now' | 'after'>('after');
  const [newDocId] = useState(newId);
  const [changeId, setChangeId] = useState(newId);
  const [known, setKnown] = useState<Record<string, PurchaseProduct>>({});
  const { submit, busy, failure, clearFailure, clearErrors } = useSubmit(form);
  const act = useAction();
  const path = `/purchase/orders/${id}`;
  const record = useQuery({
    queryKey: ['purchase', 'record', id],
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
    setKnown((k) => ({
      ...Object.fromEntries(row.lines.map((l: Row) => [l.productId, { ...l, id: l.productId, code: l.productCode, active: true }])),
      ...k,
    }));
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
  const save = async (values: Row) => {
    if (changing) {
      if (await submit(changeSchema, values, () => api('POST', `${path}/change`, { ...values, id: changeId, version: loaded!.version }))) {
        leaveEditing();
        setChangeId(newId());
      }
      return;
    }
    const saved = await submit(purchaseSchema, values, () =>
      id === null
        ? api('POST', '/purchase/orders', { ...values, id: newDocId })
        : api('PATCH', path, { ...values, version: loaded!.version }),
    );
    if (!saved) return;
    setDirty(false);
    if (id === null) onOpen(newDocId);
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
  const setStatus = (action: SalesAction, note?: string) => api('POST', `${path}/status`, { version: row!.version, action, note });
  const confirm = (action: SalesAction, name: 'submit' | 'approve' | 'withdraw' | 'complete' | 'reopen') =>
    modal.confirm({
      title: t(`sales.${name}Title` as Key, { name: row!.code }),
      content: t((name === 'complete' || name === 'reopen' ? `purchase.${name}Text` : `sales.${name}Text`) as Key),
      okText: t(`sales.${name}` as Key),
      onOk: () => (action === 'SUBMIT' ? submit(null, {}, () => setStatus(action)) : act(() => setStatus(action))),
    });

  const content = editing ? (
    <>
      <FailureAlert
        code={failure}
        onReload={() => {
          leaveEditing();
          void record.refetch();
        }}
      />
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
                tolerancePercent: '0',
                lines: [{ id: newId() }],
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
            <Form.Item name="reason" label={t('f.changeReason')} required extra={t('purchase.changing')}>
              <Input />
            </Form.Item>
          </section>
        )}
        <PurchaseForm fixed={changing} doc={row} known={known} onKnown={(p) => setKnown((k) => ({ ...k, [p.id]: p }))} />
      </Form>
    </>
  ) : (
    row && (
      <>
        {row.status === 'PENDING' && (
          <Alert
            type="warning"
            showIcon
            style={{ marginBottom: 16 }}
            title={t('sales.pendingInfo')}
            description={<PurchaseReasons reasons={row.approvalReasons} />}
          />
        )}
        {row.status === 'VOID' && row.statusNote && (
          <Alert type="info" showIcon style={{ marginBottom: 16 }} title={t('sales.voidNote', { note: row.statusNote })} />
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
                  <PurchaseReasons reasons={pending.approvalReasons} />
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
        <PurchaseView doc={pending && showing === 'after' ? { ...pending.content, createdByName: row.createdByName } : row} />
      </>
    )
  );

  const waiting = row && (row.status === 'PENDING' || pending);
  const live = row && ['EFFECTIVE', 'DONE'].includes(row.status);
  return (
    <Drawer
      open
      size={1160}
      className="record-drawer"
      onClose={() => discard(onClose)}
      mask={{ closable: !dirty }}
      title={row ? `${row.code}${row.revision > 1 ? ` V${row.revision}` : ''} ${row.supplierName}` : t('purchase.new')}
      extra={row && <SalesStatusTag status={row.status} />}
      footer={
        (id === null || row) && (
          <div className="drawer-foot">
            <div className="first">
              {row && !dirty && !changing && canEdit && !waiting && (
                <>
                  {['DRAFT', 'EFFECTIVE'].includes(row.status) && (
                    <Button danger onClick={() => setAsking({ action: 'VOID', required: row.status === 'EFFECTIVE' })}>
                      {t('act.void')}
                    </Button>
                  )}
                  {row.status === 'EFFECTIVE' && <Button onClick={() => confirm('COMPLETE', 'complete')}>{t('sales.complete')}</Button>}
                  {row.status === 'DONE' && <Button onClick={() => confirm('REOPEN', 'reopen')}>{t('sales.reopen')}</Button>}
                </>
              )}
            </div>
            <Button onClick={() => discard(changing ? leaveEditing : onClose)}>{t(editing ? 'act.cancel' : 'act.close')}</Button>
            {live && !changing && (
              <Button icon={<PrinterOutlined />} href={`/print/purchase-orders/${id}`} target="_blank">
                {t('sales.print')}
              </Button>
            )}
            {waiting && canEdit && <Button onClick={() => confirm('WITHDRAW', 'withdraw')}>{t('sales.withdraw')}</Button>}
            {waiting && canApprove && (
              <>
                <Button danger onClick={() => setAsking({ action: 'REJECT', required: true })}>
                  {t('sales.reject')}
                </Button>
                <Button type="primary" onClick={() => confirm('APPROVE', 'approve')}>
                  {t('sales.approve')}
                </Button>
              </>
            )}
            {row?.status === 'EFFECTIVE' && !pending && canEdit && !changing && (
              <Button
                onClick={() => {
                  setLoaded(null);
                  setChanging(true);
                }}
              >
                {t('sales.change')}
              </Button>
            )}
            {live && !changing && can('payment.request') && <Button onClick={() => void navigate('/payment-requests?open=new', { state: { targets: [id] } })}>{t('payreq.new')}</Button>}
            {row?.status === 'EFFECTIVE' && !changing && can('purchase.receive') && (
              <Button type="primary" onClick={() => void navigate(`/receiving?open=${id}`)}>
                {t('purchase.goReceive')}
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
          </div>
        )
      }
    >
      {record.error ? (
        <Result status="warning" title={errorText(t, record.error.message)} />
      ) : id !== null && !row ? (
        <Skeleton active />
      ) : id === null || changing ? (
        content
      ) : (
        <Tabs
          items={[
            { key: 'details', label: t('sales.content'), children: content, forceRender: true },
            ...(live && can('stock.view')
              ? [{ key: 'receipts', label: t('purchase.receipts'), children: <SourceDocuments sourceId={id} empty={t('purchase.noReceipts')} /> }]
              : []),
            ...(live && can('payment.view')
              ? [{ key: 'payments', label: t('payments'), children: <PaymentRecords query={`purchaseOrderId=${id}`} target={id} /> }]
              : []),
            ...(row!.changes.length ? [{ key: 'versions', label: t('sales.versions'), children: <Versions row={row!} /> }] : []),
            ...(['EFFECTIVE', 'DONE'].includes(row!.status) ? [{ key: 'inspections', label: t('inspections'), children: <SourceInspections kind="INCOMING" id={id} /> }] : []),
            { key: 'files', label: t('sales.files'), children: <SalesFiles kind="purchase-orders" row={row!} canEdit={canEdit} /> },
            { key: 'history', label: t('ui.history'), children: <History id={id} /> },
          ]}
        />
      )}
      {asking && (
        <ReasonModal
          title={t(asking.action === 'VOID' ? 'sales.voidTitle' : 'sales.rejectTitle', { name: row!.code })}
          text={asking.action === 'VOID' ? t('purchase.voidText') : undefined}
          okText={t(asking.action === 'VOID' ? 'act.void' : 'sales.reject')}
          name="note"
          required={asking.required}
          onClose={() => setAsking(null)}
          send={(v) => setStatus(asking.action, v.reason)}
        />
      )}
    </Drawer>
  );
}

function History({ id }: { id: string }) {
  const history = useQuery({ queryKey: ['purchase', 'history', id], queryFn: () => api<AuditEntry[]>('GET', `/purchase/orders/${id}/history`) });
  return (
    <div className="panel">
      <AuditTable entries={history.data} loading={history.isPending} single />
    </div>
  );
}

function Versions({ row }: { row: Row }) {
  const { t } = useI18n();
  const first = row.changes.filter((c: Row) => c.status === 'APPLIED').at(-1);
  const rows = [
    ...row.changes,
    { id: 'first', status: 'APPLIED', revision: 1, reason: t('sales.original'), content: first?.before ?? row, createdByName: row.createdByName, createdAt: row.createdAt },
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
              <PurchaseView doc={{ ...c.content, createdByName: c.createdByName }} />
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
