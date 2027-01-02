import { useEffect, useRef } from 'react';
import { Alert, Button, Col, Form, Input, Result, Row as GridRow, Skeleton } from 'antd';
import { useQuery } from '@tanstack/react-query';
import { companySchema } from '@erp/shared';
import { api, newId, useCan, type Row } from '../api';
import { FailureAlert, useSubmit } from '../forms';
import { errorText, useI18n, type Key } from '../i18n';
import { ImagePicker } from '../ImagePicker';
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
  {
    title: 'company.remarks',
    fields: [
      ['quotationRemark', 24],
      ['orderRemark', 24],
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
  // 换图会重新读取资料:还没保存的文字要留着,只更新没动过的栏位
  const loaded = useRef<Row>({});
  useEffect(() => {
    if (!data) return;
    const typed = form.getFieldsValue() as Row;
    const kept = Object.entries(typed).filter(([k, v]) => k in loaded.current && v !== loaded.current[k]);
    form.setFieldsValue({ ...data, ...Object.fromEntries(kept) });
    loaded.current = data;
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
            loaded.current = {};
            void company.refetch().then(({ data }) => data && form.setFieldsValue(data));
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
                      {name.endsWith('Remark') ? <Input.TextArea autoSize={{ minRows: 3, maxRows: 12 }} maxLength={2000} /> : <Input />}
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
        <section className="form-card" style={{ marginTop: 18 }}>
          <h2>{t('company.print')}</h2>
          <GridRow gutter={[24, 24]} style={{ paddingBottom: 22 }}>
            {(['LOGO', 'SEAL'] as const).map((kind) => {
              const imageId = data[kind === 'LOGO' ? 'logoId' : 'sealId'] as string | null;
              return (
                <Col xs={24} md={12} key={kind}>
                  <ImagePicker
                    src={imageId && `/api/company-images/${imageId}`}
                    alt={t(`company.${kind}`)}
                    text={t(`company.${kind}.text`)}
                    removeText={t('photo.removeTitle')}
                    keepTransparent
                    path={(name) => `/company-images?${new URLSearchParams({ kind, version: String(data.version), id: newId(), name })}`}
                    onRemove={canEdit ? () => api('POST', '/company-images/remove', { kind, version: data.version }) : undefined}
                  />
                </Col>
              );
            })}
          </GridRow>
        </section>
      </div>
    </>
  );
}
