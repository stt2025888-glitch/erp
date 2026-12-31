import { useEffect, useState } from 'react';
import { Alert, Button, Col, Drawer, Form, Input, InputNumber, Result, Row as GridRow, Segmented, Select, Skeleton } from 'antd';
import { useQuery } from '@tanstack/react-query';
import { useNavigate, useSearchParams } from 'react-router';
import { EXPENSE_TYPES, expenseSchema, type AuditEntry, type ExpenseType } from '@erp/shared';
import { api, newId, useCan, useMe, type Row } from '../api';
import { AuditTable } from '../AuditTable';
import { FailureAlert, useSubmit } from '../forms';
import { errorText, isKey, localName, useI18n, type Key } from '../i18n';
import { ListPage, OpenLink } from '../ListPage';
import { SourceSelect } from '../master/fields';
import { RemoteSelect, type RemoteSelectProps } from '../RemoteSelect';
import { DateItem, localToday } from '../sales/common';
import { ReasonModal } from '../stock/common';
import { grouped, Info, TitleCell } from '../ui';
import { DateRange, Money, MoneyStatusTag, PaymentRecords } from './common';

/** “FREIGHT · SH202612-001 · 发票号” 里的类型换成文字 */
export const expenseNote = (t: (key: Key) => string, note: string) => {
  const [type = '', ...rest] = note.split(' · ');
  const key = `expense.type.${type}`;
  return [isKey(key) ? t(key) : type, ...rest].join(' · ');
};

export function ExpensesPage() {
  const { t } = useI18n();
  const can = useCan();
  const base = useMe().data!.company.baseCurrencyCode;
  return (
    <ListPage
      title={t('expenses')}
      name={t('expense.name')}
      emptyText={t('expense.empty')}
      url="/finance/expenses"
      search={t('expense.search')}
      newLabel={can('expense.edit') ? t('expense.new') : undefined}
      status={{ label: t('finance.status.VALID'), options: [{ value: 'VOID', label: t('finance.status.VOID') }, { value: 'all', label: t('ui.all') }] }}
      filters={(tools) => (
        <>
          <Select
            allowClear
            aria-label={t('f.expenseType')}
            placeholder={t('f.expenseType')}
            style={{ width: 150 }}
            value={tools.params.get('type') ?? undefined}
            onChange={(type?: string) => tools.change({ type: type ?? null })}
            options={EXPENSE_TYPES.map((v) => ({ value: v, label: t(`expense.type.${v}`) }))}
          />
          <DateRange {...tools} />
        </>
      )}
      summary={(d) => (
        <span>
          {t('ui.all')} <b>{`${grouped(d.baseTotal)} ${base}`}</b>
        </span>
      )}
      columns={() => [
        {
          title: t('f.expenseType'),
          render: (_, r) => (
            <OpenLink id={r.id}>
              <TitleCell mark title={t(`expense.type.${r.type as ExpenseType}`)} sub={r.code} />
            </OpenLink>
          ),
        },
        { title: t('f.payee'), dataIndex: 'payeeName' },
        { title: t('f.date'), width: 120, render: (_, r) => <span className="num nowrap">{r.date}</span> },
        { title: t('f.expenseTarget'), render: (_, r) => r.targetCode || <span className="muted">{t('expense.company')}</span> },
        { title: t('f.amount'), align: 'right', render: (_, r) => <Money strong value={r.amount} currency={r.currencyCode} /> },
        {
          title: t('ui.status'),
          width: 130,
          render: (_, r) =>
            r.status === 'VOID' ? (
              <MoneyStatusTag status="VOID" />
            ) : (
              <span className={`status ${r.paid === r.amount ? 'on' : r.paid === '0' ? 'draft' : 'done'}`}>
                {t(r.paid === r.amount ? 'expense.paid' : r.paid === '0' ? 'expense.unpaid' : 'expense.partly')}
              </span>
            ),
        },
      ]}
    >
      {(id, { open, close }) => (id === 'new' ? <ExpenseForm onClose={close} onOpen={open} /> : <ExpenseDrawer key={id} id={id} onClose={close} />)}
    </ListPage>
  );
}

type Target = { id: string; code: string; customerName: string; active: boolean };
const TargetSelect = ({ kind, ...props }: RemoteSelectProps<Target> & { kind: 'shipments' | 'orders' }) => (
  <RemoteSelect {...props} url={`/finance/expenses/options/${kind}`} label={(x) => [x.code, x.customerName]} />
);

/** 货代、报关行登记成供应商的,从这里选 */
type Payee = { id: string; code: string; name: string; active: boolean };
const SupplierPick = (props: RemoteSelectProps<Payee>) => (
  <RemoteSelect {...props} url="/finance/expenses/options/suppliers" label={(s) => [s.code, s.name]} />
);

interface Processing extends Row {
  id: string;
  active: boolean;
  code: string;
  name: string;
  nameZh: string;
  nameEn: string;
}
/** 结加工费之前先看发出和收回对不对得上 */
function ProcessingNote({ o }: { o: Processing }) {
  const { t } = useI18n();
  return (
    <span className={o.outside === '0' ? undefined : 'qty-out'}>
      {t('expense.processingNote', { sent: grouped(o.sent), good: grouped(o.good), scrap: grouped(o.scrap), outside: grouped(o.outside) })}
    </span>
  );
}

function ExpenseForm({ onClose, onOpen }: { onClose: () => void; onOpen: (id: string) => void }) {
  const { t, locale } = useI18n();
  const base = useMe().data!.company.baseCurrencyCode;
  const can = useCan();
  const [params] = useSearchParams();
  const [form] = Form.useForm();
  const [id] = useState(newId);
  const { submit, busy, failure, clearErrors } = useSubmit(form);
  const shipmentId = params.get('shipmentId');
  const [payee, setPayee] = useState<'supplier' | 'name'>(can('supplier.view') ? 'supplier' : 'name');
  const operationId = params.get('operationId');
  const [target, setTarget] = useState<'shipment' | 'order' | 'processing' | 'none'>(operationId ? 'processing' : 'shipment');
  // 从生产单点“结加工费”过来,带出加工厂和金额
  const charged = useQuery({
    queryKey: ['options', 'processing', operationId],
    queryFn: () => api<Processing[]>('GET', `/finance/expenses/options/processing?id=${operationId}`),
    enabled: Boolean(operationId),
  }).data?.[0];
  const [picked, setPicked] = useState<Processing | null>(null);
  const charge = (o: Processing) => {
    setPicked(o);
    setPayee('supplier');
    form.setFieldsValue({ operationId: o.id, supplierId: o.supplierId ?? undefined, ...(o.amount && { amount: o.amount, currencyCode: o.currencyCode }) });
  };
  useEffect(() => {
    if (charged) charge(charged);
  }, [charged]);
  const currency: string | undefined = Form.useWatch('currencyCode', form);
  const save = async (v: Row) => {
    const input = {
      ...v,
      id,
      supplierId: payee === 'supplier' ? (v.supplierId ?? null) : null,
      payeeName: payee === 'name' ? v.payeeName : '',
      shipmentId: target === 'shipment' ? (v.shipmentId ?? null) : null,
      orderId: target === 'order' ? (v.orderId ?? null) : null,
      operationId: target === 'processing' ? (v.operationId ?? null) : null,
      type: target === 'processing' ? 'PROCESSING' : v.type,
    };
    // 选了“按发货单”却没选是哪一张
    if (target !== 'none' && !input.shipmentId && !input.orderId && !input.operationId) {
      form.setFields([{ name: { shipment: 'shipmentId', order: 'orderId', processing: 'operationId' }[target], errors: [t('err.required')] }]);
      return;
    }
    if (payee === 'supplier' && !input.supplierId) return form.setFields([{ name: 'supplierId', errors: [t('err.required')] }]);
    if (await submit(expenseSchema, input, () => api('POST', '/finance/expenses', input))) onOpen(id);
  };
  return (
    <Drawer
      open
      size={860}
      className="record-drawer"
      onClose={onClose}
      mask={{ closable: false }}
      title={t('expense.new')}
      footer={
        <div className="drawer-foot">
          <div className="first muted">{t('payment.lockHint')}</div>
          <Button onClick={onClose}>{t('act.cancel')}</Button>
          <Button type="primary" loading={busy} onClick={() => form.submit()}>
            {t('act.save')}
          </Button>
        </div>
      }
    >
      <FailureAlert code={failure} />
      <Form form={form} layout="vertical" initialValues={{ date: localToday(), currencyCode: base, type: 'FREIGHT', shipmentId }} onFinish={save} onValuesChange={clearErrors}>
        <section className="form-card">
          <GridRow gutter={16}>
            <Col xs={12} md={8}>
              {target === 'processing' ? (
                <Form.Item label={t('f.expenseType')} required>
                  <Select disabled value="PROCESSING" options={[{ value: 'PROCESSING', label: t('expense.type.PROCESSING') }]} />
                </Form.Item>
              ) : (
                <Form.Item name="type" label={t('f.expenseType')} required>
                  <Select options={EXPENSE_TYPES.filter((v) => v !== 'PROCESSING').map((v) => ({ value: v, label: t(`expense.type.${v}`) }))} />
                </Form.Item>
              )}
            </Col>
            <Col xs={12} md={8}>
              <DateItem name="date" label="f.date" required />
            </Col>
            <Col xs={12} md={8}>
              <DateItem name="dueDate" label="f.payBy" />
            </Col>
            <Col xs={12} md={8}>
              <Form.Item name="amount" label={t('f.amount')} required>
                <InputNumber stringMode controls={false} style={{ width: '100%' }} />
              </Form.Item>
            </Col>
            <Col xs={12} md={8}>
              <Form.Item name="currencyCode" label={t('f.currencyCode')} required>
                <SourceSelect source={{ lookup: 'currencies', by: 'code' }} />
              </Form.Item>
            </Col>
            {currency && currency !== base && (
              <Col xs={12} md={8}>
                <Form.Item name="rate" label={t('f.rate')} extra={t('hint.payRate')}>
                  <InputNumber stringMode controls={false} style={{ width: '100%' }} />
                </Form.Item>
              </Col>
            )}
          </GridRow>
        </section>
        <section className="form-card">
          <h2>{t('f.payee')}</h2>
          {can('supplier.view') && (
            <Segmented
              style={{ marginBottom: 16 }}
              value={payee}
              onChange={setPayee}
              options={[
                { value: 'supplier', label: t('expense.bySupplier') },
                { value: 'name', label: t('expense.byName') },
              ]}
            />
          )}
          {payee === 'supplier' ? (
            <Form.Item name="supplierId" label={t('f.supplier')} required>
              <SupplierPick />
            </Form.Item>
          ) : (
            <Form.Item name="payeeName" label={t('f.payeeName')} required>
              <Input />
            </Form.Item>
          )}
        </section>
        <section className="form-card">
          <h2>{t('f.expenseTarget')}</h2>
          <Segmented
            style={{ marginBottom: 16 }}
            value={target}
            onChange={setTarget}
            options={[
              { value: 'shipment', label: t('expense.byShipment') },
              { value: 'order', label: t('expense.byOrder') },
              ...(can('bom.cost') ? [{ value: 'processing' as const, label: t('expense.byProcessing') }] : []),
              { value: 'none', label: t('expense.company') },
            ]}
          />
          {target === 'shipment' && (
            <Form.Item name="shipmentId" label={t('shipping.name')} required extra={t('expense.shareHint')}>
              <TargetSelect kind="shipments" />
            </Form.Item>
          )}
          {target === 'order' && (
            <Form.Item name="orderId" label={t('f.orderCode')} required>
              <TargetSelect kind="orders" />
            </Form.Item>
          )}
          {target === 'processing' && (
            <Form.Item name="operationId" label={t('expense.byProcessing')} required extra={picked && <ProcessingNote o={picked} />}>
              <RemoteSelect<Processing>
                url="/finance/expenses/options/processing"
                label={(o) => [o.code, o.name, o.supplierName, localName(locale, o)]}
                onPick={charge}
              />
            </Form.Item>
          )}
          {target === 'none' && <p className="muted">{t('expense.companyHint')}</p>}
          <GridRow gutter={16}>
            <Col xs={24} md={8}>
              <Form.Item name="reference" label={t('f.invoiceNo')}>
                <Input />
              </Form.Item>
            </Col>
            <Col xs={24} md={16}>
              <Form.Item name="remark" label={t('f.remark')}>
                <Input maxLength={500} />
              </Form.Item>
            </Col>
          </GridRow>
        </section>
      </Form>
    </Drawer>
  );
}

function ExpenseDrawer({ id, onClose }: { id: string; onClose: () => void }) {
  const { t } = useI18n();
  const can = useCan();
  const navigate = useNavigate();
  const [voiding, setVoiding] = useState(false);
  const record = useQuery({ queryKey: ['finance', 'expense', id], queryFn: () => api('GET', `/finance/expenses/${id}`) });
  const history = useQuery({ queryKey: ['finance', 'expense', id, 'history'], queryFn: () => api<AuditEntry[]>('GET', `/finance/expenses/${id}/history`) });
  const row = record.data;
  return (
    <Drawer
      open
      size={860}
      className="record-drawer"
      onClose={onClose}
      title={row && `${row.code} ${t(`expense.type.${row.type as ExpenseType}`)}`}
      extra={row && <MoneyStatusTag status={row.status} />}
      footer={
        <div className="drawer-foot">
          <div className="first">
            {row?.status === 'VALID' && row.paid === '0' && can('expense.edit') && (
              <Button danger onClick={() => setVoiding(true)}>
                {t('act.void')}
              </Button>
            )}
          </div>
          <Button onClick={onClose}>{t('act.close')}</Button>
          {row?.status === 'VALID' && row.paid !== row.amount && can('payment.edit') && (
            <Button type="primary" onClick={() => void navigate(`/payables?q=${row.code}&status=ALL`)}>
              {t('expense.goPay')}
            </Button>
          )}
        </div>
      }
    >
      {record.error ? (
        <Result status="warning" title={errorText(t, record.error.message)} />
      ) : !row ? (
        <Skeleton active />
      ) : (
        <>
          {row.status === 'VOID' && <Alert type="info" showIcon style={{ marginBottom: 16 }} title={t('finance.voidNote', { reason: row.voidReason, name: row.voidedByName })} />}
          <section className="form-card">
            <dl className="infos">
              <Info label={t('f.payee')}>{row.payeeName}</Info>
              <Info label={t('f.date')}>{row.date}</Info>
              <Info label={t('f.payBy')}>{row.dueDate}</Info>
              <Info label={t('f.amount')}>
                <Money strong value={row.amount} currency={row.currencyCode} />
              </Info>
              <Info label={t('payables.paid')}>
                <Money value={row.paid} currency={row.currencyCode} />
              </Info>
              {row.currencyCode !== row.baseCurrencyCode && (
                <Info label={`${t('sales.inBase')} (${row.rate})`}>
                  <Money value={row.baseAmount} currency={row.baseCurrencyCode} />
                </Info>
              )}
              <Info label={t('f.expenseTarget')}>{row.targetCode || t('expense.company')}</Info>
              <Info label={t('f.invoiceNo')}>{row.reference}</Info>
              <Info label={t('f.remark')}>{row.remark}</Info>
            </dl>
          </section>
          {can('payment.view') && (
            <div style={{ marginBottom: 16 }}>
              <PaymentRecords query={`expenseId=${id}`} target={id} />
            </div>
          )}
          <div className="panel">
            <AuditTable entries={history.data} loading={history.isPending} single />
          </div>
        </>
      )}
      {voiding && (
        <ReasonModal
          title={t('sales.voidTitle', { name: row!.code })}
          okText={t('act.void')}
          onClose={() => setVoiding(false)}
          send={(v) => api('POST', `/finance/expenses/${id}/void`, { version: row!.version, reason: v.reason })}
        />
      )}
    </Drawer>
  );
}
