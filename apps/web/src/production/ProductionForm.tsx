import { useEffect, useRef } from 'react';
import { ArrowDownOutlined, ArrowUpOutlined, DeleteOutlined, PlusOutlined } from '@ant-design/icons';
import { Alert, Button, Col, Form, Input, InputNumber, Row as GridRow, Select, Table } from 'antd';
import { useQuery } from '@tanstack/react-query';
import { OPERATION_TYPES } from '@erp/shared';
import { api, newId, type Row } from '../api';
import { useI18n } from '../i18n';
import { Lessons } from '../quality/Lessons';
import { DateItem } from '../sales/common';
import { grouped } from '../ui';
import { FactorySelect, MakeSelect, MaterialSelect } from './common';

const isQuantity = (v: unknown): v is string => typeof v === 'string' && /^\d{1,14}(\.\d{1,4})?$/.test(v) && Number(v) > 0;

/**
 * 生产单的表单。选好产品、填好数量,就按生效的 BOM 带出用料和工序;自己改过用料以后不再自动覆盖。
 * touched 记着用料和工序有没有动过。
 */
export function ProductionForm({ doc, touched, onChanged }: { doc?: Row; touched: React.RefObject<boolean>; onChanged: () => void }) {
  const { t } = useI18n();
  const form = Form.useFormInstance();
  const productId: string | undefined = Form.useWatch('productId');
  const quantity: unknown = Form.useWatch('quantity');
  const bomId: string | null | undefined = Form.useWatch('bomId', { form, preserve: true });
  const filled = useRef(doc ? `${doc.productId}|${doc.quantity}` : '');
  const demands = useQuery({
    queryKey: ['production', 'demands', productId],
    queryFn: () => api<Row[]>('GET', `/production/orders/options/demands/${productId}`),
    enabled: Boolean(productId),
  }).data;

  const plan = async () => {
    const [product, count] = [form.getFieldValue('productId'), form.getFieldValue('quantity')];
    if (!product || !isQuantity(count)) return;
    filled.current = `${product}|${count}`;
    const found = await api('GET', `/production/orders/options/plan/${product}?quantity=${count}`);
    // 等结果的时候又改了,以最后一次为准
    if (filled.current !== `${form.getFieldValue('productId')}|${form.getFieldValue('quantity')}`) return;
    for (const field of ['bomId', 'materials', 'operations']) form.setFieldValue(field, found[field]);
    touched.current = false;
    onChanged();
  };
  const changed = Boolean(productId) && isQuantity(quantity) && filled.current !== `${productId}|${quantity}`;
  useEffect(() => {
    if (!changed || touched.current) return;
    const timer = setTimeout(() => void plan(), 300);
    return () => clearTimeout(timer);
  }, [changed, productId, quantity]);

  // 只有一张订单要这个产品时,自动对上
  useEffect(() => {
    if (doc || demands?.length !== 1 || form.getFieldValue('salesLineId')) return;
    form.setFieldValue('salesLineId', demands[0]!.id);
    if (!form.getFieldValue('dueDate')) form.setFieldValue('dueDate', demands[0]!.deliveryDate);
    if (!form.getFieldValue('quantity')) form.setFieldValue('quantity', demands[0]!.remaining);
  }, [demands]);

  const options = (demands ?? []).map((d) => ({ value: d.id, label: `${d.code} · ${t('production.need', { n: `${grouped(d.remaining)} ${d.unitCode}` })} · ${d.deliveryDate}` }));
  if (doc?.salesLineId && !options.some((o) => o.value === doc.salesLineId)) options.push({ value: doc.salesLineId, label: doc.salesOrderCode });
  return (
    <>
      <section className="form-card">
        <h2>{t('sec.basic')}</h2>
        <GridRow gutter={16}>
          <Col xs={24} md={12}>
            <Form.Item name="productId" label={t('f.product')} required>
              <MakeSelect
                onPick={() => {
                  form.setFieldValue('salesLineId', null);
                  touched.current = false;
                }}
              />
            </Form.Item>
          </Col>
          <Col xs={12} md={6}>
            <Form.Item name="quantity" label={t('f.makeQuantity')} required>
              <InputNumber stringMode controls={false} style={{ width: '100%' }} />
            </Form.Item>
          </Col>
          <Col xs={12} md={6}>
            <DateItem name="dueDate" label="f.finishBy" />
          </Col>
          <Col xs={24} md={12}>
            <Form.Item name="salesLineId" label={t('f.salesLineId')} extra={t('production.orderHint')}>
              <Select
                allowClear
                disabled={!productId}
                placeholder={t('production.forStock')}
                options={options}
                popupMatchSelectWidth={false}
                notFoundContent={t('production.noDemand')}
              />
            </Form.Item>
          </Col>
          <Col xs={12} md={6}>
            <DateItem name="date" label="f.date" required />
          </Col>
          <Col span={24}>
            <Form.Item name="remark" label={t('f.remark')}>
              <Input.TextArea autoSize={{ minRows: 1, maxRows: 6 }} />
            </Form.Item>
          </Col>
        </GridRow>
      </section>
      {changed && touched.current && (
        <Alert
          type="warning"
          showIcon
          style={{ marginBottom: 16 }}
          title={t('production.replanHint')}
          action={
            <Button size="small" onClick={() => void plan()}>
              {t('production.replan')}
            </Button>
          }
        />
      )}
      {productId && isQuantity(quantity) && !changed && bomId === null && <Alert type="info" showIcon style={{ marginBottom: 16 }} title={t('production.noBom')} />}
      <Lessons productId={productId} />
      <section className="form-card">
        <h2>{t('bom.lines')}</h2>
        <Materials />
      </section>
      <section className="form-card">
        <h2>{t('bom.operations')}</h2>
        <Operations />
      </section>
    </>
  );
}

function Materials() {
  const { t } = useI18n();
  const operations: Row[] = Form.useWatch('operations') ?? [];
  const units: Row[] = Form.useWatch('materials') ?? [];
  const options = operations.filter((o) => o?.id && o.name).map((o) => ({ value: o.id, label: o.name }));
  return (
    <Form.List name="materials">
      {(rows, { add, remove }) => (
        <>
          <Table
            className="edit-table"
            size="small"
            rowKey="key"
            pagination={false}
            dataSource={rows}
            locale={{ emptyText: t('production.noMaterials') }}
            scroll={{ x: 820 }}
            columns={[
              { title: '', width: 40, render: (_, __, i) => <span className="cell-text muted num">{i + 1}</span> },
              {
                title: t('f.product'),
                render: (_, r) => (
                  <>
                    <Form.Item name={[r.name, 'id']} hidden noStyle>
                      <Input />
                    </Form.Item>
                    <Form.Item name={[r.name, 'productId']}>
                      <MaterialSelect aria-label={t('f.product')} />
                    </Form.Item>
                  </>
                ),
              },
              {
                title: t('f.required'),
                width: 150,
                render: (_, r) => (
                  <Form.Item name={[r.name, 'required']}>
                    <InputNumber aria-label={t('f.required')} stringMode controls={false} />
                  </Form.Item>
                ),
              },
              {
                title: t('f.operationId'),
                width: 170,
                render: (_, r) =>
                  (options.length > 0 || units[r.name]?.operationId) && (
                    <Form.Item name={[r.name, 'operationId']}>
                      <Select aria-label={t('f.operationId')} allowClear options={options} popupMatchSelectWidth={false} />
                    </Form.Item>
                  ),
              },
              {
                title: t('f.remark'),
                width: 180,
                render: (_, r) => (
                  <Form.Item name={[r.name, 'remark']}>
                    <Input aria-label={t('f.remark')} />
                  </Form.Item>
                ),
              },
              { width: 52, render: (_, r) => <Button type="text" icon={<DeleteOutlined />} aria-label={t('act.remove')} title={t('act.remove')} onClick={() => remove(r.name)} /> },
            ]}
          />
          <Button icon={<PlusOutlined />} onClick={() => add({ id: newId() })} style={{ marginBottom: 18 }}>
            {t('bom.addLine')}
          </Button>
        </>
      )}
    </Form.List>
  );
}

function Operations() {
  const { t } = useI18n();
  const form = Form.useFormInstance();
  const operations: Row[] = Form.useWatch('operations') ?? [];
  const clear = (operationId: string) =>
    form.setFieldValue(
      'materials',
      (form.getFieldValue('materials') ?? []).map((m: Row) => (m?.operationId === operationId ? { ...m, operationId: null } : m)),
    );
  return (
    <Form.List name="operations">
      {(rows, { add, remove, move }) => (
        <>
          {rows.length > 0 && (
            <Table
              className="edit-table"
              size="small"
              rowKey="key"
              pagination={false}
              dataSource={rows}
              scroll={{ x: 980 }}
              columns={[
                { title: '', width: 40, render: (_, __, i) => <span className="cell-text muted num">{i + 1}</span> },
                {
                  title: t('f.operationName'),
                  render: (_, r) => (
                    <>
                      <Form.Item name={[r.name, 'id']} hidden noStyle>
                        <Input />
                      </Form.Item>
                      <Form.Item name={[r.name, 'bomOperationId']} hidden noStyle>
                        <Input />
                      </Form.Item>
                      <Form.Item name={[r.name, 'name']}>
                        <Input aria-label={t('f.operationName')} />
                      </Form.Item>
                    </>
                  ),
                },
                {
                  title: t('f.operationType'),
                  width: 120,
                  render: (_, r) => (
                    <Form.Item name={[r.name, 'type']}>
                      <Select aria-label={t('f.operationType')} options={OPERATION_TYPES.map((o) => ({ value: o, label: t(`operation.${o}`) }))} />
                    </Form.Item>
                  ),
                },
                {
                  title: t('f.supplierId'),
                  width: 220,
                  render: (_, r) =>
                    operations[r.name]?.type === 'OUTSOURCED' && (
                      <Form.Item name={[r.name, 'supplierId']}>
                        <FactorySelect aria-label={t('f.supplierId')} allowClear />
                      </Form.Item>
                    ),
                },
                { title: t('f.finishBy'), width: 150, render: (_, r) => <DateItem bare name={[r.name, 'dueDate']} label="f.finishBy" /> },
                {
                  title: t('f.remark'),
                  width: 160,
                  render: (_, r) => (
                    <Form.Item name={[r.name, 'remark']}>
                      <Input aria-label={t('f.remark')} />
                    </Form.Item>
                  ),
                },
                {
                  width: 130,
                  render: (_, r, i) => (
                    <span className="nowrap">
                      <Button type="text" icon={<ArrowUpOutlined />} aria-label={t('bom.moveUp')} title={t('bom.moveUp')} disabled={i === 0} onClick={() => move(i, i - 1)} />
                      <Button type="text" icon={<ArrowDownOutlined />} aria-label={t('bom.moveDown')} title={t('bom.moveDown')} disabled={i === rows.length - 1} onClick={() => move(i, i + 1)} />
                      <Button
                        type="text"
                        icon={<DeleteOutlined />}
                        aria-label={t('act.remove')}
                        title={t('act.remove')}
                        onClick={() => {
                          clear(form.getFieldValue(['operations', r.name, 'id']));
                          remove(r.name);
                        }}
                      />
                    </span>
                  ),
                },
              ]}
            />
          )}
          <Button icon={<PlusOutlined />} onClick={() => add({ id: newId(), type: 'INHOUSE' })} style={{ marginBottom: 18 }}>
            {t('bom.addOperation')}
          </Button>
        </>
      )}
    </Form.List>
  );
}
