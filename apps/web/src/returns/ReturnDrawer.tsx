import { useEffect, useState } from 'react';
import { PrinterOutlined } from '@ant-design/icons';
import { Alert, App, Button, Drawer, Form, Result, Skeleton, Table, Tabs } from 'antd';
import { useQuery } from '@tanstack/react-query';
import { useNavigate } from 'react-router';
import { returnSchema, type AuditEntry, type ReturnAction } from '@erp/shared';
import { api, newId, useCan, type Row } from '../api';
import { AuditTable } from '../AuditTable';
import { Money } from '../finance/common';
import { FailureAlert, useAction, useSubmit } from '../forms';
import { errorText, localName, useI18n } from '../i18n';
import { localToday } from '../sales/common';
import { SalesFiles } from '../sales/SalesFiles';
import { Quantity, ReasonModal } from '../stock/common';
import { SourceDocuments } from '../stock/SourceDocuments';
import { grouped, Info, TitleCell } from '../ui';
import { returnKind, ReturnStatusTag } from './common';
import { ReturnForm } from './ReturnForm';

export function ReturnDrawer({ id, shipmentId, reason, onOpen, onClose }: { id: string | null; shipmentId?: string; reason?: string; onOpen: (id: string) => void; onClose: () => void }) {
  const { t } = useI18n();
  const { modal } = App.useApp();
  const navigate = useNavigate();
  const can = useCan();
  const [form] = Form.useForm();
  const [dirty, setDirty] = useState(false);
  const [voiding, setVoiding] = useState(false);
  const [newDocId] = useState(newId);
  const { submit, busy, failure, clearFailure, clearErrors } = useSubmit(form);
  const act = useAction();
  const path = `/customer-returns/${id}`;
  const record = useQuery({ queryKey: ['customer-returns', 'record', id], queryFn: () => api('GET', path), enabled: id !== null, refetchOnWindowFocus: false, staleTime: 0 });
  const row = record.data;
  const canEdit = can('shipment.edit');
  const approver = can('return.approve');
  const editing = canEdit && (id === null || row?.status === 'PENDING');
  const [loaded, setLoaded] = useState<Row | null>(null);
  useEffect(() => {
    if (!editing || !row || dirty || row === loaded) return;
    form.resetFields();
    form.setFieldsValue(row);
    setLoaded(row);
  }, [editing, row, dirty, loaded, form]);

  const save = async () => {
    const values = form.getFieldsValue(true);
    const saved = await submit(returnSchema, values, () =>
      id === null ? api('POST', '/customer-returns', { ...values, id: newDocId }) : api('PATCH', path, { ...values, version: loaded!.version }),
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
  const setStatus = (action: ReturnAction, note?: string) => api('POST', `${path}/status`, { version: row!.version, action, note });
  const confirm = (action: 'APPROVE' | 'WITHDRAW') =>
    modal.confirm({
      title: t(`return.${action}Title`, { name: row!.code }),
      content:
        action === 'WITHDRAW'
          ? t('return.WITHDRAWText')
          : t(row!.goodsBack ? 'return.approveBack' : 'return.approveKeep', { amount: `${grouped(row!.total)} ${row!.currencyCode}` }),
      okText: t(`return.${action}`),
      onOk: () => act(() => setStatus(action)),
    });

  const content = editing ? (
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
      {row?.statusNote && <Alert type="warning" showIcon style={{ marginBottom: 16 }} title={row.statusNote} />}
      <Form
        form={form}
        layout="vertical"
        initialValues={id === null ? { date: localToday(), shipmentId, reason, goodsBack: true, replace: false, lines: [] } : undefined}
        onFinish={save}
        onValuesChange={(changed: Row) => {
          setDirty(true);
          clearErrors(changed);
        }}
      >
        <ReturnForm doc={row} onChanged={() => setDirty(true)} />
      </Form>
    </>
  ) : (
    row && (
      <>
        {row.statusNote && <Alert type="info" showIcon style={{ marginBottom: 16 }} title={row.statusNote} />}
        <ReturnView doc={row} />
      </>
    )
  );
  const canVoid = row && (row.goodsBack ? ['PENDING', 'APPROVED'].includes(row.status) && (canEdit || approver) : row.status === 'DONE' ? approver : row.status === 'PENDING' && (canEdit || approver));
  return (
    <Drawer
      open
      size={1080}
      className="record-drawer"
      onClose={() => discard(onClose)}
      mask={{ closable: !dirty }}
      title={row ? `${row.code} ${row.customerName}` : t('return.new')}
      extra={row && <ReturnStatusTag status={row.status} />}
      footer={
        (id === null || row) && (
          <div className="drawer-foot">
            <div className="first">
              {canVoid && !dirty && (
                <Button danger onClick={() => setVoiding(true)}>
                  {t('act.void')}
                </Button>
              )}
            </div>
            <Button onClick={() => discard(onClose)}>{t(editing ? 'act.cancel' : 'act.close')}</Button>
            {row && ['APPROVED', 'DONE'].includes(row.status) && row.total !== '0' && (
              <Button icon={<PrinterOutlined />} href={`/print/customer-returns/${id}`} target="_blank">
                {t('return.creditNote')}
              </Button>
            )}
            {row?.status === 'APPROVED' && (canEdit || approver) && <Button onClick={() => confirm('WITHDRAW')}>{t('return.WITHDRAW')}</Button>}
            {row?.status === 'APPROVED' && can('shipment.ship') && (
              <Button type="primary" onClick={() => void navigate(`/return-receiving?open=${id}`)}>
                {t('returnReceiving.receive')}
              </Button>
            )}
            {editing && (
              <Button type={row && !dirty && approver ? 'default' : 'primary'} loading={busy} onClick={() => form.submit()}>
                {t('act.save')}
              </Button>
            )}
            {row?.status === 'PENDING' && approver && !dirty && (
              <Button type="primary" onClick={() => confirm('APPROVE')}>
                {t('return.APPROVE')}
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
      ) : id === null ? (
        content
      ) : (
        <Tabs
          items={[
            { key: 'details', label: t('sales.content'), children: content, forceRender: true },
            ...(can('stock.view') && row!.goodsBack && row!.status !== 'PENDING'
              ? [{ key: 'stock', label: t('return.moves'), children: <SourceDocuments sourceId={id} empty={t('return.noMoves')} /> }]
              : []),
            { key: 'files', label: t('sales.files'), children: <SalesFiles kind="customer-returns" row={row!} canEdit={can('shipment.edit')} /> },
            { key: 'history', label: t('ui.history'), children: <History id={id} /> },
          ]}
        />
      )}
      {voiding && (
        <ReasonModal
          title={t('sales.voidTitle', { name: row!.code })}
          okText={t('act.void')}
          name="note"
          onClose={() => setVoiding(false)}
          send={(v) => setStatus('VOID', v.reason)}
        />
      )}
    </Drawer>
  );
}

function ReturnView({ doc }: { doc: Row }) {
  const { t, locale } = useI18n();
  return (
    <>
      <section className="form-card">
        <h2>{t('sec.basic')}</h2>
        <dl className="infos">
          <Info label={t('f.customer')}>{`${doc.customerCode} ${doc.customerName}`}</Info>
          <Info label={t('f.shipmentId')}>{doc.shipmentCode}</Info>
          <Info label={t('f.returnDate')}>{doc.doneOn ?? doc.date}</Info>
          <Info label={t('return.how')}>{returnKind(t, doc)}</Info>
          <Info label={t('f.credit')}>
            <Money strong value={doc.total} currency={doc.currencyCode} />
          </Info>
          <Info label={t('ui.status')}>{doc.approvedByName && t('return.approved', { name: doc.approvedByName })}</Info>
          <Info label={t('f.reason')} wide>
            {doc.reason}
          </Info>
          <Info label={t('f.creditRemark')} wide>
            {doc.remark}
          </Info>
        </dl>
      </section>
      <section className="form-card">
        <h2>{t('return.lines')}</h2>
        <Table<Row>
          size="small"
          rowKey="id"
          className="read-table"
          pagination={false}
          dataSource={doc.lines}
          scroll={{ x: 'max-content' }}
          columns={[
            { title: t('f.product'), render: (_, l) => <TitleCell title={localName(locale, l)} sub={[l.productCode, l.spec].filter(Boolean).join(' · ')} /> },
            { title: t('f.orderCode'), dataIndex: 'orderCode' },
            { title: t('return.quantity'), align: 'right', render: (_, l) => <Quantity value={l.quantity} unit={l.unitCode} strong /> },
            { title: t('f.unitPrice'), align: 'right', render: (_, l) => <span className="num">{grouped(l.unitPrice)}</span> },
            { title: t('f.credit'), align: 'right', render: (_, l) => <Money strong value={l.credit} currency={doc.currencyCode} /> },
          ]}
        />
      </section>
    </>
  );
}

function History({ id }: { id: string }) {
  const history = useQuery({ queryKey: ['customer-returns', 'history', id], queryFn: () => api<AuditEntry[]>('GET', `/customer-returns/${id}/history`) });
  return (
    <div className="panel">
      <AuditTable entries={history.data} loading={history.isPending} single />
    </div>
  );
}
