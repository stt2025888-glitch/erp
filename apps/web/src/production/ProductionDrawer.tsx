import { useEffect, useRef, useState } from 'react';
import { PrinterOutlined } from '@ant-design/icons';
import { Alert, App, Button, Drawer, Form, Result, Skeleton, Tabs } from 'antd';
import { useQuery } from '@tanstack/react-query';
import { useSearchParams } from 'react-router';
import { productionSchema, type AuditEntry, type ProductionAction } from '@erp/shared';
import { api, newId, useCan, type Row } from '../api';
import { AuditTable } from '../AuditTable';
import { FailureAlert, useAction, useSubmit } from '../forms';
import { SourceInspections } from '../inspection/InspectionsPage';
import { errorText, localName, useI18n } from '../i18n';
import { localToday } from '../sales/common';
import { ReasonModal } from '../stock/common';
import { SourceDocuments } from '../stock/SourceDocuments';
import { ProductionStatusTag } from './common';
import { FinishForm, IssueForm, ReturnForm } from './Floor';
import { ProductionForm } from './ProductionForm';
import { OrderSchedule } from './Times';
import { ProductionCost, ProductionView, Reports } from './ProductionView';

export function ProductionDrawer({ id, onOpen, onClose }: { id: string | null; onOpen: (id: string) => void; onClose: () => void }) {
  const { t, locale } = useI18n();
  const { modal } = App.useApp();
  const can = useCan();
  const canEdit = can('production.edit');
  const [params] = useSearchParams();
  const [form] = Form.useForm();
  const [dirty, setDirty] = useState(false);
  const [scheduleDirty, setScheduleDirty] = useState(false);
  const [posting, setPosting] = useState<'issue' | 'return' | 'finish' | null>(null);
  const [asking, setAsking] = useState<'WITHDRAW' | 'REOPEN' | 'VOID' | null>(null);
  const [reversing, setReversing] = useState<Row | null>(null);
  const [newDocId] = useState(newId);
  const touched = useRef(false);
  const { submit, busy, failure, clearFailure, clearErrors } = useSubmit(form);
  const act = useAction();
  const path = `/production/orders/${id}`;
  const record = useQuery({ queryKey: ['production', 'record', id], queryFn: () => api('GET', path), enabled: id !== null, refetchOnWindowFocus: false, staleTime: 0 });
  const row = record.data;
  const editing = canEdit && (id === null || row?.status === 'DRAFT');
  const [loaded, setLoaded] = useState<Row | null>(null);
  useEffect(() => {
    if (!editing || !row || dirty || row === loaded) return;
    form.resetFields();
    form.setFieldsValue(row);
    // 已经保存过的用料可能改过,改数量时先问
    touched.current = true;
    setLoaded(row);
  }, [editing, row, dirty, loaded, form]);

  const save = async () => {
    // BOM 的 id 没有对应的输入框,所以取整份表单
    const { bomId = null, ...values } = form.getFieldsValue(true) as Row;
    const input = { ...values, bomId };
    const saved = await submit(productionSchema, input, () =>
      id === null ? api('POST', '/production/orders', { ...input, id: newDocId }) : api('PATCH', path, { ...input, version: loaded!.version }),
    );
    if (!saved) return;
    setDirty(false);
    if (id === null) onOpen(newDocId);
  };
  const discard = (then: () => void) =>
    dirty || scheduleDirty
      ? void modal.confirm({
          title: t('ui.unsavedTitle'),
          content: t('ui.unsavedText'),
          okText: t('act.discard'),
          cancelText: t('act.continue'),
          okButtonProps: { danger: true },
          onOk: then,
        })
      : then();
  const setStatus = (action: ProductionAction, note?: string) => api('POST', `${path}/status`, { version: row!.version, action, note });
  const confirm = (action: 'RELEASE' | 'COMPLETE') => {
    const short = row!.materials.filter((m: Row) => m.shortage !== '0');
    const text =
      action === 'COMPLETE'
        ? t(Number(row!.finished) < Number(row!.quantity) ? 'production.completeShort' : 'production.completeText')
        : short.length
          ? t('production.releaseShort', { names: short.map((m: Row) => localName(locale, m)).join(t('ui.comma')) })
          : t('production.releaseText');
    modal.confirm({ title: t(`production.${action}Title`, { name: row!.code }), content: text, okText: t(`production.${action}`), onOk: () => act(() => setStatus(action)) });
  };

  if (row && posting === 'issue') return <IssueForm doc={row} onClose={() => setPosting(null)} />;
  if (row && posting === 'return') return <ReturnForm doc={row} onClose={() => setPosting(null)} />;
  if (row && posting === 'finish') return <FinishForm doc={row} onClose={() => setPosting(null)} />;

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
        initialValues={
          id === null
            ? { date: localToday(), productId: params.get('productId') ?? undefined, quantity: params.get('quantity') ?? undefined, materials: [], operations: [] }
            : undefined
        }
        onFinish={save}
        onValuesChange={(changed: Row) => {
          if ('materials' in changed || 'operations' in changed) touched.current = true;
          setDirty(true);
          clearErrors(changed);
        }}
      >
        {(id === null || loaded) && <ProductionForm key={loaded?.version} doc={loaded ?? undefined} touched={touched} onChanged={() => setDirty(true)} />}
      </Form>
    </>
  ) : (
    row && (
      <>
        {row.statusNote && <Alert type="info" showIcon style={{ marginBottom: 16 }} title={row.statusNote} />}
        <ProductionView doc={row} />
      </>
    )
  );
  const working = row?.status === 'EFFECTIVE';
  const live = row && ['EFFECTIVE', 'DONE'].includes(row.status);
  const canStock = can('production.stock');
  return (
    <Drawer
      open
      size={1200}
      className="record-drawer"
      onClose={() => discard(onClose)}
      mask={{ closable: !dirty && !scheduleDirty }}
      title={row ? `${row.code} ${localName(locale, row)}` : t('production.new')}
      extra={row && <ProductionStatusTag status={row.status} />}
      footer={
        (id === null || row) && (
          <div className="drawer-foot">
            <div className="first">
              {row?.status === 'DRAFT' && canEdit && !dirty && (
                <Button danger onClick={() => setAsking('VOID')}>
                  {t('act.void')}
                </Button>
              )}
              {working && canEdit && row.finished === '0' && <Button onClick={() => setAsking('WITHDRAW')}>{t('production.WITHDRAW')}</Button>}
              {row?.status === 'DONE' && canEdit && <Button onClick={() => setAsking('REOPEN')}>{t('production.REOPEN')}</Button>}
            </div>
            <Button onClick={() => discard(onClose)}>{t(editing ? 'act.cancel' : 'act.close')}</Button>
            {live && (
              <Button icon={<PrinterOutlined />} href={`/print/production-orders/${id}`} target="_blank">
                {t('production.print')}
              </Button>
            )}
            {working && canStock && row.materials.some((m: Row) => m.issued !== '0') && <Button onClick={() => setPosting('return')}>{t('production.return')}</Button>}
            {working && canStock && row.materials.length > 0 && (
              <Button type={row.materials.some((m: Row) => m.left !== '0') ? 'primary' : 'default'} onClick={() => setPosting('issue')}>
                {t('production.issue')}
              </Button>
            )}
            {working && canStock && (
              <Button type={row.finishable !== '0' ? 'primary' : 'default'} disabled={row.finishable === '0'} onClick={() => setPosting('finish')}>
                {t('production.finish')}
              </Button>
            )}
            {working && canEdit && row.finished !== '0' && (
              <Button type={row.finished === row.quantity ? 'primary' : 'default'} onClick={() => confirm('COMPLETE')}>
                {t('production.COMPLETE')}
              </Button>
            )}
            {editing && (
              <Button type={row && !dirty ? 'default' : 'primary'} loading={busy} onClick={() => form.submit()}>
                {t('act.save')}
              </Button>
            )}
            {row?.status === 'DRAFT' && editing && !dirty && (
              <Button type="primary" onClick={() => confirm('RELEASE')}>
                {t('production.RELEASE')}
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
          defaultActiveKey={params.get('tab') ?? undefined}
          items={[
            { key: 'details', label: t('sales.content'), children: content, forceRender: true },
            ...(row && ['DRAFT', 'EFFECTIVE'].includes(row.status)
              ? [
                  {
                    key: 'schedule',
                    label: <span title={dirty ? t('schedule.saveFirst') : undefined}>{t('schedule.tab')}</span>,
                    disabled: dirty,
                    children: <OrderSchedule doc={row} onDirty={setScheduleDirty} />,
                  },
                ]
              : []),
            ...(live ? [{ key: 'reports', label: t('production.reports'), children: <Reports doc={row} /> }] : []),
            ...(live && can('stock.view')
              ? [
                  {
                    key: 'stock',
                    label: t('production.moves'),
                    children: <SourceDocuments sourceId={id} empty={t('production.noMoves')} onReverse={working && canStock ? setReversing : undefined} />,
                  },
                ]
              : []),
            ...(live && can('stock.cost') && can('bom.cost') ? [{ key: 'cost', label: t('production.cost'), children: <ProductionCost id={id} /> }] : []),
            ...(live ? [{ key: 'inspections', label: t('inspections'), children: <SourceInspections kind="PROCESS" id={id} /> }] : []),
            { key: 'history', label: t('ui.history'), children: <History id={id} /> },
          ]}
        />
      )}
      {asking && (
        <ReasonModal
          title={asking === 'VOID' ? t('sales.voidTitle', { name: row!.code }) : t(`production.${asking}Title`, { name: row!.code })}
          text={asking === 'VOID' ? undefined : t(`production.${asking}Text`)}
          okText={t(asking === 'VOID' ? 'act.void' : `production.${asking}`)}
          name="note"
          onClose={() => setAsking(null)}
          send={(v) => setStatus(asking, v.reason)}
        />
      )}
      {reversing && (
        <ReasonModal
          title={t('stock.reverseTitle', { name: reversing.code })}
          text={t('stock.reverseText')}
          okText={t('stock.reverse')}
          dated
          onClose={() => setReversing(null)}
          send={(v) => api('POST', `${path}/reverse/${reversing.id}`, v)}
        />
      )}
    </Drawer>
  );
}

function History({ id }: { id: string }) {
  const history = useQuery({ queryKey: ['production', 'history', id], queryFn: () => api<AuditEntry[]>('GET', `/production/orders/${id}/history`) });
  return (
    <div className="panel">
      <AuditTable entries={history.data} loading={history.isPending} single />
    </div>
  );
}
