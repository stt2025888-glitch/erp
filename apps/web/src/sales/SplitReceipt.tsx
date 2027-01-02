import { useState } from 'react';
import { Alert, Col, Form, Input, InputNumber, Modal, Row as GridRow, Segmented, Select, Table } from 'antd';
import { useQuery } from '@tanstack/react-query';
import { addDecimal, receiptBatchSchema, splitPayment, subtractDecimal } from '@erp/shared';
import { api, newId, type Row } from '../api';
import { FailureAlert, useSubmit } from '../forms';
import { useI18n } from '../i18n';
import { grouped } from '../ui';
import { CustomerSelect, DateItem, localToday } from './common';

/** 客户付了一笔钱,分给他的一张或几张订单 */
export function SplitReceipt({ customerId: initial, onClose }: { customerId: string | null; onClose: () => void }) {
  const { t } = useI18n();
  const [form] = Form.useForm();
  const { submit, busy, failure, clearErrors } = useSubmit(form);
  const [customerId, setCustomerId] = useState(initial);
  const [currency, setCurrency] = useState<string | null>(null);
  const [ids] = useState(() => new Map<string, string>());
  const orders = useQuery({
    queryKey: ['sales', 'receivables', 'split', customerId],
    queryFn: () => api<{ items: Row[] }>('GET', `/sales-receipts?pageSize=50&customerId=${customerId}`),
    enabled: customerId !== null,
  });
  const banks = useQuery({ queryKey: ['options', 'banks', 'orders'], queryFn: () => api<Row[]>('GET', '/sales/orders/options/banks') }).data;
  const open = (orders.data?.items ?? []).filter((o) => !o.outstanding.startsWith('-') && o.outstanding !== '0');
  const currencies = [...new Set(open.map((o) => o.currencyCode as string))];
  const code = currency && currencies.includes(currency) ? currency : currencies[0];
  const rows = open.filter((o) => o.currencyCode === code);
  const shares: Record<string, string | null> = Form.useWatch('shares', form) ?? {};
  const amount: string | null = Form.useWatch('amount', form) ?? null;
  const assigned = rows.reduce((sum, r) => addDecimal(sum, shares[r.id] || '0'), '0');
  const diff = subtractDecimal(amount || '0', assigned);

  const fill = (total: string | null) => {
    const { shares: list } = splitPayment(total || '0', rows.map((r) => r.outstanding));
    form.setFieldValue('shares', Object.fromEntries(rows.map((r, i) => [r.id, list[i] === '0' ? null : list[i]])));
  };
  const save = async (v: Row) => {
    const picked = rows.filter((r) => shares[r.id] && shares[r.id] !== '0');
    const idOf = (documentId: string) => ids.get(documentId) ?? ids.set(documentId, newId()).get(documentId)!;
    const body = {
      date: v.date, amount: v.amount, bankFee: v.bankFee, bankAccountId: v.bankAccountId, reference: v.reference, remark: v.remark, customerId,
      lines: picked.map((r) => ({ id: idOf(r.id), documentId: r.id, amount: shares[r.id] })),
    };
    if (await submit(receiptBatchSchema, body, () => api('POST', '/sales-receipts/split', body))) onClose();
  };
  return (
    <Modal open width={760} title={t('receipt.splitTitle')} okText={t('act.save')} okButtonProps={{ loading: busy, disabled: rows.length === 0 }} onOk={() => form.submit()} onCancel={onClose}>
      <FailureAlert code={failure === 'validation' ? null : failure} />
      <Form form={form} layout="vertical" initialValues={{ date: localToday(), bankAccountId: null }} onValuesChange={clearErrors} onFinish={save}>
        <GridRow gutter={16}>
          <Col xs={24} sm={currencies.length > 1 ? 16 : 24}>
            <Form.Item label={t('f.customer')} required>
              <CustomerSelect
                kind="orders"
                aria-label={t('f.customer')}
                value={customerId}
                onChange={(v) => {
                  setCustomerId(v);
                  setCurrency(null);
                  form.setFieldsValue({ amount: null, shares: {} });
                }}
              />
            </Form.Item>
          </Col>
          {currencies.length > 1 && (
            <Col xs={24} sm={8}>
              <Form.Item label={t('f.currencyCode')}>
                <Segmented
                  value={code}
                  options={currencies}
                  onChange={(v) => {
                    setCurrency(v);
                    form.setFieldsValue({ amount: null, shares: {} });
                  }}
                />
              </Form.Item>
            </Col>
          )}
        </GridRow>
        {orders.data && rows.length === 0 && <Alert type="info" showIcon title={t('receipt.splitNone')} />}
        {rows.length > 0 && (
          <>
            <GridRow gutter={16}>
              <Col xs={24} sm={8}>
                <DateItem name="date" label="receipt.date" required />
              </Col>
              <Col xs={12} sm={8}>
                <Form.Item name="amount" label={`${t('receipt.amount')} (${code})`} required>
                  <InputNumber stringMode controls={false} style={{ width: '100%' }} onChange={(v) => fill(v === null ? null : String(v))} />
                </Form.Item>
              </Col>
              <Col xs={12} sm={8}>
                <Form.Item name="bankFee" label={`${t('f.bankFee')} (${code})`} tooltip={t('receipt.feeHint')}>
                  <InputNumber stringMode controls={false} style={{ width: '100%' }} />
                </Form.Item>
              </Col>
            </GridRow>
            <p className="muted">{t('receipt.splitHint')}</p>
            <Table<Row>
              size="small"
              rowKey="id"
              pagination={false}
              scroll={{ x: 'max-content', y: 260 }}
              dataSource={rows}
              style={{ marginBottom: 16 }}
              columns={[
                { title: t('orders'), render: (_, r) => <span className="num nowrap">{r.code}</span> },
                { title: t('receipt.dueDate'), render: (_, r) => <span className="num nowrap">{r.dueDate ?? ''}</span> },
                { title: t('receipt.outstanding'), align: 'right', render: (_, r) => <span className="num nowrap">{grouped(r.outstanding)}</span> },
                {
                  title: t('receipt.splitShare'),
                  width: 170,
                  render: (_, r) => (
                    <Form.Item name={['shares', r.id]} noStyle>
                      <InputNumber stringMode controls={false} style={{ width: '100%' }} aria-label={`${t('receipt.splitShare')} ${r.code}`} />
                    </Form.Item>
                  ),
                },
              ]}
            />
            {amount && diff !== '0' && (
              <Alert
                type="warning"
                showIcon
                style={{ marginBottom: 16 }}
                title={!diff.startsWith('-') ? t('receipt.splitLeft', { amount: `${grouped(diff)} ${code}` }) : t('receipt.splitOver', { amount: `${grouped(diff.slice(1))} ${code}` })}
              />
            )}
            <GridRow gutter={16}>
              <Col xs={24} sm={12}>
                <Form.Item name="bankAccountId" label={t('f.bankAccountId')} normalize={(v?: string) => v ?? null}>
                  <Select allowClear placeholder={t('ui.select')} options={(banks ?? []).filter((b) => b.active).map((b) => ({ value: b.id, label: `${b.code} ${b.bankName} (${b.currencyCode})` }))} />
                </Form.Item>
              </Col>
              <Col xs={24} sm={12}>
                <Form.Item name="reference" label={t('f.reference')}>
                  <Input />
                </Form.Item>
              </Col>
            </GridRow>
            <Form.Item name="remark" label={t('f.remark')} style={{ marginBottom: 0 }}>
              <Input />
            </Form.Item>
          </>
        )}
      </Form>
    </Modal>
  );
}
