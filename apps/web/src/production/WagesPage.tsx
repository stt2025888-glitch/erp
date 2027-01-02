import { useState } from 'react';
import { DeleteOutlined, DollarOutlined, PlusOutlined, PrinterOutlined } from '@ant-design/icons';
import { Alert, App, Button, Col, Drawer, Form, Input, InputNumber, Modal, Result, Row as GridRow, Select, Skeleton, Table, Tabs } from 'antd';
import { useQuery } from '@tanstack/react-query';
import dayjs from 'dayjs';
import { Link } from 'react-router';
import { CASH_PERMISSIONS, WAGE_STATUSES, wageSheetSchema, type AuditEntry, type WageStatus } from '@erp/shared';
import { api, newId, useCan, type Row } from '../api';
import { AuditTable } from '../AuditTable';
import { Money } from '../finance/common';
import { FailureAlert, useAction, useSubmit } from '../forms';
import { errorText, localName, useI18n } from '../i18n';
import { ListPage, OpenLink } from '../ListPage';
import { DateItem, localToday } from '../sales/common';
import { TotalsBox } from '../sales/SalesView';
import { Quantity, ReasonModal, signed } from '../stock/common';
import { grouped, Info, Monogram, TitleCell } from '../ui';
import { WorkerInput } from './Floor';
import { Rate } from './PieceRatesPage';

const TONES: Record<WageStatus, string> = { DRAFT: 'wait', CONFIRMED: 'on', VOID: 'off' };
function WageStatusTag({ status }: { status: WageStatus }) {
  const { t } = useI18n();
  return <span className={`status ${TONES[status]}`}>{t(`wage.status.${status}`)}</span>;
}
/** 整个月就写月份 */
const periodName = (r: Row) => (r.from.endsWith('-01') && r.to === dayjs(r.from).endOf('month').format('YYYY-MM-DD') ? r.from.slice(0, 7) : `${r.from} – ${r.to}`);

/** 计件工资:选一段时间,按报工和单价算出每个人的工资 */
export function WagesPage() {
  const { t } = useI18n();
  const can = useCan();
  return (
    <ListPage
      title={t('wages')}
      name={t('wage.name')}
      emptyText={t('wage.empty')}
      url="/wages"
      search={t('wage.search')}
      status={{ label: t('sales.notVoid'), options: [...WAGE_STATUSES.map((s) => ({ value: s, label: t(`wage.status.${s}`) })), { value: 'all', label: t('ui.all') }] }}
      tools={({ change }) => (
        <>
          <Link to="/piece-rates">
            <Button icon={<DollarOutlined />}>{t('piece-rates')}</Button>
          </Link>
          {can('wage.edit') && (
            <Button type="primary" icon={<PlusOutlined />} onClick={() => change({ open: 'new' }, false)}>
              {t('wage.new')}
            </Button>
          )}
        </>
      )}
      columns={() => [
        {
          title: t('wage-sheets'),
          render: (_, r) => (
            <OpenLink id={r.id}>
              <TitleCell title={periodName(r)} sub={[r.code, r.remark].filter(Boolean).join(' · ')} />
            </OpenLink>
          ),
        },
        { title: t('wage.workers'), width: 110, align: 'right', render: (_, r) => <span className="num">{r.workers}</span> },
        { title: t('wage.pay'), width: 180, align: 'right', render: (_, r) => r.total !== null && <Money value={r.total} currency={r.currencyCode} strong /> },
        { title: t('wage.payment'), width: 170, render: (_, r) => r.status === 'CONFIRMED' && (r.paidOn ? <span className="num nowrap">{t('wage.paidOn', { date: r.paidOn })}</span> : <span className="status wait">{t('wage.unpaid')}</span>) },
        { title: t('ui.status'), width: 130, render: (_, r) => <WageStatusTag status={r.status} /> },
      ]}
    >
      {(id, { open, close }) => (id === 'new' ? <SheetForm onSaved={open} onClose={close} /> : <SheetDrawer key={id} id={id} onClose={close} />)}
    </ListPage>
  );
}

/** 选日期,写另外加的和扣的 */
function SheetForm({ row, onSaved, onClose }: { row?: Row; onSaved: (id: string) => void; onClose: () => void }) {
  const { t } = useI18n();
  const [form] = Form.useForm();
  const [id] = useState(row?.id ?? newId);
  const { submit, busy, failure, clearErrors } = useSubmit(form);
  const month = dayjs(localToday());
  return (
    <Modal open width={720} title={t(row ? 'wage.editTitle' : 'wage.new')} okText={t(row ? 'act.save' : 'wage.new')} okButtonProps={{ loading: busy }} onOk={() => form.submit()} onCancel={onClose} mask={{ closable: false }}>
      <FailureAlert code={failure === 'validation' ? null : failure} />
      <Form
        form={form}
        layout="vertical"
        initialValues={row ?? { from: month.startOf('month').format('YYYY-MM-DD'), to: month.endOf('month').format('YYYY-MM-DD'), adjustments: [] }}
        onValuesChange={clearErrors}
        onFinish={async (v: Row) => {
          const saved = await submit(wageSheetSchema, v, () => (row ? api('PATCH', `/wages/${id}`, { ...v, version: row.version }) : api('POST', '/wages', { ...v, id })));
          if (saved) onSaved(id);
        }}
      >
        <GridRow gutter={16}>
          <Col span={12}>
            <DateItem name="from" label="ui.from" required />
          </Col>
          <Col span={12}>
            <DateItem name="to" label="ui.to" required />
          </Col>
        </GridRow>
        <Form.List name="adjustments">
          {(rows, { add, remove }) => (
            <Form.Item label={t('wage.adjust')} extra={t('wage.adjustHint')}>
              {rows.map((r) => (
                <div className="wage-row" key={r.key}>
                  <Form.Item name={[r.name, 'worker']}>
                    <WorkerInput aria-label={t('wage.person')} placeholder={t('wage.person')} />
                  </Form.Item>
                  <Form.Item name={[r.name, 'amount']}>
                    <InputNumber stringMode controls={false} aria-label={t('f.amount')} placeholder={t('f.amount')} />
                  </Form.Item>
                  <Form.Item name={[r.name, 'reason']}>
                    <Input aria-label={t('f.reason')} placeholder={t('f.reason')} maxLength={200} />
                  </Form.Item>
                  <Button type="text" icon={<DeleteOutlined />} aria-label={t('act.remove')} title={t('act.remove')} onClick={() => remove(r.name)} />
                </div>
              ))}
              <Button icon={<PlusOutlined />} onClick={() => add({})}>
                {t('wage.addAdjust')}
              </Button>
            </Form.Item>
          )}
        </Form.List>
        <Form.Item name="remark" label={t('f.remark')}>
          <Input maxLength={500} />
        </Form.Item>
      </Form>
    </Modal>
  );
}

function SheetDrawer({ id, onClose }: { id: string; onClose: () => void }) {
  const { t, locale } = useI18n();
  const { modal } = App.useApp();
  const can = useCan();
  const act = useAction();
  const canEdit = can('wage.edit');
  const canPay = canEdit && can('payment.edit') && CASH_PERMISSIONS.every((p) => can(p));
  const [asking, setAsking] = useState<'edit' | 'void' | 'pay' | null>(null);
  const path = `/wages/${id}`;
  const record = useQuery({ queryKey: ['wages', id], queryFn: () => api('GET', path), staleTime: 0 });
  const row = record.data;
  const draft = row?.status === 'DRAFT';
  const money = (v: string) => `${signed(v)} ${row!.currencyCode}`;
  const confirm = () =>
    modal.confirm({
      title: t('wage.confirmTitle', { n: row!.people.length, amount: money(row!.total) }),
      content: t('wage.confirmText'),
      okText: t('wage.confirm'),
      cancelText: t('act.cancel'),
      onOk: () => act(() => api('POST', `${path}/confirm`, { version: row!.version, total: row!.total })),
    });
  return (
    <Drawer
      open
      size={1000}
      className="record-drawer"
      onClose={onClose}
      title={row ? `${row.code} ${periodName(row)}` : ''}
      extra={row && <WageStatusTag status={row.status} />}
      footer={
        row && (
          <div className="drawer-foot">
            <div className="first">
              {canEdit && row.status !== 'VOID' && !row.payment && (
                <Button danger onClick={() => setAsking('void')}>
                  {t('act.void')}
                </Button>
              )}
            </div>
            <Button onClick={onClose}>{t('act.close')}</Button>
            {draft && canEdit && <Button onClick={() => setAsking('edit')}>{t('wage.editTitle')}</Button>}
            {row.status === 'CONFIRMED' && (
              <Button icon={<PrinterOutlined />} href={`/print/wages/${id}`} target="_blank">
                {t('wage.print')}
              </Button>
            )}
            {draft && canEdit && (
              <Button type="primary" disabled={row.noRate.length > 0 || row.people.length === 0} onClick={confirm}>
                {t('wage.confirm')}
              </Button>
            )}
            {row.status === 'CONFIRMED' && !row.payment && canPay && !row.total.startsWith('-') && row.total !== '0' && (
              <Button type="primary" onClick={() => setAsking('pay')}>
                {t('wage.doPay')}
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
                  {row.status === 'VOID' && <Alert type="info" showIcon style={{ marginBottom: 16 }} title={t('sales.voidNote', { note: row.voidReason })} />}
                  {row.noRate.length > 0 && (
                    <section className="form-card">
                      <h2>{t('piece-rates')}</h2>
                      <Alert type="warning" showIcon style={{ marginBottom: 14 }} title={t('wage.noRate', { n: row.noRate.length })} />
                      <Table<Row>
                        className="read-table"
                        size="small"
                        rowKey={(r) => `${r.productId}|${r.operation}`}
                        pagination={false}
                        dataSource={row.noRate}
                        scroll={{ x: 'max-content' }}
                        columns={[
                          { title: t('f.product'), render: (_, r) => <TitleCell title={localName(locale, r as { nameZh: string; nameEn: string })} sub={r.productCode} /> },
                          { title: t('f.operationName'), dataIndex: 'operation' },
                          { title: `${t('f.unitRate')} (${row.currencyCode})`, width: 260, render: (_, r) => <Rate row={r} /> },
                        ]}
                      />
                    </section>
                  )}
                  {draft && row.noWorker > 0 && <Alert type="warning" showIcon style={{ marginBottom: 16 }} title={t('wage.noWorker', { n: row.noWorker })} />}
                  {draft && row.earlier && <Alert type="info" showIcon style={{ marginBottom: 16 }} title={t('wage.earlier', { n: row.earlier.count, date: row.earlier.first })} />}
                  <section className="form-card">
                    <h2>{t('wage.people', { n: row.people.length })}</h2>
                    <Table<Row>
                      className="read-table"
                      size="small"
                      rowKey="worker"
                      pagination={false}
                      dataSource={row.people}
                      scroll={{ x: 'max-content' }}
                      locale={{ emptyText: t('wage.none') }}
                      expandable={{ expandRowByClick: true, rowExpandable: (p) => p.items.length > 0 || p.extra !== '0', expandedRowRender: (p) => <Details person={p} row={row} /> }}
                      columns={[
                        { title: t('wage.person'), render: (_, p) => <TitleCell mark={<Monogram text={p.worker} round />} title={p.worker} sub={t('wage.reports', { n: p.reports })} /> },
                        { title: t('wage.piece'), align: 'right', width: 150, render: (_, p) => <Money value={p.piece} /> },
                        { title: t('wage.extra'), align: 'right', width: 130, render: (_, p) => (p.extra === '0' ? <span className="muted">–</span> : <Money value={p.extra} />) },
                        { title: t('wage.pay'), align: 'right', width: 170, render: (_, p) => <Money value={p.total} currency={row.currencyCode} strong /> },
                      ]}
                    />
                    <TotalsBox rows={[]} total={money(row.total)} />
                    {draft && <p className="muted">{t('wage.live')}</p>}
                  </section>
                  <section className="form-card">
                    <h2>{t('sec.basic')}</h2>
                    <dl className="infos">
                      <Info label={t('wage.period')}>{`${row.from} – ${row.to}`}</Info>
                      <Info label={t('f.createdBy')}>{row.createdByName}</Info>
                      <Info label={t('wage.status.CONFIRMED')}>{row.confirmedByName}</Info>
                      <Info label={t('wage.payment')}>{row.payment && `${row.payment.date} ${row.payment.bank} ${row.payment.code}`}</Info>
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
      {asking === 'edit' && <SheetForm row={row!} onSaved={() => setAsking(null)} onClose={() => setAsking(null)} />}
      {asking === 'pay' && <PayModal row={row!} onClose={() => setAsking(null)} />}
      {asking === 'void' && (
        <ReasonModal title={t('sales.voidTitle', { name: row!.code })} text={draft ? undefined : t('wage.voidText')} okText={t('act.void')} onClose={() => setAsking(null)} send={(v) => api('POST', `${path}/void`, { version: row!.version, reason: v.reason })} />
      )}
    </Drawer>
  );
}

/** 一个人的明细:做了什么、多少件、单价,和另外加减的钱 */
function Details({ person, row }: { person: Row; row: Row }) {
  const { t, locale } = useI18n();
  const extras = row.adjustments.filter((a: Row) => a.worker === person.worker);
  return (
    <>
      <Table<Row>
        size="small"
        rowKey={(r) => `${r.productCode}|${r.operation}|${r.unitRate}`}
        pagination={false}
        showHeader={false}
        dataSource={person.items}
        columns={[
          { render: (_, r) => <TitleCell title={r.operation} sub={`${r.productCode} ${localName(locale, r as { nameZh: string; nameEn: string })}`} /> },
          { align: 'right', render: (_, r) => <Quantity value={r.quantity} unit={r.unitCode} /> },
          { align: 'right', render: (_, r) => (r.unitRate === null ? <span className="negative">{t('rate.none')}</span> : <span className="num nowrap">× {grouped(r.unitRate)}</span>) },
          { align: 'right', width: 170, render: (_, r) => r.amount !== null && <Money value={r.amount} /> },
        ]}
      />
      {extras.map((a: Row, i: number) => (
        <p key={i} className="wage-extra">
          <span>{a.reason}</span>
          <Money value={a.amount} />
        </p>
      ))}
    </>
  );
}

function PayModal({ row, onClose }: { row: Row; onClose: () => void }) {
  const { t } = useI18n();
  const [form] = Form.useForm();
  const [entryId] = useState(newId);
  const { submit, busy, failure, clearErrors } = useSubmit(form);
  const found = useQuery({ queryKey: ['options', 'payment-banks'], queryFn: () => api<Row[]>('GET', '/finance/options/banks') });
  const banks = (found.data ?? []).filter((b: Row) => b.active && b.currencyCode === row.currencyCode);
  return (
    <Modal open title={`${t('wage.doPay')} ${signed(row.total)} ${row.currencyCode}`} okText={t('act.save')} okButtonProps={{ loading: busy }} onOk={() => form.submit()} onCancel={onClose} mask={{ closable: false }}>
      <FailureAlert code={failure === 'validation' ? null : failure} />
      <p className="muted">{t('wage.payText')}</p>
      <Form
        form={form}
        layout="vertical"
        initialValues={{ date: localToday() }}
        onValuesChange={clearErrors}
        onFinish={async (v: Row) => {
          if (!v.accountId) return form.setFields([{ name: 'accountId', errors: [t('err.required')] }]);
          if (await submit(null, v, () => api('POST', `/wages/${row.id}/pay`, { ...v, entryId, version: row.version }))) onClose();
        }}
      >
        <DateItem name="date" label="f.date" required />
        <Form.Item name="accountId" label={t('f.payFrom')} required>
          <Select placeholder={t('ui.select')} options={banks.map((b: Row) => ({ value: b.id, label: `${b.code} ${b.bankName} (${b.currencyCode})` }))} />
        </Form.Item>
      </Form>
    </Modal>
  );
}

function History({ id }: { id: string }) {
  const history = useQuery({ queryKey: ['wages', id, 'history'], queryFn: () => api<AuditEntry[]>('GET', `/wages/${id}/history`), staleTime: 0 });
  return (
    <section className="form-card">
      <AuditTable entries={history.data} loading={history.isPending} single />
    </section>
  );
}
