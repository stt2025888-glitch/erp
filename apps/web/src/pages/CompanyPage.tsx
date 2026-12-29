import { useEffect } from 'react';
import { Alert, Button, Col, Form, Input, Result, Row as GridRow, Skeleton } from 'antd';
import { useQuery } from '@tanstack/react-query';
import { companySchema } from '@erp/shared';
import { api, useCan, type Row } from '../api';
import { FailureAlert, useSubmit } from '../forms';
import { errorText, useI18n, type Key } from '../i18n';
import { SourceSelect } from '../master/fields';
import { PageHead } from '../ui';

const SECTIONS: { title: Key; fields: [string, number][] }[] = [
  {
    title: 'sec.basic',
    fields: [
      ['nameZh', 12],
      ['nameEn', 12],
      ['addressZh', 24],
      ['addressEn', 24],
    ],
  },
  {
    title: 'sec.contactInfo',
    fields: [
      ['phone', 8],
      ['email', 8],
      ['taxNo', 8],
    ],
  },
];

export function CompanyPage() {
  const { t } = useI18n();
  const canEdit = useCan()('company.edit');
  const [form] = Form.useForm();
  const { submit, busy, failure, clearFailure } = useSubmit(form);
  const company = useQuery({
    queryKey: ['company'],
    queryFn: () => api('GET', '/company'),
    refetchOnWindowFocus: false,
  });
  const chosen = Form.useWatch('baseCurrencyCode', form) as string | undefined;
  const data = company.data;
  useEffect(() => {
    if (data) form.setFieldsValue(data);
  }, [data, form]);

  if (company.error) return <Result status="warning" title={errorText(t, company.error.message)} />;
  if (!data) return <Skeleton active />;
  const locked = Boolean(data.baseCurrencyLockedAt);
  const changing = chosen !== undefined && chosen !== data.baseCurrencyCode;

  const save = (values: Row) =>
    submit(companySchema, values, () => api('PATCH', '/company', { ...values, version: data.version }));

  return (
    <>
      <PageHead title={t('company')} />
      <div style={{ maxWidth: 860 }}>
        <FailureAlert
          code={failure}
          onReload={() => {
            clearFailure();
            void company.refetch();
          }}
        />
        <Form form={form} layout="vertical" disabled={!canEdit} onFinish={save}>
          {SECTIONS.map((section) => (
            <section key={section.title} className="form-card">
              <h2>{t(section.title)}</h2>
              <GridRow gutter={16}>
                {section.fields.map(([name, span]) => (
                  <Col xs={24} md={span} key={name}>
                    <Form.Item name={name} label={t(`f.${name}` as Key)} required={name === 'nameZh'}>
                      <Input />
                    </Form.Item>
                  </Col>
                ))}
              </GridRow>
            </section>
          ))}
          <section className="form-card">
            <h2>{t('f.baseCurrencyCode')}</h2>
            <GridRow gutter={16}>
              <Col xs={24} md={12}>
                <Form.Item
                  name="baseCurrencyCode"
                  aria-label={t('f.baseCurrencyCode')}
                  extra={t(locked ? 'hint.baseCurrencyLocked' : 'hint.baseCurrency')}
                >
                  <SourceSelect source={{ lookup: 'currencies', by: 'code' }} disabled={locked || !canEdit} />
                </Form.Item>
              </Col>
            </GridRow>
            {changing && (
              <Alert
                type="warning"
                showIcon
                style={{ marginBottom: 16 }}
                title={t('hint.baseCurrencyChange', { code: chosen })}
              />
            )}
          </section>
          {canEdit && (
            <Button type="primary" htmlType="submit" loading={busy}>
              {t('act.save')}
            </Button>
          )}
        </Form>
      </div>
    </>
  );
}
