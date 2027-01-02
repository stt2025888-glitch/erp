import { useState } from 'react';
import { CarryOutOutlined, LockOutlined } from '@ant-design/icons';
import { Alert, Button, Drawer, Form, Input, Modal, Result, Skeleton, Table } from 'antd';
import { useQuery } from '@tanstack/react-query';
import { Link } from 'react-router';
import type { AuditEntry } from '@erp/shared';
import { api, useCan, type Row } from '../api';
import { AuditTable } from '../AuditTable';
import { FailureAlert, useSubmit } from '../forms';
import { errorText, useI18n } from '../i18n';
import { ListPage, OpenLink } from '../ListPage';
import { DateItem } from '../sales/common';
import { SalesFiles } from '../sales/SalesFiles';
import { ReasonModal } from '../stock/common';
import { Info, TitleCell } from '../ui';
import { DateRange, Money, MoneyStatusTag } from './common';

export function PaymentsPage() {
  const { t } = useI18n();
  const can = useCan();
  const [locking, setLocking] = useState(false);
  return (
    <>
      <ListPage
        exportAs="payments"
        title={t('payments')}
        name={t('payment.name')}
        emptyText={t('payment.empty')}
        url="/finance/payments"
        search={t('payment.search')}
        status={{ label: t('finance.status.VALID'), options: [{ value: 'VOID', label: t('finance.status.VOID') }, { value: 'all', label: t('ui.all') }] }}
        filters={(tools) => <DateRange {...tools} />}
        tools={() =>
          can('period.lock') && (
            <>
              <Link to="/month-check">
                <Button icon={<CarryOutOutlined />}>{t('month-check')}</Button>
              </Link>
              <Button icon={<LockOutlined />} onClick={() => setLocking(true)}>
                {t('period.button')}
              </Button>
            </>
          )
        }
        columns={() => [
          {
            title: t('f.payee'),
            render: (_, r) => (
              <OpenLink id={r.id}>
                <TitleCell mark title={r.payeeName} sub={r.code} />
              </OpenLink>
            ),
          },
          { title: t('f.payDate'), width: 120, render: (_, r) => <span className="num nowrap">{r.date}</span> },
          { title: t('payment.for'), render: (_, r) => r.lines.map((l: Row) => l.code).slice(0, 3).join(', ') + (r.lines.length > 3 ? ' …' : '') },
          { title: t('f.amount'), align: 'right', render: (_, r) => <Money strong value={r.amount} currency={r.currencyCode} /> },
          { title: t('f.bankAccount'), dataIndex: 'bank' },
          { title: t('ui.status'), width: 110, render: (_, r) => <MoneyStatusTag status={r.status} /> },
        ]}
      >
        {(id, { close }) => <PaymentDrawer key={id} id={id} onClose={close} />}
      </ListPage>
      {locking && <PeriodModal onClose={() => setLocking(false)} />}
    </>
  );
}

function PaymentDrawer({ id, onClose }: { id: string; onClose: () => void }) {
  const { t } = useI18n();
  const can = useCan();
  const [voiding, setVoiding] = useState(false);
  const record = useQuery({ queryKey: ['finance', 'payment', id], queryFn: () => api('GET', `/finance/payments/${id}`) });
  const history = useQuery({ queryKey: ['finance', 'payment', id, 'history'], queryFn: () => api<AuditEntry[]>('GET', `/finance/payments/${id}/history`) });
  const row = record.data;
  return (
    <Drawer
      open
      size={860}
      className="record-drawer"
      onClose={onClose}
      title={row && `${row.code} ${row.payeeName}`}
      extra={row && <MoneyStatusTag status={row.status} />}
      footer={
        <div className="drawer-foot">
          <div className="first">
            {row?.status === 'VALID' && can('payment.edit') && (
              <Button danger onClick={() => setVoiding(true)}>
                {t('act.void')}
              </Button>
            )}
          </div>
          <Button onClick={onClose}>{t('act.close')}</Button>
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
              <Info label={t('f.payDate')}>{row.date}</Info>
              <Info label={t('f.amount')}>
                <Money strong value={row.amount} currency={row.currencyCode} />
              </Info>
              <Info label={t('f.bankFee')}>{row.bankFee === '0' ? '' : <Money value={row.bankFee} currency={row.currencyCode} />}</Info>
              {row.currencyCode !== row.baseCurrencyCode && (
                <>
                  <Info label={t('f.rate')}>{row.rate}</Info>
                  <Info label={t('sales.inBase')}>
                    <Money value={row.baseAmount} currency={row.baseCurrencyCode} />
                  </Info>
                </>
              )}
              <Info label={t('f.payFrom')}>{row.bank}</Info>
              <Info label={t('f.reference')}>{row.reference}</Info>
              <Info label={t('f.remark')}>{row.remark}</Info>
            </dl>
          </section>
          <section className="form-card">
            <h2>{t('payment.lines')}</h2>
            <Table<Row>
              size="small"
              rowKey="id"
              pagination={false}
              dataSource={row.lines}
              columns={[
                {
                  title: t('f.documentCode'),
                  render: (_, l) => <Link to={l.expenseId ? `/expenses?open=${l.expenseId}` : `/purchase-orders?open=${l.purchaseOrderId}`}>{l.code}</Link>,
                },
                { title: t('payment.amount'), align: 'right', render: (_, l) => <Money strong value={l.amount} currency={row.currencyCode} /> },
              ]}
            />
          </section>
          <SalesFiles kind="payments" row={row} canEdit={can('payment.edit')} />
          <div className="panel">
            <AuditTable entries={history.data} loading={history.isPending} single />
          </div>
        </>
      )}
      {voiding && (
        <ReasonModal
          title={t('sales.voidTitle', { name: row!.code })}
          text={t('payment.voidText')}
          okText={t('act.void')}
          onClose={() => setVoiding(false)}
          send={(v) => api('POST', `/finance/payments/${id}/void`, { version: row!.version, reason: v.reason })}
        />
      )}
    </Drawer>
  );
}

/** 锁账:这天和以前的出入库、付款和费用都不能再录 */
export function PeriodModal({ suggest, onClose }: { /** 先填好这一天 */ suggest?: string; onClose: () => void }) {
  const { t } = useI18n();
  const [form] = Form.useForm();
  const { submit, busy, failure, clearErrors } = useSubmit(form);
  const found = useQuery({ queryKey: ['finance', 'period'], queryFn: () => api('GET', '/finance/period'), refetchOnWindowFocus: false });
  const next: string | null | undefined = Form.useWatch('lockedThrough', form);
  const old: string | null | undefined = found.data?.lockedThrough;
  return (
    <Modal
      open
      title={t('period-lock')}
      okText={t('act.save')}
      okButtonProps={{ loading: busy, disabled: !found.data }}
      onOk={() => form.submit()}
      onCancel={onClose}
    >
      <FailureAlert code={failure === 'validation' ? null : failure} onReload={() => void found.refetch()} />
      <p>{t('period.text')}</p>
      {found.data && (
        <Form
          form={form}
          layout="vertical"
          initialValues={{ ...found.data, ...(suggest && { lockedThrough: suggest }) }}
          onValuesChange={clearErrors}
          onFinish={async (v: Row) => {
            if (await submit(null, v, () => api('PATCH', '/finance/period', { ...v, version: found.data!.version }))) onClose();
          }}
        >
          <DateItem name="lockedThrough" label="f.lockedThrough" />
          {old && (!next || next < old) && (
            <Form.Item name="reason" label={t('f.reason')} required extra={t('period.unlocking', { date: old })}>
              <Input />
            </Form.Item>
          )}
        </Form>
      )}
    </Modal>
  );
}
