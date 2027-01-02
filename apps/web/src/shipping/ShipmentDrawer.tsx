import { useEffect, useState } from 'react';
import { PrinterOutlined } from '@ant-design/icons';
import { Alert, App, Button, Drawer, Form, Result, Skeleton, Tabs } from 'antd';
import { useQuery } from '@tanstack/react-query';
import { useNavigate } from 'react-router';
import { shipmentSchema, type AuditEntry, type ShipmentAction } from '@erp/shared';
import { ShipmentCustoms } from '../customs/Documents';
import { api, newId, useCan, type Row } from '../api';
import { AuditTable } from '../AuditTable';
import { FailureAlert, useAction, useSubmit } from '../forms';
import { SourceInspections } from '../inspection/InspectionsPage';
import { errorText, useI18n } from '../i18n';
import { localToday } from '../sales/common';
import { SalesFiles } from '../sales/SalesFiles';
import { ReasonModal } from '../stock/common';
import { SourceDocuments } from '../stock/SourceDocuments';
import { ShipmentStatusTag } from './common';
import { ShipmentExpenses } from '../finance/ShipmentExpenses';
import { ShipmentReturns } from '../returns/ShipmentReturns';
import { ShipmentForm } from './ShipmentForm';
import { LogisticsCard, ShipmentView } from './ShipmentView';

export function ShipmentDrawer({ id, onOpen, onClose }: { id: string | null; onOpen: (id: string) => void; onClose: () => void }) {
  const { t } = useI18n();
  const { modal } = App.useApp();
  const navigate = useNavigate();
  const can = useCan();
  const canEdit = can('shipment.edit');
  const [form] = Form.useForm();
  const [dirty, setDirty] = useState(false);
  const [voiding, setVoiding] = useState(false);
  const [newDocId] = useState(newId);
  const { submit, busy, failure, clearFailure, clearErrors } = useSubmit(form);
  const act = useAction();
  const path = `/shipments/${id}`;
  const record = useQuery({
    queryKey: ['shipments', 'record', id],
    queryFn: () => api('GET', path),
    enabled: id !== null,
    refetchOnWindowFocus: false,
    staleTime: 0,
  });
  const row = record.data;
  const editing = canEdit && (id === null || row?.status === 'DRAFT');
  const [loaded, setLoaded] = useState<Row | null>(null);
  useEffect(() => {
    if (!editing || !row || dirty || row === loaded) return;
    form.resetFields();
    form.setFieldsValue(row);
    setLoaded(row);
  }, [editing, row, dirty, loaded, form]);

  const save = async () => {
    // 明细里有不显示的内容(id、订单明细),所以取整份表单,不只取格子里的
    const values = form.getFieldsValue(true);
    const saved = await submit(shipmentSchema, values, () =>
      id === null ? api('POST', '/shipments', { ...values, id: newDocId }) : api('PATCH', path, { ...values, version: loaded!.version }),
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
  const setStatus = (action: ShipmentAction, note?: string) => api('POST', `${path}/status`, { version: row!.version, action, note });
  const confirm = (action: 'READY' | 'WITHDRAW') =>
    modal.confirm({
      title: t(`shipping.${action}Title`, { name: row!.code }),
      content: t(`shipping.${action}Text`),
      okText: t(`shipping.${action}`),
      onOk: () => (action === 'READY' ? submit(null, {}, () => setStatus(action)) : act(() => setStatus(action))),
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
        initialValues={id === null ? { date: localToday(), lines: [], charges: [], discount: '0' } : undefined}
        onFinish={save}
        onValuesChange={(changed: Row) => {
          setDirty(true);
          clearErrors(changed);
        }}
      >
        <ShipmentForm doc={row} onChanged={() => setDirty(true)} />
      </Form>
      {row && <LogisticsCard doc={row} editable={!dirty} />}
    </>
  ) : (
    row && (
      <>
        {row.status !== 'SHIPPED' && row.statusNote && <Alert type="info" showIcon style={{ marginBottom: 16 }} title={row.statusNote} />}
        <LogisticsCard doc={row} editable={canEdit && row.status !== 'VOID'} />
        <ShipmentView doc={row} />
      </>
    )
  );

  return (
    <Drawer
      open
      size={1200}
      className="record-drawer"
      onClose={() => discard(onClose)}
      mask={{ closable: !dirty }}
      title={row ? `${row.code} ${row.customerName}` : t('shipping.new')}
      extra={row && <ShipmentStatusTag status={row.status} />}
      footer={
        (id === null || row) && (
          <div className="drawer-foot">
            <div className="first">
              {row?.status === 'DRAFT' && canEdit && !dirty && (
                <Button danger onClick={() => setVoiding(true)}>
                  {t('act.void')}
                </Button>
              )}
            </div>
            <Button onClick={() => discard(onClose)}>{t(editing ? 'act.cancel' : 'act.close')}</Button>
            {row && ['READY', 'SHIPPED'].includes(row.status) && (
              <>
                <Button icon={<PrinterOutlined />} href={`/print/shipments/${id}/packing`} target="_blank">
                  {t('shipping.packing')}
                </Button>
                <Button icon={<PrinterOutlined />} href={`/print/shipments/${id}/invoice`} target="_blank">
                  {t('shipping.invoice')}
                </Button>
              </>
            )}
            {row?.status === 'READY' && canEdit && <Button onClick={() => confirm('WITHDRAW')}>{t('shipping.WITHDRAW')}</Button>}
            {row?.status === 'READY' && can('shipment.ship') && (
              <Button type="primary" onClick={() => void navigate(`/deliveries?open=${id}`)}>
                {t('shipping.goShip')}
              </Button>
            )}
            {editing && (
              <Button type={row && !dirty ? 'default' : 'primary'} loading={busy} onClick={() => form.submit()}>
                {t('act.save')}
              </Button>
            )}
            {row?.status === 'DRAFT' && editing && !dirty && (
              <Button type="primary" onClick={() => confirm('READY')}>
                {t('shipping.READY')}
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
            ...(can('stock.view') && row!.status !== 'DRAFT'
              ? [{ key: 'stock', label: t('shipping.moves'), children: <SourceDocuments sourceId={id} empty={t('shipping.noMoves')} /> }]
              : []),
            ...(can('customs.view') ? [{ key: 'customs', label: t('customs.tab'), children: <ShipmentCustoms id={id} status={row!.status} /> }] : []),
            ...(can('expense.view') && ['READY', 'SHIPPED'].includes(row!.status) ? [{ key: 'expenses', label: t('expenses'), children: <ShipmentExpenses id={id} /> }] : []),
            ...(row!.status === 'SHIPPED' ? [{ key: 'returns', label: t('return.ofShipment'), children: <ShipmentReturns id={id} /> }] : []),
            { key: 'inspections', label: t('inspections'), children: <SourceInspections kind="FINAL" id={id} /> },
            { key: 'files', label: t('sales.files'), children: <SalesFiles kind="shipments" row={row!} canEdit={canEdit} /> },
            { key: 'history', label: t('ui.history'), children: <History id={id} /> },
          ]}
        />
      )}
      {voiding && (
        <ReasonModal
          title={t('sales.voidTitle', { name: row!.code })}
          okText={t('act.void')}
          name="note"
          required={false}
          onClose={() => setVoiding(false)}
          send={(v) => setStatus('VOID', v.reason)}
        />
      )}
    </Drawer>
  );
}

function History({ id }: { id: string }) {
  const history = useQuery({ queryKey: ['shipments', 'history', id], queryFn: () => api<AuditEntry[]>('GET', `/shipments/${id}/history`) });
  return (
    <div className="panel">
      <AuditTable entries={history.data} loading={history.isPending} single />
    </div>
  );
}
