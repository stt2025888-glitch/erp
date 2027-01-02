import { useState } from 'react';
import { Col, Form, Input, InputNumber, Modal, Row as GridRow, Segmented, Select } from 'antd';
import { bankEntrySchema, PROFIT_TYPES, typesOf, type BankEntryKind } from '@erp/shared';
import { api, newId, type Row } from '../api';
import { FailureAlert, useSubmit } from '../forms';
import { useI18n, type Key } from '../i18n';
import { DateItem, localToday } from '../sales/common';
import { grouped } from '../ui';

export interface EntryStart {
  kinds: BankEntryKind[];
  kind: BankEntryKind;
  accountId?: string;
  toAccountId?: string;
  date?: string;
  amount?: string;
  party?: string;
  reference?: string;
  remark?: string;
  /** 从银行流水的一行来登记:金额和账户不能改,登记好就对上它 */
  lineId?: string;
  locked?: boolean;
}
const num = (v: unknown) => (typeof v === 'string' && /^\d+(\.\d+)?$/.test(v) ? Number(v) : 0);

/** 期初余额、转账和结汇、其他收入和支出 */
export function EntryForm({ start, accounts, onClose }: { start: EntryStart; accounts: Row[]; onClose: (done: boolean) => void }) {
  const { t } = useI18n();
  const [form] = Form.useForm();
  const [id] = useState(newId);
  const { submit, busy, failure, clearErrors } = useSubmit(form);
  const { kinds, lineId, locked, ...first } = start;
  const v: Row = Form.useWatch([], form) ?? first;
  const kind = (v.kind ?? first.kind) as BankEntryKind;
  const from = accounts.find((a) => a.id === (v.accountId ?? first.accountId));
  const to = accounts.find((a) => a.id === v.toAccountId);
  const crossed = kind === 'TRANSFER' && from && to && from.currencyCode !== to.currencyCode;
  const options = (list: Row[]) => list.filter((a) => a.active).map((a) => ({ value: a.id, label: `${a.code} ${a.bankName} (${a.currencyCode})` }));
  const note = kind === 'IN' || kind === 'OUT' ? v.type && (v.type === 'FACTORY_WAGES' ? 'bank.factoryWages' : PROFIT_TYPES.includes(v.type) ? 'bank.inProfit' : 'bank.notInProfit') : undefined;
  // 只用来给人看个大概,不保存
  const rate = crossed && num(v.amount) && num(v.toAmount) ? (num(v.toAmount) / num(v.amount)).toPrecision(6).replace(/0+$/, '').replace(/\.$/, '') : null;
  const date = (
    <Col span={12}>
      <DateItem name="date" label="f.date" required extra={kind === 'OPENING' ? t('bank.openingHint') : undefined} />
    </Col>
  );
  return (
    <Modal
      open
      width={640}
      title={kinds.length === 1 ? t(`bank.kind.${kind}`) : t(kinds.includes('OPENING') ? 'bank.setOpening' : 'bank.newEntry')}
      okText={t('act.save')}
      okButtonProps={{ loading: busy }}
      onOk={() => form.submit()}
      onCancel={() => onClose(false)}
      mask={{ closable: false }}
    >
      <FailureAlert code={failure === 'validation' ? null : failure} />
      <Form
        form={form}
        layout="vertical"
        initialValues={{ date: localToday(), ...first }}
        onValuesChange={(changed: Row) => {
          if ('kind' in changed) form.setFieldValue('type', undefined);
          clearErrors(changed);
        }}
        onFinish={async (values: Row) => {
          const input = { ...first, ...values, id, lineId: lineId ?? null, ...(!crossed && { toAmount: null }) };
          if (await submit(bankEntrySchema, input, () => api('POST', '/finance/bank/entries', input))) onClose(true);
        }}
      >
        <Form.Item name="kind" hidden={kinds.length === 1}>
          <Segmented options={kinds.map((k) => ({ value: k, label: t(`bank.kind.${k}`) }))} />
        </Form.Item>
        <GridRow gutter={16}>
          {(kind === 'IN' || kind === 'OUT') && (
            <Col span={12}>
              <Form.Item name="type" label={t('f.bankType')} required extra={note && t(note as Key)}>
                <Select placeholder={t('ui.select')} options={typesOf(kind).map((x) => ({ value: x, label: t(`bank.type.${x}` as Key) }))} />
              </Form.Item>
            </Col>
          )}
          {kind !== 'TRANSFER' && date}
          <Col span={kind === 'TRANSFER' ? 12 : 24}>
            <Form.Item name="accountId" label={t(kind === 'TRANSFER' ? 'bank.from' : 'f.accountId')} required>
              <Select disabled={locked || undefined} placeholder={t('ui.select')} options={options(accounts)} />
            </Form.Item>
          </Col>
          {kind === 'TRANSFER' && (
            <Col span={12}>
              <Form.Item name="toAccountId" label={t('f.toAccountId')} required>
                <Select placeholder={t('ui.select')} options={options(accounts.filter((a) => a.id !== from?.id))} />
              </Form.Item>
            </Col>
          )}
          <Col span={12}>
            <Form.Item name="amount" label={t('f.amount')} required>
              <InputNumber stringMode controls={false} disabled={locked || undefined} style={{ width: '100%' }} suffix={<span className="muted">{from?.currencyCode}</span>} />
            </Form.Item>
          </Col>
          {crossed && (
            <Col span={12}>
              <Form.Item name="toAmount" label={t('f.toAmount')} required extra={rate ? t('bank.impliedRate', { from: from.currencyCode, to: to.currencyCode, rate }) : t('bank.toHint')}>
                <InputNumber stringMode controls={false} style={{ width: '100%' }} suffix={<span className="muted">{to.currencyCode}</span>} />
              </Form.Item>
            </Col>
          )}
          {kind === 'TRANSFER' && date}
          {kind === 'TRANSFER' && !locked && (
            <Col span={12}>
              <Form.Item name="bankFee" label={t('f.bankFee')}>
                <InputNumber stringMode controls={false} placeholder="0" style={{ width: '100%' }} suffix={<span className="muted">{from?.currencyCode}</span>} />
              </Form.Item>
            </Col>
          )}
          {(kind === 'IN' || kind === 'OUT') && (
            <Col span={12}>
              <Form.Item name="party" label={t('f.party')}>
                <Input maxLength={200} />
              </Form.Item>
            </Col>
          )}
          {kind !== 'OPENING' && (
            <Col span={12}>
              <Form.Item name="reference" label={t('f.reference')}>
                <Input maxLength={100} />
              </Form.Item>
            </Col>
          )}
          <Col span={24}>
            <Form.Item name="remark" label={t('f.remark')} extra={t('bank.lockHint')}>
              <Input maxLength={500} />
            </Form.Item>
          </Col>
        </GridRow>
      </Form>
    </Modal>
  );
}
export const moneyText = (v: string) => (v.startsWith('-') ? `−${grouped(v.slice(1))}` : grouped(v));
