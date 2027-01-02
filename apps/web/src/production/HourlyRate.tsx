import { useEffect, useState } from 'react';
import { Button, Form, InputNumber, Skeleton } from 'antd';
import { useQuery } from '@tanstack/react-query';
import { hourlyRateSchema } from '@erp/shared';
import { api, type Row } from '../api';
import { FailureAlert, useSubmit } from '../forms';
import { useI18n } from '../i18n';

/** 工作中心每小时多少钱。和加工费一样,只有能看成本的人打得开 */
export function HourlyRate({ id }: { id: string }) {
  const { t } = useI18n();
  const [form] = Form.useForm();
  const [loaded, setLoaded] = useState<Row | null>(null);
  const [dirty, setDirty] = useState(false);
  const { submit, busy, failure, clearErrors, clearFailure } = useSubmit(form);
  const path = `/production/rates/${id}`;
  const record = useQuery({ queryKey: ['production', 'rate', id], queryFn: () => api('GET', path), staleTime: 0 });
  useEffect(() => {
    if (dirty || !record.data || record.data === loaded) return;
    form.setFieldsValue({ hourlyRate: record.data.hourlyRate });
    setLoaded(record.data);
  }, [record.data, dirty, loaded, form]);
  if (!loaded) return <Skeleton active />;
  return (
    <section className="form-card">
      <FailureAlert
        code={failure}
        onReload={() => {
          clearFailure();
          setDirty(false);
          setLoaded(null);
          void record.refetch();
        }}
      />
      <Form
        form={form}
        layout="vertical"
        onValuesChange={(changed: Row) => {
          setDirty(true);
          clearErrors(changed);
        }}
        onFinish={async (v: Row) => {
          if (await submit(hourlyRateSchema, v, () => api('POST', path, { ...v, version: loaded.version }))) setDirty(false);
        }}
      >
        <Form.Item name="hourlyRate" label={t('f.hourlyRate')} extra={t('rate.hint')} required>
          <InputNumber stringMode controls={false} style={{ width: 260 }} suffix={<span className="muted">{loaded.currencyCode}</span>} />
        </Form.Item>
        <Button type="primary" htmlType="submit" loading={busy} disabled={!dirty} style={{ marginBottom: 18 }}>
          {t('act.save')}
        </Button>
      </Form>
    </section>
  );
}
