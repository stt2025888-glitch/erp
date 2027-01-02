import { useState } from 'react';
import { DeleteOutlined, PlusOutlined, PrinterOutlined } from '@ant-design/icons';
import { Alert, App, Button, Col, Drawer, Form, Input, InputNumber, Modal, Result, Row as GridRow, Select, Skeleton, Table, Tabs } from 'antd';
import { useQuery } from '@tanstack/react-query';
import { Link, useNavigate } from 'react-router';
import { EXPENSE_CLAIM_TYPES, expenseClaimSchema, fromInteger, toInteger, type AuditEntry, type ExpenseType } from '@erp/shared';
import { api, newId, useCan, useMe, type Row } from '../api';
import { AuditTable } from '../AuditTable';
import { FailureAlert, useAction, useSubmit } from '../forms';
import { errorText, useI18n } from '../i18n';
import { ListPage, OpenLink } from '../ListPage';
import { SourceSelect } from '../master/fields';
import { RemoteSelect, type RemoteSelectProps } from '../RemoteSelect';
import { DateItem, localToday } from '../sales/common';
import { SalesFiles } from '../sales/SalesFiles';
import { TotalsBox } from '../sales/SalesView';
import { ReasonModal } from '../stock/common';
import { grouped, Info, TitleCell } from '../ui';
import { Money } from './common';

const STATES = { DRAFT: 'off', RETURNED: 'wait', PENDING: 'wait', UNPAID: 'done', PAID: 'on', VOID: 'off' } as const;
type State = keyof typeof STATES;
/** 批准以后再分付没付清 */
const stateOf = (r: Row): State => (r.status === 'APPROVED' ? (r.paid === r.amount ? 'PAID' : 'UNPAID') : r.status === 'DRAFT' && r.reason ? 'RETURNED' : r.status);
function ClaimTag({ row }: { row: Row }) {
  const { t } = useI18n();
  const state = stateOf(row);
  return <span className={`status ${STATES[state]}`}>{t(`bx.status.${state}`)}</span>;
}
const isAmount = (v: unknown): v is string => typeof v === 'string' && /^\d{1,14}(\.\d{1,4})?$/.test(v);

/** 报销:员工填,老板批准,财务付款 */
export function ExpenseClaimsPage() {
  const { t } = useI18n();
  const can = useCan();
  return (
    <ListPage
      title={t('expense-claims')}
      name={t('bx.name')}
      emptyText={t('bx.empty')}
      url="/finance/claims"
      search={t('bx.search')}
      newLabel={can('claim.edit') ? t('bx.new') : undefined}
      status={{
        label: t('sales.notVoid'),
        options: [
          ...(['DRAFT', 'RETURNED', 'PENDING', 'UNPAID'] as const).map((s) => ({ value: s, label: t(`bx.status.${s}`) })),
          { value: 'APPROVED', label: t('bx.allApproved') },
          { value: 'VOID', label: t('bx.status.VOID') },
          { value: 'all', label: t('ui.all') },
        ],
      }}
      columns={() => [
        {
          title: t('bx.person'),
          render: (_, r) => (
            <OpenLink id={r.id}>
              <TitleCell mark title={r.personName} sub={r.code} />
            </OpenLink>
          ),
        },
        { title: t('f.date'), width: 130, render: (_, r) => <span className="num nowrap">{r.date}</span> },
        { title: t('bx.purpose'), render: (_, r) => r.items.slice(0, 2).join('，') + (r.items.length > 2 ? ` … (${r.items.length})` : '') },
        { title: t('f.amount'), align: 'right', render: (_, r) => <Money strong value={r.amount} currency={r.currencyCode} /> },
        { title: t('ui.status'), width: 130, render: (_, r) => <ClaimTag row={r} /> },
      ]}
    >
      {(id, { open, close }) => (id === 'new' ? <ClaimForm onSaved={open} onClose={close} /> : <ClaimDrawer key={id} id={id} onClose={close} />)}
    </ListPage>
  );
}

type Order = { id: string; code: string; customerName: string; active: boolean };
const OrderPick = (props: RemoteSelectProps<Order>) => <RemoteSelect {...props} allowClear url="/finance/claims/options/orders" label={(x) => [x.code, x.customerName]} />;

function ClaimForm({ row, onSaved, onClose }: { row?: Row; onSaved: (id: string) => void; onClose: () => void }) {
  const { t } = useI18n();
  const can = useCan();
  const base = useMe().data!.company.baseCurrencyCode;
  const [form] = Form.useForm();
  const [id] = useState<string>(row?.id ?? newId);
  const { submit, busy, failure, clearErrors } = useSubmit(form);
  const lines: Row[] = Form.useWatch('lines', form) ?? [];
  const currency: string = Form.useWatch('currencyCode', form) ?? '';
  const total = fromInteger(lines.reduce((s, l) => s + (isAmount(l?.amount) ? toInteger(l.amount, 4) : 0n), 0n), 4);
  const line = (date = localToday()) => ({ id: newId(), date, type: 'TRAVEL' });
  const save = async (v: Row) => {
    const input = { ...v, lines: (v.lines ?? []).map((l: Row, i: number) => ({ ...l, id: form.getFieldValue(['lines', i, 'id']), orderId: l.orderId ?? null })) };
    if (await submit(expenseClaimSchema, input, () => (row ? api('PATCH', `/finance/claims/${id}`, { ...input, version: row.version }) : api('POST', '/finance/claims', { ...input, id })))) onSaved(id);
  };
  return (
    <Drawer
      open
      size={1040}
      className="record-drawer"
      onClose={onClose}
      mask={{ closable: false }}
      title={row ? `${row.code} ${row.personName}` : t('bx.new')}
      footer={
        <div className="drawer-foot">
          <div className="first" />
          <Button onClick={onClose}>{t('act.cancel')}</Button>
          <Button type="primary" loading={busy} onClick={() => form.submit()}>
            {t(row ? 'act.save' : 'bx.saveNext')}
          </Button>
        </div>
      }
    >
      <FailureAlert code={failure} />
      <Form form={form} layout="vertical" initialValues={row ?? { date: localToday(), currencyCode: base, lines: [line()] }} onFinish={save} onValuesChange={clearErrors}>
        <section className="form-card">
          <h2>{t('bx.lines')}</h2>
          <Form.List name="lines">
            {(rows, { add, remove }) => (
              <>
                <Table
                  className="edit-table"
                  size="small"
                  rowKey="key"
                  pagination={false}
                  dataSource={rows}
                  scroll={{ x: can('order.view') ? 960 : 760 }}
                  columns={[
                    { title: t('f.date'), width: 150, render: (_, r) => <DateItem name={[r.name, 'date']} label="f.date" bare /> },
                    {
                      title: t('f.expenseType'),
                      width: 150,
                      render: (_, r) => (
                        <Form.Item name={[r.name, 'type']}>
                          <Select aria-label={t('f.expenseType')} options={EXPENSE_CLAIM_TYPES.map((v) => ({ value: v, label: t(`expense.type.${v}`) }))} />
                        </Form.Item>
                      ),
                    },
                    {
                      title: t('bx.purpose'),
                      render: (_, r) => (
                        <Form.Item name={[r.name, 'description']}>
                          <Input aria-label={t('bx.purpose')} placeholder={r.name === 0 ? t('bx.purposeHint') : undefined} maxLength={200} />
                        </Form.Item>
                      ),
                    },
                    ...(can('order.view')
                      ? [
                          {
                            title: t('bx.forOrder'),
                            width: 200,
                            render: (_: unknown, r: { name: number }) => (
                              <Form.Item name={[r.name, 'orderId']}>
                                <OrderPick aria-label={t('bx.forOrder')} placeholder={t('expense.company')} />
                              </Form.Item>
                            ),
                          },
                        ]
                      : []),
                    {
                      title: t('f.amount'),
                      width: 140,
                      render: (_, r) => (
                        <Form.Item name={[r.name, 'amount']}>
                          <InputNumber aria-label={t('f.amount')} stringMode controls={false} />
                        </Form.Item>
                      ),
                    },
                    { width: 48, render: (_, r) => <Button type="text" icon={<DeleteOutlined />} aria-label={t('act.remove')} title={t('act.remove')} disabled={rows.length === 1} onClick={() => remove(r.name)} /> },
                  ]}
                />
                <Button icon={<PlusOutlined />} onClick={() => add(line(lines.at(-1)?.date))}>
                  {t('bx.addLine')}
                </Button>
              </>
            )}
          </Form.List>
          <TotalsBox rows={[]} total={<span className="num">{`${grouped(total)} ${currency}`}</span>} />
        </section>
        <section className="form-card">
          <GridRow gutter={16}>
            <Col xs={12} md={6}>
              <DateItem name="date" label="f.date" required />
            </Col>
            <Col xs={12} md={6}>
              <Form.Item name="currencyCode" label={t('f.currencyCode')} required>
                <SourceSelect source={{ lookup: 'currencies', by: 'code' }} />
              </Form.Item>
            </Col>
            <Col xs={24} md={12}>
              <Form.Item name="payeeAccount" label={t('bx.account')}>
                <Input maxLength={300} placeholder={t('bx.accountHint')} />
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

function ClaimDrawer({ id, onClose }: { id: string; onClose: () => void }) {
  const { t } = useI18n();
  const { modal } = App.useApp();
  const can = useCan();
  const me = useMe().data!;
  const act = useAction();
  const navigate = useNavigate();
  const [asking, setAsking] = useState<'REJECT' | 'VOID' | null>(null);
  const [approving, setApproving] = useState(false);
  const [editing, setEditing] = useState(false);
  const path = `/finance/claims/${id}`;
  const record = useQuery({ queryKey: ['finance', 'claim', id], queryFn: () => api('GET', path), staleTime: 0 });
  const files = useQuery({ queryKey: ['sales', 'expense-claims', 'files', id], queryFn: () => api<Row[]>('GET', `/sales-files/expense-claims/${id}`) });
  const row = record.data;
  if (editing && row) return <ClaimForm row={row} onSaved={() => setEditing(false)} onClose={() => setEditing(false)} />;
  const own = row?.personId === me.id;
  const approver = can('claim.approve');
  const send = (action: string, extra: Row = {}) => api('POST', `${path}/status`, { version: row!.version, action, ...extra });
  const submit = () =>
    modal.confirm({
      title: t('bx.submitTitle', { name: row!.code }),
      content: t(files.data?.length ? 'bx.submitText' : 'bx.submitNoFiles'),
      okText: t('bx.submit'),
      cancelText: t('act.cancel'),
      onOk: () => act(() => send('SUBMIT')),
    });
  return (
    <Drawer
      open
      size={960}
      className="record-drawer"
      onClose={onClose}
      title={row && `${row.code} ${row.personName}`}
      extra={row && <ClaimTag row={row} />}
      footer={
        row && (
          <div className="drawer-foot">
            <div className="first">
              {row.status !== 'VOID' && row.paid === '0' && (approver || (own && row.status === 'DRAFT')) && (
                <Button danger onClick={() => setAsking('VOID')}>
                  {t('act.void')}
                </Button>
              )}
            </div>
            <Button onClick={onClose}>{t('act.close')}</Button>
            {['PENDING', 'APPROVED'].includes(row.status) && (
              <Link to={`/print/expense-claims/${id}`} target="_blank">
                <Button icon={<PrinterOutlined />}>{t('sales.print')}</Button>
              </Link>
            )}
            {own && row.status === 'PENDING' && <Button onClick={() => void act(() => send('WITHDRAW'))}>{t('bx.withdraw')}</Button>}
            {own && row.status === 'DRAFT' && can('claim.edit') && (
              <>
                <Button onClick={() => setEditing(true)}>{t('act.edit')}</Button>
                <Button type="primary" onClick={submit}>
                  {t('bx.submit')}
                </Button>
              </>
            )}
            {approver && row.status === 'PENDING' && (
              <>
                <Button danger onClick={() => setAsking('REJECT')}>
                  {t('bx.reject')}
                </Button>
                <Button type="primary" onClick={() => setApproving(true)}>
                  {t('bx.approve')}
                </Button>
              </>
            )}
            {stateOf(row) === 'UNPAID' && can('payment.edit') && (
              <Button type="primary" onClick={() => void navigate(`/payables?q=${encodeURIComponent(row.personName)}`)}>
                {t('bx.goPay')}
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
                  {stateOf(row) === 'RETURNED' && <Alert type="warning" showIcon style={{ marginBottom: 16 }} title={t('bx.returned', { reason: row.reason })} description={t('bx.by', { name: row.reviewedByName })} />}
                  {row.status === 'VOID' && <Alert type="info" showIcon style={{ marginBottom: 16 }} title={t('finance.voidNote', { reason: row.reason, name: row.reviewedByName })} />}
                  <section className="form-card">
                    <h2>{t('bx.lines')}</h2>
                    <Table<Row>
                      className="read-table"
                      size="small"
                      rowKey="id"
                      pagination={false}
                      dataSource={row.lines}
                      scroll={{ x: 'max-content' }}
                      columns={[
                        { title: t('f.date'), render: (_, l) => <span className="num nowrap">{l.date}</span> },
                        { title: t('bx.purpose'), render: (_, l) => <TitleCell title={l.description} sub={t(`expense.type.${l.type as ExpenseType}`)} /> },
                        { title: t('bx.forOrder'), render: (_, l) => l.orderCode || <span className="muted">{t('expense.company')}</span> },
                        ...(row.status === 'APPROVED' ? [{ title: t('bx.expense'), render: (_: unknown, l: Row) => (can('expense.view') ? <Link to={`/expenses?open=${l.expense.id}`}>{l.expense.code}</Link> : l.expense.code) }] : []),
                        { title: t('f.amount'), align: 'right', render: (_, l) => <Money strong value={l.amount} /> },
                      ]}
                    />
                    <TotalsBox rows={row.paid === '0' ? [] : [[t('payables.paid'), grouped(row.paid)]]} total={<span className="num">{`${grouped(row.amount)} ${row.currencyCode}`}</span>} />
                  </section>
                  <SalesFiles kind="expense-claims" row={row} canEdit={own && ['DRAFT', 'PENDING'].includes(row.status) && can('claim.edit')} />
                  <section className="form-card">
                    <dl className="infos">
                      <Info label={t('bx.person')}>{row.personName}</Info>
                      <Info label={t('f.date')}>{row.date}</Info>
                      <Info label={t('bx.account')} wide>
                        {row.payeeAccount}
                      </Info>
                      <Info label={t('f.remark')} wide>
                        {row.remark}
                      </Info>
                    </dl>
                  </section>
                </>
              ),
            },
            { key: 'history', label: t('ui.history'), children: <History id={id} /> },
          ]}
        />
      )}
      {approving && <ApproveModal row={row!} send={(date) => send('APPROVE', { date })} onClose={() => setApproving(false)} />}
      {asking && (
        <ReasonModal
          title={t(asking === 'REJECT' ? 'bx.rejectTitle' : 'sales.voidTitle', { name: row!.code })}
          text={t(asking === 'REJECT' ? 'bx.rejectText' : 'bx.voidText')}
          okText={t(asking === 'REJECT' ? 'bx.reject' : 'act.void')}
          onClose={() => setAsking(null)}
          send={(v) => send(asking, { reason: v.reason })}
        />
      )}
    </Drawer>
  );
}

function ApproveModal({ row, send, onClose }: { row: Row; send: (date: string) => Promise<unknown>; onClose: () => void }) {
  const { t } = useI18n();
  const [form] = Form.useForm();
  const { submit, busy, failure } = useSubmit(form);
  return (
    <Modal open title={t('bx.approveTitle', { name: row.personName, amount: `${grouped(row.amount)} ${row.currencyCode}` })} okText={t('bx.approve')} okButtonProps={{ loading: busy }} onOk={() => form.submit()} onCancel={onClose}>
      <FailureAlert code={failure === 'validation' ? null : failure} />
      <p>{t('bx.approveText', { name: row.personName })}</p>
      <Form form={form} layout="vertical" initialValues={{ date: localToday() }} onFinish={async (v: Row) => (await submit(null, v, () => send(v.date))) && onClose()}>
        <DateItem name="date" label="bx.costDate" required />
      </Form>
    </Modal>
  );
}

function History({ id }: { id: string }) {
  const history = useQuery({ queryKey: ['finance', 'claim', id, 'history'], queryFn: () => api<AuditEntry[]>('GET', `/finance/claims/${id}/history`), staleTime: 0 });
  return (
    <section className="form-card">
      <AuditTable entries={history.data} loading={history.isPending} single />
    </section>
  );
}
