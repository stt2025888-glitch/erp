import { useState } from 'react';
import { PlusOutlined, RollbackOutlined } from '@ant-design/icons';
import { Button, Col, Form, Input, InputNumber, Modal, Result, Row as GridRow, Select, Skeleton, Table } from 'antd';
import { useQuery } from '@tanstack/react-query';
import { compareDecimal, receiptSchema, refundSchema, text } from '@erp/shared';
import { z } from 'zod';
import { api, newId, useCan, type Row } from '../api';
import { FailureAlert, useSubmit } from '../forms';
import { errorText, useI18n } from '../i18n';
import { grouped } from '../ui';
import { DateItem, localToday } from './common';

const voidSchema = z.object({ reason: text(500) });

type Kind = 'receipt' | 'refund';

/** 一张订单的收款:应收、已收、未收,和每一笔收款、退款 */
export function Receipts({ order }: { order: Row }) {
  const { t } = useI18n();
  const canEdit = useCan()('order.receipt');
  const [adding, setAdding] = useState<Kind | null>(null);
  const [voiding, setVoiding] = useState<Row | null>(null);
  const query = useQuery({
    queryKey: ['sales', 'receipts', order.id],
    queryFn: () => api('GET', `/sales-receipts/order/${order.id}`),
    staleTime: 0,
  });
  if (query.error) return <Result status="warning" title={errorText(t, query.error.message)} />;
  const s = query.data;
  if (!s) return <Skeleton active />;
  const money = (v: string) => `${grouped(v)} ${s.currencyCode}`;
  const over = s.outstanding.startsWith('-');
  const rows: Row[] = [...s.items.map((r: Row) => ({ ...r, kind: 'receipt' })), ...s.refunds.map((r: Row) => ({ ...r, kind: 'refund' }))].sort(
    (a, b) => a.date.localeCompare(b.date) || a.createdAt.localeCompare(b.createdAt),
  );
  const depositDue = s.deposit !== '0' && compareDecimal(s.received, s.deposit) < 0;
  return (
    <>
      <section className="form-card">
        <div className="home-head">
          <h2>{t('receipt.title')}</h2>
          {canEdit && (
            <span className="tags">
              {s.received !== '0' && (
                <Button icon={<RollbackOutlined />} onClick={() => setAdding('refund')}>
                  {t('refund.new')}
                </Button>
              )}
              <Button type="primary" icon={<PlusOutlined />} onClick={() => setAdding('receipt')}>
                {t('receipt.new')}
              </Button>
            </span>
          )}
        </div>
        <dl className="infos receipt-sums num">
          <div>
            <dt>{t('receipt.total')}</dt>
            <dd>{money(s.total)}</dd>
          </div>
          {s.payable !== s.total && (
            <div>
              <dt>{t('receipt.invoiced')}</dt>
              <dd>{money(s.payable)}</dd>
            </div>
          )}
          {s.deposit !== '0' && (
            <div>
              <dt>{t('receipt.deposit', { percent: s.depositPercent })}</dt>
              <dd>
                {money(s.deposit)} <span className={`code-chip${depositDue ? ' warn' : ''}`}>{t(depositDue ? 'receipt.depositDue' : 'receipt.depositPaid')}</span>
              </dd>
            </div>
          )}
          <div>
            <dt>{t('receipt.received')}</dt>
            <dd>
              {money(s.received)}
              {s.refunded !== '0' && <small className="muted block">{t('refund.deducted', { amount: money(s.refunded) })}</small>}
            </dd>
          </div>
          {s.credited !== '0' && (
            <div>
              <dt>{t('customer-returns')}</dt>
              <dd>{money(s.credited)}</dd>
            </div>
          )}
          <div>
            <dt>{t(over ? 'receipt.over' : 'receipt.outstanding')}</dt>
            <dd>
              <b>{money(s.outstanding.replace('-', ''))}</b>
              {s.dueDate && <small className="muted block">{t('receipt.dueOn', { date: s.dueDate })}</small>}
              {s.overdue !== '0' && <small className="block negative">{t('receipt.late', { amount: money(s.overdue) })}</small>}
            </dd>
          </div>
        </dl>
        {rows.length === 0 ? (
          <p className="muted">{t('receipt.none')}</p>
        ) : (
          <Table<Row>
            className="read-table"
            size="small"
            rowKey="id"
            pagination={false}
            scroll={{ x: 'max-content' }}
            dataSource={rows}
            rowClassName={(r) => (r.status === 'VOID' ? 'voided' : '')}
            columns={[
              { title: t('receipt.date'), width: 120, render: (_, r) => <span className="num nowrap">{r.date}</span> },
              {
                title: t('f.amount'),
                align: 'right',
                render: (_, r) => (
                  <span className="num nowrap">
                    {r.kind === 'refund' && <span className="code-chip warn">{t('refund.mark')}</span>} <b>{`${r.kind === 'refund' ? '−' : ''}${money(r.amount)}`}</b>
                    {r.bankFee !== '0' && <small className="muted block">{t(r.kind === 'refund' ? 'refund.feeLine' : 'receipt.feeLine', { fee: grouped(r.bankFee) })}</small>}
                  </span>
                ),
              },
              { title: t('f.bankAccountId'), dataIndex: 'bank' },
              {
                title: t('f.reference'),
                render: (_, r) => (
                  <>
                    {[r.reference, r.remark ?? r.reason].filter(Boolean).join(' · ')}
                    {r.splitWith?.length > 0 && <small className="muted block">{t('receipt.splitWith', { codes: r.splitWith.join(t('ui.comma')) })}</small>}
                    {r.sameReference?.length > 0 && <small className="late block">{t('receipt.sameReference', { codes: r.sameReference.join(t('ui.comma')) })}</small>}
                  </>
                ),
              },
              {
                title: t('receipt.by'),
                render: (_, r) => (r.status === 'VOID' ? t('receipt.voided', { name: r.voidedByName, reason: r.voidReason }) : r.createdByName),
              },
              ...(canEdit
                ? [
                    {
                      title: '',
                      width: 80,
                      render: (_: unknown, r: Row) =>
                        r.status === 'VALID' && (
                          <Button type="link" danger size="small" onClick={() => setVoiding(r)}>
                            {t('act.void')}
                          </Button>
                        ),
                    },
                  ]
                : []),
            ]}
          />
        )}
      </section>
      {adding && <NewReceipt kind={adding} order={order} summary={s} onClose={() => setAdding(null)} />}
      {voiding && <VoidReceipt receipt={voiding} onClose={() => setVoiding(null)} />}
    </>
  );
}

function NewReceipt({ kind, order, summary, onClose }: { kind: Kind; order: Row; summary: Row; onClose: () => void }) {
  const { t } = useI18n();
  const [form] = Form.useForm();
  const [id] = useState(newId);
  const { submit, busy, failure, clearErrors } = useSubmit(form);
  const banks = useQuery({ queryKey: ['options', 'banks', 'orders'], queryFn: () => api<Row[]>('GET', '/sales/orders/options/banks') }).data;
  const usable = (banks ?? []).filter((b) => b.active);
  const refund = kind === 'refund';
  // 能直接点的金额:定金还差多少、一共还差多少;退款是多收了多少、全部已收。金额由后端算好,这里只在一分钱都没收时给定金
  const quick = refund
    ? [
        ...(summary.outstanding.startsWith('-') ? [{ name: t('receipt.over'), value: summary.outstanding.slice(1) }] : []),
        { name: t('refund.fillAll'), value: summary.received },
      ]
    : [
    ...(summary.received === '0' && summary.deposit !== '0' && summary.deposit !== summary.total
      ? [{ name: t('receipt.fillDeposit'), value: summary.deposit }]
      : []),
    ...(!summary.outstanding.startsWith('-') && summary.outstanding !== '0' ? [{ name: t('receipt.fillRest'), value: summary.outstanding }] : []),
  ];
  // 等账户读到了再显示,才能默认选上订单的收款账户
  if (!banks) return null;
  return (
    <Modal open title={t(refund ? 'refund.newTitle' : 'receipt.newTitle', { name: order.code })} okText={t('act.save')} okButtonProps={{ loading: busy }} onOk={() => form.submit()} onCancel={onClose}>
      <FailureAlert code={failure === 'validation' ? null : failure} />
      <Form
        form={form}
        layout="vertical"
        initialValues={{ date: localToday(), bankAccountId: usable.some((b) => b.id === order.bankAccountId) ? order.bankAccountId : null }}
        onValuesChange={clearErrors}
        onFinish={async (v: Row) => {
          if (await submit(refund ? refundSchema : receiptSchema, v, () => api('POST', refund ? '/sales-receipts/refunds' : '/sales-receipts', { ...v, id, documentId: order.id }))) onClose();
        }}
      >
        <GridRow gutter={16}>
          <Col span={12}>
            <DateItem name="date" label={refund ? 'refund.date' : 'receipt.date'} required />
          </Col>
          <Col span={12}>
            <Form.Item
              name="amount"
              label={`${t(refund ? 'refund.amount' : 'receipt.amount')} (${summary.currencyCode})`}
              required
              extra={quick.map((q) => (
                <Button
                  key={q.name}
                  type="link"
                  size="small"
                  className="last-price num"
                  onClick={() => {
                    form.setFieldValue('amount', q.value);
                    clearErrors({ amount: q.value });
                  }}
                >
                  {q.name} {grouped(q.value)}
                </Button>
              ))}
            >
              <InputNumber stringMode controls={false} style={{ width: '100%' }} autoFocus />
            </Form.Item>
          </Col>
          <Col span={12}>
            <Form.Item name="bankFee" label={`${t('f.bankFee')} (${summary.currencyCode})`} extra={t(refund ? 'refund.feeHint' : 'receipt.feeHint')}>
              <InputNumber stringMode controls={false} style={{ width: '100%' }} />
            </Form.Item>
          </Col>
          <Col span={12}>
            <Form.Item name="reference" label={t('f.reference')}>
              <Input />
            </Form.Item>
          </Col>
          <Col span={24}>
            <Form.Item name="bankAccountId" label={t(refund ? 'refund.bank' : 'f.bankAccountId')} normalize={(v?: string) => v ?? null}>
              <Select
                allowClear
                placeholder={t('ui.select')}
                options={usable.map((b) => ({ value: b.id, label: `${b.code} ${b.bankName} (${b.currencyCode})` }))}
              />
            </Form.Item>
          </Col>
          <Col span={24}>
            <Form.Item name={refund ? 'reason' : 'remark'} label={t(refund ? 'refund.reason' : 'f.remark')} required={refund} style={{ marginBottom: 0 }}>
              <Input />
            </Form.Item>
          </Col>
        </GridRow>
      </Form>
    </Modal>
  );
}

function VoidReceipt({ receipt, onClose }: { receipt: Row; onClose: () => void }) {
  const { t } = useI18n();
  const [form] = Form.useForm();
  const { submit, busy, failure } = useSubmit(form);
  return (
    <Modal
      open
      title={t(receipt.kind === 'refund' ? 'refund.voidTitle' : 'receipt.voidTitle', { amount: `${grouped(receipt.amount)} ${receipt.currencyCode}`, date: receipt.date })}
      okText={t('act.void')}
      okButtonProps={{ danger: true, loading: busy }}
      onOk={() => form.submit()}
      onCancel={onClose}
    >
      <FailureAlert code={failure === 'validation' ? null : failure} />
      <p>{t('receipt.voidText')}</p>
      <Form
        form={form}
        layout="vertical"
        onFinish={async (v: Row) => {
          if (await submit(voidSchema, v, () => api('POST', `/sales-receipts/${receipt.kind === 'refund' ? 'refunds/' : ''}${receipt.id}/void`, { ...v, version: receipt.version }))) onClose();
        }}
      >
        <Form.Item name="reason" label={t('f.reason')} required>
          <Input.TextArea autoFocus autoSize={{ minRows: 2, maxRows: 6 }} maxLength={500} />
        </Form.Item>
      </Form>
    </Modal>
  );
}
