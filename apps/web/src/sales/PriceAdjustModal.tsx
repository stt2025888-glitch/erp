import { useState } from 'react';
import { Alert, App, Col, Form, InputNumber, Modal, Row as GridRow, Segmented, Select, Table } from 'antd';
import { useQuery } from '@tanstack/react-query';
import { adjustPrice, isZero, priceAdjustSchema, type PriceTier } from '@erp/shared';
import { api, useLookups, type Row } from '../api';
import { FailureAlert, useSubmit } from '../forms';
import { localName, useI18n } from '../i18n';
import { grouped, ProductMark, TitleCell } from '../ui';

/** 批量调价:先看每个产品的新旧价格,再一起保存 */
export function PriceAdjustModal({ onClose }: { onClose: () => void }) {
  const { t, locale } = useI18n();
  const { message } = App.useApp();
  const [form] = Form.useForm();
  const { submit, busy, failure, clearErrors } = useSubmit(form);
  const [skipped, setSkipped] = useState<string[]>([]);
  const currencies = (useLookups().data?.currencies ?? []).filter((c) => c.active);
  const values: Row = Form.useWatch([], form) ?? {};
  const currencyCode: string | undefined = values.currencyCode;
  const list = useQuery({
    queryKey: ['product-prices', 'adjust', currencyCode],
    queryFn: () => api<{ items: Row[]; total: number }>('GET', `/product-prices/adjust?currencyCode=${currencyCode}`),
    enabled: Boolean(currencyCode),
    staleTime: 0,
  });
  const rows = currencyCode ? (list.data?.items ?? []) : [];
  const percent = String(values.percent ?? '');
  const rule = /^\d{1,3}(\.\d{1,2})?$/.test(percent) && !isZero(percent) && Number(percent) <= 100 ? { direction: values.direction, percent, decimals: values.decimals } : null;
  const next = (r: Row) => rule && (r.tiers as PriceTier[]).map((x) => adjustPrice(x.unitPrice, rule));
  const usable = (r: Row) => !next(r)?.some(isZero);
  const chosen = rows.filter((r) => !skipped.includes(r.product.id) && usable(r));
  return (
    <Modal
      open
      width={760}
      title={t('price.adjust')}
      okText={t('price.adjustGo', { n: chosen.length })}
      okButtonProps={{ loading: busy, disabled: chosen.length === 0 || !rule }}
      onOk={() => form.submit()}
      onCancel={onClose}
    >
      <FailureAlert
        code={failure === 'validation' ? null : failure}
        onReload={() => {
          clearErrors({});
          void list.refetch();
        }}
      />
      <p className="muted">{t('price.adjustText')}</p>
      <Form
        form={form}
        layout="vertical"
        initialValues={{ currencyCode: undefined, direction: 'UP', percent: null, decimals: 2 }}
        onValuesChange={(changed: Row) => {
          clearErrors(changed);
          if ('currencyCode' in changed) setSkipped([]);
        }}
        onFinish={async (v: Row) => {
          const body = { ...v, products: chosen.map((r) => ({ productId: r.product.id, version: r.version })) };
          if (await submit(priceAdjustSchema, body, () => api('POST', '/product-prices/adjust', body), false)) {
            void message.success(t('price.adjusted', { n: chosen.length }));
            onClose();
          }
        }}
      >
        <GridRow gutter={16}>
          <Col xs={12} sm={6}>
            <Form.Item name="currencyCode" label={t('f.currencyCode')} required>
              <Select showSearch placeholder={t('ui.select')} options={currencies.map((c) => ({ value: c.code, label: c.code }))} />
            </Form.Item>
          </Col>
          <Col xs={12} sm={6}>
            <Form.Item name="direction" label={t('f.direction')} required>
              <Segmented block options={(['UP', 'DOWN'] as const).map((d) => ({ value: d, label: t(`price.${d}`) }))} />
            </Form.Item>
          </Col>
          <Col xs={12} sm={6}>
            <Form.Item name="percent" label={t('f.percent')} required>
              <InputNumber stringMode controls={false} suffix="%" style={{ width: '100%' }} />
            </Form.Item>
          </Col>
          <Col xs={12} sm={6}>
            <Form.Item name="decimals" label={t('f.priceDecimals')} required>
              <Select options={[0, 1, 2, 3, 4].map((n) => ({ value: n, label: String(n) }))} />
            </Form.Item>
          </Col>
        </GridRow>
      </Form>
      {currencyCode && (
        <Table<Row>
          rowKey={(r) => r.product.id}
          size="small"
          loading={list.isPending}
          pagination={false}
          scroll={{ y: 340 }}
          dataSource={rows}
          locale={{ emptyText: list.data ? t('price.adjustNone') : ' ' }}
          rowSelection={{
            selectedRowKeys: chosen.map((r) => r.product.id),
            getCheckboxProps: (r) => ({ disabled: !usable(r) }),
            onChange: (keys) => setSkipped(rows.filter((r) => !keys.includes(r.product.id)).map((r) => r.product.id)),
          }}
          columns={[
            { title: t('f.product'), render: (_, r) => <TitleCell mark={<ProductMark type={r.product.type} imageId={r.product.imageId} />} title={localName(locale, r.product)} sub={r.product.code} /> },
            {
              title: `${t('price.oldNew')} (${currencyCode})`,
              width: '52%',
              render: (_, r) => {
                const prices = next(r);
                return (r.tiers as PriceTier[]).map((x, i) => (
                  <div className="num" key={x.minQuantity}>
                    <span className="muted">{`≥ ${grouped(x.minQuantity)} ${r.product.unitCode}`}　{grouped(x.unitPrice)}</span>
                    {prices && <b>{` → ${grouped(prices[i]!)}`}</b>}
                  </div>
                ));
              },
            },
          ]}
        />
      )}
      {(list.data?.total ?? 0) > rows.length && rows.length > 0 && <Alert type="warning" showIcon title={t('price.adjustMore', { n: rows.length, total: list.data!.total })} />}
    </Modal>
  );
}
