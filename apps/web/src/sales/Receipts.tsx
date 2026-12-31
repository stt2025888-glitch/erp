import { useState } from 'react';
import { PlusOutlined } from '@ant-design/icons';
import { Button, Col, Form, Input, InputNumber, Modal, Result, Row as GridRow, Select, Skeleton, Table } from 'antd';
import { useQuery } from '@tanstack/react-query';
import { compareDecimal, receiptSchema, text } from '@erp/shared';
import { z } from 'zod';
import { api, newId, useCan, type Row } from '../api';
import { FailureAlert, useSubmit } from '../forms';
import { errorText, useI18n } from '../i18n';
import { grouped } from '../ui';
import { DateItem, localToday } from './common';

const voidSchema = z.object({ reason: text(500) });

/** 一张订单的收款:应收、已收、未收,和每一笔 */
export function Receipts({ order }: { order: Row }) {
  const { t } = useI18n();
  const canEdit = useCan()('order.receipt');
  const [adding, setAdding] = useState(false);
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
  const depositDue = s.deposit !== '0' && compareDecimal(s.received, s.deposit) < 0;
  return (
    <>
      <section className="form-card">
        <div className="home-head">
          <h2>{t('receipt.title')}</h2>
          {canEdit && (
            <Button type="primary" icon={<PlusOutlined />} onClick={() => setAdding(true)}>
              {t('receipt.new')}
            </Button>
          )}
        </div>
        <dl className="infos receipt-sums num">
          <div>
            <dt>{t('receipt.total')}</dt>
            <dd>{money(s.total)}</dd>
          </div>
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
            <dd>{money(s.received)}</dd>
          </div>
          <div>
            <dt>{t(over ? 'receipt.over' : 'receipt.outstanding')}</dt>
            <dd>
              <b>{money(s.outstanding.replace('-', ''))}</b>
            </dd>
          </div>
        </dl>
        {s.items.length === 0 ? (
          <p className="muted">{t('receipt.none')}</p>
        ) : (
          <Table<Row>
            className="read-table"
            size="small"
            rowKey="id"
            pagination={false}
            scroll={{ x: 'max-content' }}
            dataSource={s.items}
            rowClassName={(r) => (r.status === 'VOID' ? 'voided' : '')}
            columns={[
              { title: t('receipt.date'), width: 120, render: (_, r) => <span className="num nowrap">{r.date}</span> },
              {
                title: t('f.amount'),
                align: 'right',
                render: (_, r) => (
                  <span className="num nowrap">
                    <b>{money(r.amount)}</b>
                    {r.bankFee !== '0' && <small className="muted block">{t('receipt.feeLine', { fee: grouped(r.bankFee) })}</small>}
                  </span>
                ),
              },
              { title: t('f.bankAccountId'), dataIndex: 'bank' },
              {
                title: t('f.reference'),
                render: (_, r) => (
                  <>
                    {[r.reference, r.remark].filter(Boolean).join(' · ')}
                    {r.sameReference.length > 0 && <small className="late block">{t('receipt.sameReference', { codes: r.sameReference.join(t('ui.comma')) })}</small>}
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
      {adding && <NewReceipt order={order} summary={s} onClose={() => setAdding(false)} />}
      {voiding && <VoidReceipt receipt={voiding} onClose={() => setVoiding(null)} />}
    </>
  );
}

function NewReceipt({ order, summary, onClose }: { order: Row; summary: Row; onClose: () => void }) {
  const { t } = useI18n();
  const [form] = Form.useForm();
  const [id] = useState(newId);
  const { submit, busy, failure, clearErrors } = useSubmit(form);
  const banks = useQuery({ queryKey: ['options', 'banks', 'orders'], queryFn: () => api<Row[]>('GET', '/sales/orders/options/banks') }).data;
  const usable = (banks ?? []).filter((b) => b.active);
  // 能直接点的金额:定金还差多少、一共还差多少。金额由后端算好,这里只在一分钱都没收时给定金
  const quick = [
    ...(summary.received === '0' && summary.deposit !== '0' && summary.deposit !== summary.total
      ? [{ name: t('receipt.fillDeposit'), value: summary.deposit }]
      : []),
    ...(!summary.outstanding.startsWith('-') && summary.outstanding !== '0' ? [{ name: t('receipt.fillRest'), value: summary.outstanding }] : []),
  ];
  // 等账户读到了再显示,才能默认选上订单的收款账户
  if (!banks) return null;
  return (
    <Modal open title={t('receipt.newTitle', { name: order.code })} okText={t('act.save')} okButtonProps={{ loading: busy }} onOk={() => form.submit()} onCancel={onClose}>
      <FailureAlert code={failure === 'validation' ? null : failure} />
      <Form
        form={form}
        layout="vertical"
        initialValues={{ date: localToday(), bankAccountId: usable.some((b) => b.id === order.bankAccountId) ? order.bankAccountId : null }}
        onValuesChange={clearErrors}
        onFinish={async (v: Row) => {
          if (await submit(receiptSchema, v, () => api('POST', '/sales-receipts', { ...v, id, documentId: order.id }))) onClose();
        }}
      >
        <GridRow gutter={16}>
          <Col span={12}>
            <DateItem name="date" label="receipt.date" required />
          </Col>
          <Col span={12}>
            <Form.Item
              name="amount"
              label={`${t('receipt.amount')} (${summary.currencyCode})`}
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
            <Form.Item name="bankFee" label={`${t('f.bankFee')} (${summary.currencyCode})`} extra={t('receipt.feeHint')}>
              <InputNumber stringMode controls={false} style={{ width: '100%' }} />
            </Form.Item>
          </Col>
          <Col span={12}>
            <Form.Item name="reference" label={t('f.reference')}>
              <Input />
            </Form.Item>
          </Col>
          <Col span={24}>
            <Form.Item name="bankAccountId" label={t('f.bankAccountId')} normalize={(v?: string) => v ?? null}>
              <Select
                allowClear
                placeholder={t('ui.select')}
                options={usable.map((b) => ({ value: b.id, label: `${b.code} ${b.bankName} (${b.currencyCode})` }))}
              />
            </Form.Item>
          </Col>
          <Col span={24}>
            <Form.Item name="remark" label={t('f.remark')} style={{ marginBottom: 0 }}>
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
      title={t('receipt.voidTitle', { amount: `${grouped(receipt.amount)} ${receipt.currencyCode}`, date: receipt.date })}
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
          if (await submit(voidSchema, v, () => api('POST', `/sales-receipts/${receipt.id}/void`, { ...v, version: receipt.version }))) onClose();
        }}
      >
        <Form.Item name="reason" label={t('f.reason')} required>
          <Input.TextArea autoFocus autoSize={{ minRows: 2, maxRows: 6 }} maxLength={500} />
        </Form.Item>
      </Form>
    </Modal>
  );
}
