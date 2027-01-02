import { useState } from 'react';
import { Button, Col, Drawer, Form, Input, InputNumber, Row as GridRow, Select, Table } from 'antd';
import { useQuery } from '@tanstack/react-query';
import { compareDecimal, fromInteger, paymentSchema, toInteger } from '@erp/shared';
import { api, newId, useMe, type Row } from '../api';
import { FailureAlert, useSubmit } from '../forms';
import { useI18n } from '../i18n';
import { DateItem, localToday } from '../sales/common';
import { TotalsBox } from '../sales/SalesView';
import { grouped } from '../ui';
import { Money } from './common';

const isNumber = (v: unknown): v is string => typeof v === 'string' && /^\d{1,14}(\.\d{1,4})?$/.test(v);

/** 登记一笔付款。默认付清每张单现在欠的;没有欠款的(提前付)默认付到全额 */
export function PaymentForm({ rows, requestId, onClose }: { rows: Row[]; /** 按付款申请付:金额带过来,最多付到申请的 */ requestId?: string; onClose: (done: boolean) => void }) {
  const { t } = useI18n();
  const base = useMe().data!.company.baseCurrencyCode;
  const [form] = Form.useForm();
  const [id] = useState(newId);
  const { submit, busy, failure, clearErrors } = useSubmit(form);
  const { supplierId, payeeName, currencyCode } = rows[0]!;
  const banks = useQuery({ queryKey: ['options', 'payment-banks'], queryFn: () => api<Row[]>('GET', '/finance/options/banks') }).data ?? [];
  const lines: Row[] = Form.useWatch('lines', { form, preserve: true }) ?? [];
  const total = fromInteger(lines.reduce((s, l) => s + (isNumber(l?.amount) ? toInteger(l.amount, 4) : 0n), 0n), 4);
  const save = async (values: Row) => {
    const input = {
      ...values,
      id,
      supplierId,
      payeeName,
      currencyCode,
      requestId,
      lines: rows.map((r, i) => ({ [r.kind === 'EXPENSE' ? 'expenseId' : 'purchaseOrderId']: r.id, amount: values.lines[i].amount })),
    };
    if (await submit(paymentSchema, input, () => api('POST', '/finance/payments', input))) onClose(true);
  };
  return (
    <Drawer
      open
      size={860}
      className="record-drawer"
      onClose={() => onClose(false)}
      mask={{ closable: false }}
      title={t('payment.new', { name: payeeName })}
      footer={
        <div className="drawer-foot">
          <div className="first muted">{t('payment.lockHint')}</div>
          <Button onClick={() => onClose(false)}>{t('act.cancel')}</Button>
          <Button type="primary" loading={busy} onClick={() => form.submit()}>
            {t('payables.pay')}
          </Button>
        </div>
      }
    >
      <FailureAlert code={failure} />
      <Form
        form={form}
        layout="vertical"
        initialValues={{ date: localToday(), bankFee: '0', lines: rows.map((r) => ({ amount: r.amount ?? (r.owed === '0' ? r.most : r.owed) })) }}
        onFinish={save}
        onValuesChange={clearErrors}
      >
        <section className="form-card">
          <h2>{t('payment.lines')}</h2>
          <Table<Row>
            className="edit-table"
            size="small"
            rowKey="id"
            pagination={false}
            dataSource={rows}
            columns={[
              { title: t('f.documentCode'), render: (_, r) => <b className="cell-text nowrap">{r.code}</b> },
              { title: t('f.total'), align: 'right', render: (_, r) => <span className="cell-text"><Money value={r.total} /></span> },
              { title: t('payables.paid'), align: 'right', render: (_, r) => <span className="cell-text"><Money value={r.paid} /></span> },
              { title: t('payables.owed'), align: 'right', render: (_, r) => <span className="cell-text"><Money value={r.owed} /></span> },
              {
                title: t('payment.amount'),
                width: 200,
                render: (_, r, i) => (
                  <Form.Item name={['lines', i, 'amount']} extra={r.owed !== null && compareDecimal(r.owed, '0') === 0 ? t('payment.early') : undefined}>
                    <InputNumber aria-label={t('payment.amount')} stringMode controls={false} suffix={<span className="muted">{currencyCode}</span>} />
                  </Form.Item>
                ),
              },
            ]}
          />
          <TotalsBox rows={[]} total={<span className="num">{`${grouped(total)} ${currencyCode}`}</span>} />
        </section>
        <section className="form-card">
          <GridRow gutter={16}>
            <Col xs={12} md={8}>
              <DateItem name="date" label="f.payDate" required />
            </Col>
            {currencyCode !== base && (
              <Col xs={12} md={8}>
                <Form.Item name="rate" label={t('f.rate')} extra={t('hint.payRate')}>
                  <InputNumber stringMode controls={false} style={{ width: '100%' }} />
                </Form.Item>
              </Col>
            )}
            <Col xs={12} md={8}>
              <Form.Item name="bankFee" label={`${t('f.bankFee')} (${currencyCode})`}>
                <InputNumber stringMode controls={false} style={{ width: '100%' }} />
              </Form.Item>
            </Col>
            <Col xs={24} md={8}>
              <Form.Item name="bankAccountId" label={t('f.payFrom')}>
                <Select
                  allowClear
                  placeholder={t('ui.select')}
                  popupMatchSelectWidth={false}
                  options={banks.filter((b) => b.active).map((b) => ({ value: b.id, label: `${b.code} ${b.bankName} (${b.currencyCode})` }))}
                />
              </Form.Item>
            </Col>
            <Col xs={24} md={8}>
              <Form.Item name="reference" label={t('f.reference')}>
                <Input />
              </Form.Item>
            </Col>
            <Col span={24}>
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
