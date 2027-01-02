import { useEffect, useState } from 'react';
import { DeleteOutlined, PrinterOutlined } from '@ant-design/icons';
import { Alert, App, AutoComplete, Button, Col, Drawer, Form, Input, InputNumber, Result, Row as GridRow, Skeleton, Table, Tabs } from 'antd';
import { useQuery } from '@tanstack/react-query';
import { Link, useLocation } from 'react-router';
import { fromInteger, PAYMENT_REQUEST_STATUSES, paymentRequestSchema, toInteger, type AuditEntry, type PaymentRequestStatus } from '@erp/shared';
import { api, newId, useCan, useMe, type Row } from '../api';
import { AuditTable } from '../AuditTable';
import { FailureAlert, useAction, useSubmit } from '../forms';
import { errorText, useI18n } from '../i18n';
import { ListPage, OpenLink } from '../ListPage';
import { RemoteSelect } from '../RemoteSelect';
import { DateItem, localToday } from '../sales/common';
import { TotalsBox } from '../sales/SalesView';
import { ReasonModal } from '../stock/common';
import { grouped, Info, TitleCell } from '../ui';
import { expenseNote, Money } from './common';
import { PaymentForm } from './PaymentForm';

const TONES: Record<PaymentRequestStatus, string> = { PENDING: 'wait', APPROVED: 'done', PAID: 'on', REJECTED: 'off', VOID: 'off' };
function RequestTag({ status }: { status: PaymentRequestStatus }) {
  const { t } = useI18n();
  return <span className={`status ${TONES[status]}`}>{t(`payreq.status.${status}`)}</span>;
}
const isAmount = (v: unknown): v is string => typeof v === 'string' && /^\d{1,14}(\.\d{1,4})?$/.test(v);

/** 付款申请:要付钱的人申请,老板批准,财务付款 */
export function PaymentRequestsPage() {
  const { t } = useI18n();
  return (
    <ListPage
      title={t('payment-requests')}
      name={t('payreq.name')}
      emptyText={t('payreq.empty')}
      url="/finance/requests"
      search={t('payreq.search')}
      newLabel={t('payreq.new')}
      status={{ label: t('sales.notVoid'), options: [...PAYMENT_REQUEST_STATUSES.map((s) => ({ value: s, label: t(`payreq.status.${s}`) })), { value: 'all', label: t('ui.all') }] }}
      columns={() => [
        {
          title: t('f.payee'),
          render: (_, r) => (
            <OpenLink id={r.id}>
              <TitleCell mark title={r.payeeName} sub={r.code} />
            </OpenLink>
          ),
        },
        { title: t('payment.for'), render: (_, r) => r.codes.slice(0, 3).join(', ') + (r.codes.length > 3 ? ' …' : '') },
        { title: t('payreq.payBy'), width: 140, render: (_, r) => <span className={`num nowrap${r.payBy && r.payBy < localToday() && ['PENDING', 'APPROVED'].includes(r.status) ? ' negative' : ''}`}>{r.payBy}</span> },
        { title: t('payreq.amount'), align: 'right', render: (_, r) => <Money strong value={r.amount} currency={r.currencyCode} /> },
        { title: t('payreq.requester'), width: 130, dataIndex: 'createdByName' },
        { title: t('ui.status'), width: 130, render: (_, r) => <RequestTag status={r.status} /> },
      ]}
    >
      {(id, { open, close }) => (id === 'new' ? <RequestForm onSaved={open} onClose={close} /> : <RequestDrawer key={id} id={id} onClose={close} />)}
    </ListPage>
  );
}

interface Target extends Row {
  id: string;
  active: boolean;
  code: string;
  payeeName: string;
}

function RequestForm({ onSaved, onClose }: { onSaved: (id: string) => void; onClose: () => void }) {
  const { t } = useI18n();
  const location = useLocation();
  const [form] = Form.useForm();
  const [id] = useState(newId);
  const { submit, busy, failure, clearErrors } = useSubmit(form);
  const [rows, setRows] = useState<Target[]>([]);
  // 从采购单或应付页面带过来的单据
  const given = (location.state as { targets?: string[] } | null)?.targets;
  const found = useQuery({ queryKey: ['options', 'payment-targets', given], queryFn: () => api<Target[]>('GET', `/finance/requests/targets?ids=${given!.join(',')}`), enabled: Boolean(given?.length) });
  const add = (list: Target[]) => {
    const fresh = list.filter((x) => !rows.some((r) => r.id === x.id));
    const next = [...rows, ...fresh];
    setRows(next);
    form.setFieldsValue({ lines: next.map((r, i) => ({ amount: form.getFieldValue(['lines', i, 'amount']) ?? r.suggested })) });
    const accounts = next[0]?.accounts ?? [];
    if (!form.getFieldValue('payeeAccount') && accounts.length === 1) form.setFieldsValue({ payeeAccount: accountText(accounts[0]) });
  };
  const remove = (i: number) => {
    const lines: Row[] = form.getFieldValue('lines') ?? [];
    setRows(rows.filter((_, n) => n !== i));
    form.setFieldsValue({ lines: lines.filter((_, n) => n !== i) });
  };
  useEffect(() => {
    if (found.data && rows.length === 0) add(found.data);
  }, [found.data]);
  const lines: Row[] = Form.useWatch('lines', { form, preserve: true }) ?? [];
  const first = rows[0];
  const total = fromInteger(rows.reduce((s, _, i) => s + (isAmount(lines[i]?.amount) ? toInteger(lines[i].amount, 4) : 0n), 0n), 4);
  const save = async (v: Row) => {
    const input = { ...v, id, lines: rows.map((r, i) => ({ targetId: r.id, amount: v.lines?.[i]?.amount ?? '' })) };
    if (await submit(paymentRequestSchema, input, () => api('POST', '/finance/requests', input))) onSaved(id);
  };
  return (
    <Drawer
      open
      size={960}
      className="record-drawer"
      onClose={onClose}
      mask={{ closable: false }}
      title={first ? `${t('payreq.new')} ${first.payeeName}` : t('payreq.new')}
      footer={
        <div className="drawer-foot">
          <div className="first" />
          <Button onClick={onClose}>{t('act.cancel')}</Button>
          <Button type="primary" loading={busy} disabled={rows.length === 0} onClick={() => form.submit()}>
            {t('payreq.new')}
          </Button>
        </div>
      }
    >
      <FailureAlert code={failure} />
      {found.data?.length === 0 && <Alert type="info" showIcon style={{ marginBottom: 16 }} title={t('payreq.none')} />}
      <Form form={form} layout="vertical" initialValues={{ date: localToday() }} onFinish={save} onValuesChange={clearErrors}>
        <section className="form-card">
          <h2>{t('payreq.lines')}</h2>
          <Form.Item extra={t('payreq.addHint')}>
            <RemoteSelect<Target>
              key={rows.length}
              url="/finance/requests/targets"
              params={first && { like: first.id }}
              aria-label={t('payreq.add')}
              placeholder={t('payreq.add')}
              style={{ width: '100%' }}
              onPick={(x) => add([x])}
              label={(x) => [x.code, x.payeeName, `${grouped(x.suggested)} ${x.currencyCode}`]}
            />
          </Form.Item>
          {rows.length > 0 && (
            <>
              <Table<Row>
                className="edit-table"
                size="small"
                rowKey="id"
                pagination={false}
                dataSource={rows}
                scroll={{ x: 'max-content' }}
                columns={[
                  { title: t('f.documentCode'), render: (_, r) => <TitleCell title={r.code} sub={r.kind === 'EXPENSE' ? expenseNote(t, r.note) : r.note} /> },
                  { title: t('f.total'), align: 'right', render: (_, r) => <span className="cell-text"><Money value={r.total} /></span> },
                  { title: t('payables.paid'), align: 'right', render: (_, r) => <span className="cell-text"><Money value={r.paid} /></span> },
                  { title: t('payables.owed'), align: 'right', render: (_, r) => <span className="cell-text"><Money value={r.owed} /></span> },
                  { title: t('payreq.left'), align: 'right', render: (_, r) => <span className="cell-text"><Money value={r.left} /></span> },
                  {
                    title: t('payreq.amount'),
                    width: 190,
                    render: (_, r, i) => (
                      <Form.Item name={['lines', i, 'amount']}>
                        <InputNumber aria-label={`${r.code} ${t('payreq.amount')}`} stringMode controls={false} suffix={<span className="muted">{r.currencyCode}</span>} />
                      </Form.Item>
                    ),
                  },
                  { width: 48, render: (_, __, i) => <Button type="text" icon={<DeleteOutlined />} aria-label={t('act.remove')} title={t('act.remove')} onClick={() => remove(i)} /> },
                ]}
              />
              <TotalsBox rows={[]} total={<span className="num">{`${grouped(total)} ${first!.currencyCode}`}</span>} />
            </>
          )}
        </section>
        <section className="form-card">
          <GridRow gutter={16}>
            <Col xs={12} md={6}>
              <DateItem name="date" label="f.date" required />
            </Col>
            <Col xs={12} md={6}>
              <DateItem name="payBy" label="payreq.payBy" />
            </Col>
            <Col xs={24} md={12}>
              <Form.Item name="payeeAccount" label={t('f.payeeAccount')}>
                <AutoComplete maxLength={300} options={(first?.accounts ?? []).map((a: Row) => ({ value: accountText(a) }))} />
              </Form.Item>
            </Col>
            <Col span={24}>
              <Form.Item name="remark" label={t('f.remark')}>
                <Input.TextArea autoSize={{ minRows: 1, maxRows: 5 }} maxLength={500} />
              </Form.Item>
            </Col>
          </GridRow>
        </section>
      </Form>
    </Drawer>
  );
}
const accountText = (a: Row) => [a.bankName, a.accountName, a.accountNo, a.swift, a.currencyCode].filter(Boolean).join(' ');

function RequestDrawer({ id, onClose }: { id: string; onClose: () => void }) {
  const { t } = useI18n();
  const { modal } = App.useApp();
  const can = useCan();
  const me = useMe().data!;
  const act = useAction();
  const [asking, setAsking] = useState<'REJECT' | 'VOID' | null>(null);
  const [paying, setPaying] = useState(false);
  const path = `/finance/requests/${id}`;
  const record = useQuery({ queryKey: ['finance', 'request', id], queryFn: () => api('GET', path), staleTime: 0 });
  const row = record.data;
  const approver = can('payment.approve');
  const amount = row && `${grouped(row.amount)} ${row.currencyCode}`;
  const approve = () =>
    modal.confirm({
      title: t('payreq.approveTitle', { name: row!.payeeName, amount: amount! }),
      content: t('payreq.approveText'),
      okText: t('payreq.approve'),
      cancelText: t('act.cancel'),
      onOk: () => act(() => api('POST', `${path}/status`, { version: row!.version, action: 'APPROVE' })),
    });
  return (
    <Drawer
      open
      size={960}
      className="record-drawer"
      onClose={onClose}
      title={row && `${row.code} ${row.payeeName}`}
      extra={row && <RequestTag status={row.status} />}
      footer={
        row && (
          <div className="drawer-foot">
            <div className="first">
              {['PENDING', 'APPROVED'].includes(row.status) && (approver || row.createdById === me.id) && (
                <Button danger onClick={() => setAsking('VOID')}>
                  {t('payreq.withdraw')}
                </Button>
              )}
            </div>
            <Button onClick={onClose}>{t('act.close')}</Button>
            {['PENDING', 'APPROVED', 'PAID'].includes(row.status) && (
              <Link to={`/print/payment-requests/${id}`} target="_blank">
                <Button icon={<PrinterOutlined />}>{t('sales.print')}</Button>
              </Link>
            )}
            {row.status === 'PENDING' && approver && (
              <>
                <Button danger onClick={() => setAsking('REJECT')}>
                  {t('payreq.reject')}
                </Button>
                <Button type="primary" onClick={approve}>
                  {t('payreq.approve')}
                </Button>
              </>
            )}
            {row.status === 'APPROVED' && can('payment.edit') && (
              <Button type="primary" onClick={() => setPaying(true)}>
                {t('payreq.pay')}
              </Button>
            )}
          </div>
        )
      }
    >
      {record.error ? (
        <Result status="warning" title={errorText(t, record.error.message)} />
      ) : !row ? (
        <Skeleton active />
      ) : (
        <Tabs
          items={[
            {
              key: 'details',
              label: t('ui.details'),
              children: (
                <>
                  {row.reviewedByName && (
                    <Alert
                      type={row.status === 'REJECTED' ? 'error' : row.status === 'VOID' ? 'info' : 'success'}
                      showIcon
                      style={{ marginBottom: 16 }}
                      title={[t(`payreq.status.${row.status as PaymentRequestStatus}`), row.reason].filter(Boolean).join('：')}
                      description={t('payreq.reviewedBy', { name: row.reviewedByName })}
                    />
                  )}
                  <section className="form-card">
                    <h2>{t('sec.basic')}</h2>
                    <dl className="infos">
                      <Info label={t('payreq.amount')}>
                        <Money strong value={row.amount} currency={row.currencyCode} />
                      </Info>
                      <Info label={t('payreq.payBy')}>{row.payBy}</Info>
                      <Info label={t('payreq.requester')}>{`${row.createdByName} ${row.date}`}</Info>
                      <Info label={t('f.paymentCode')}>{row.payment && (can('payment.view') ? <Link to={`/payments?open=${row.payment.id}`}>{`${row.payment.code} ${row.payment.date}`}</Link> : `${row.payment.code} ${row.payment.date}`)}</Info>
                      <Info label={t('f.payeeAccount')} wide>
                        {row.payeeAccount}
                      </Info>
                      <Info label={t('f.remark')} wide>
                        {row.remark}
                      </Info>
                    </dl>
                  </section>
                  <section className="form-card">
                    <h2>{t('payreq.lines')}</h2>
                    <Table<Row>
                      className="read-table"
                      size="small"
                      rowKey="id"
                      pagination={false}
                      dataSource={row.lines}
                      scroll={{ x: 'max-content' }}
                      columns={[
                        {
                          title: t('f.documentCode'),
                          render: (_, l) => (
                            <Link to={`/${l.kind === 'EXPENSE' ? 'expenses' : 'purchase-orders'}?open=${l.id}`}>
                              <TitleCell title={l.code} sub={l.kind === 'EXPENSE' ? expenseNote(t, l.note) : l.note} />
                            </Link>
                          ),
                        },
                        { title: t('f.total'), align: 'right', render: (_, l) => l.total && <Money value={l.total} /> },
                        { title: t('payables.received'), align: 'right', render: (_, l) => l.received && <Money value={l.received} /> },
                        { title: t('payables.paid'), align: 'right', render: (_, l) => l.paid && <Money value={l.paid} /> },
                        { title: t('payables.owed'), align: 'right', render: (_, l) => l.owed && <Money value={l.owed} /> },
                        { title: t('payreq.amount'), align: 'right', render: (_, l) => <Money strong value={l.amount} currency={row.currencyCode} /> },
                      ]}
                    />
                  </section>
                </>
              ),
            },
            { key: 'history', label: t('ui.history'), children: <History id={id} /> },
          ]}
        />
      )}
      {asking && (
        <ReasonModal
          title={t(asking === 'REJECT' ? 'payreq.rejectTitle' : 'payreq.withdrawTitle', { name: row!.code })}
          text={asking === 'VOID' ? t('payreq.withdrawText') : undefined}
          okText={t(asking === 'REJECT' ? 'payreq.reject' : 'payreq.withdraw')}
          onClose={() => setAsking(null)}
          send={(v) => api('POST', `${path}/status`, { version: row!.version, action: asking, reason: v.reason })}
        />
      )}
      {paying && <PaymentForm rows={row!.lines.map((l: Row) => ({ ...l, supplierId: row!.supplierId, payeeName: row!.payeeName, currencyCode: row!.currencyCode }))} requestId={id} onClose={() => setPaying(false)} />}
    </Drawer>
  );
}

function History({ id }: { id: string }) {
  const history = useQuery({ queryKey: ['finance', 'request', id, 'history'], queryFn: () => api<AuditEntry[]>('GET', `/finance/requests/${id}/history`), staleTime: 0 });
  return (
    <section className="form-card">
      <AuditTable entries={history.data} loading={history.isPending} single />
    </section>
  );
}
