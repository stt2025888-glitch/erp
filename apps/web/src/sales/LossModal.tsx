import { useState } from 'react';
import { Form, Input, Modal, Radio } from 'antd';
import { LOSS_REASONS, lossSchema } from '@erp/shared';
import { api, newId, type Row } from '../api';
import { FailureAlert, useSubmit } from '../forms';
import { useI18n } from '../i18n';

/** 报价没成交,选一个原因 */
export function LossModal({ doc, onClose }: { doc: Row; onClose: () => void }) {
  const { t } = useI18n();
  const [form] = Form.useForm();
  const [id] = useState(newId);
  const { submit, busy, failure, clearErrors } = useSubmit(form);
  return (
    <Modal open title={t('loss.title', { name: doc.code })} okText={t('act.save')} okButtonProps={{ loading: busy }} onOk={() => form.submit()} onCancel={onClose}>
      <FailureAlert code={failure === 'validation' ? null : failure} />
      <p>{t('loss.text')}</p>
      <Form
        form={form}
        layout="vertical"
        onValuesChange={clearErrors}
        onFinish={async (v: Row) => {
          if (await submit(lossSchema, v, () => api('POST', `/quotation-loss/${doc.id}`, { ...v, id }))) onClose();
        }}
      >
        <Form.Item name="reason" label={t('f.lossReason')} required>
          <Radio.Group className="loss-reasons" options={LOSS_REASONS.map((r) => ({ value: r, label: t(`loss.${r}`) }))} />
        </Form.Item>
        <Form.Item name="note" label={t('f.remark')}>
          <Input.TextArea autoSize={{ minRows: 2, maxRows: 6 }} maxLength={500} placeholder={t('loss.hint')} />
        </Form.Item>
      </Form>
    </Modal>
  );
}
