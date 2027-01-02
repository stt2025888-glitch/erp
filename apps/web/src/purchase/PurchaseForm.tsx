import { DeleteOutlined, PlusOutlined } from '@ant-design/icons';
import { AutoComplete, Button, Col, Form, Input, InputNumber, Row as GridRow, Select, Table } from 'antd';
import { useQuery } from '@tanstack/react-query';
import dayjs from 'dayjs';
import { multiply, salesTotals } from '@erp/shared';
import { api, newId, useLookups, useMe, type Row } from '../api';
import { useI18n } from '../i18n';
import { SourceSelect } from '../master/fields';
import { DateItem } from '../sales/common';
import { TotalsBox } from '../sales/SalesView';
import { grouped } from '../ui';
import { PurchaseProductSelect, SupplierSelect, type PurchaseProduct, type SupplierOption } from './common';
import { PriceHistoryButton } from './PriceHistory';

const isNumber = (v: unknown): v is string => typeof v === 'string' && /^\d{1,14}(\.\d{1,6})?$/.test(v);

/** 采购单的表单内容。fixed 表示正在变更:供应商、币种和日期不能改 */
export function PurchaseForm({
  fixed,
  doc,
  known,
  onKnown,
}: {
  fixed: boolean;
  doc?: Row;
  known: Record<string, PurchaseProduct>;
  onKnown: (p: PurchaseProduct) => void;
}) {
  const { t } = useI18n();
  const form = Form.useFormInstance();
  const supplierId: string | undefined = Form.useWatch('supplierId');
  const supplier = useQuery({
    queryKey: ['options', 'supplier', supplierId],
    queryFn: async () => (await api<SupplierOption[]>('GET', `/purchase/options/suppliers?id=${supplierId}`))[0] ?? null,
    enabled: Boolean(supplierId),
  }).data;
  const pickSupplier = (s: SupplierOption) =>
    form.setFieldsValue({
      currencyCode: s.currencyCode,
      paymentTermId: s.paymentTermId,
      contactName: s.contacts[0]?.name ?? '',
      ...(s.leadTimeDays !== null && { deliveryDate: dayjs(form.getFieldValue('date')).add(s.leadTimeDays, 'day').format('YYYY-MM-DD') }),
    });
  return (
    <>
      <section className="form-card">
        <h2>{t('sec.basic')}</h2>
        <GridRow gutter={16}>
          <Col xs={24} md={12}>
            <Form.Item name="supplierId" label={t('f.supplier')} required>
              <SupplierSelect disabled={fixed} onPick={pickSupplier} />
            </Form.Item>
          </Col>
          <Col xs={12} md={6}>
            <DateItem name="date" label="f.documentDate" required disabled={fixed} />
          </Col>
          <Col xs={12} md={6}>
            <Form.Item name="currencyCode" label={t('f.currencyCode')} required>
              <SourceSelect source={{ lookup: 'currencies', by: 'code' }} disabled={fixed} />
            </Form.Item>
          </Col>
          <Col xs={12} md={6}>
            <DateItem name="deliveryDate" label="f.deliveryDate" required />
          </Col>
          <Col xs={12} md={6}>
            <Form.Item name="paymentTermId" label={t('f.paymentTermId')} required>
              <SourceSelect source={{ lookup: 'paymentTerms', by: 'id' }} />
            </Form.Item>
          </Col>
          <Col xs={12} md={6}>
            <Form.Item name="contactName" label={t('f.contacts')}>
              <AutoComplete options={(supplier?.contacts ?? []).map((c) => ({ value: c.name }))} />
            </Form.Item>
          </Col>
          <Col xs={12} md={6}>
            <Form.Item name="tolerancePercent" label={t('f.receiveTolerance')}>
              <InputNumber stringMode controls={false} style={{ width: '100%' }} />
            </Form.Item>
          </Col>
          <Col span={24}>
            <Form.Item name="deliverTo" label={t('f.deliverTo')}>
              <Input.TextArea autoSize={{ minRows: 1, maxRows: 4 }} />
            </Form.Item>
          </Col>
        </GridRow>
      </section>
      <section className="form-card">
        <h2>{t('sales.lines')}</h2>
        <Lines known={known} onKnown={onKnown} supplierId={supplierId} />
        <Money fixedRate={fixed ? doc : undefined} />
      </section>
      <section className="form-card">
        <h2>{t('sales.notes')}</h2>
        <GridRow gutter={16}>
          <Col xs={24} md={12}>
            <Form.Item name="remark" label={t('f.printRemark')}>
              <Input.TextArea autoSize={{ minRows: 2, maxRows: 8 }} />
            </Form.Item>
          </Col>
          <Col xs={24} md={12}>
            <Form.Item name="internalNote" label={t('f.internalNote')}>
              <Input.TextArea autoSize={{ minRows: 2, maxRows: 8 }} />
            </Form.Item>
          </Col>
        </GridRow>
      </section>
    </>
  );
}

const useDecimals = () => {
  const lookups = useLookups().data;
  return (code?: string) => (lookups?.currencies.find((c) => c.code === code) as Row | undefined)?.decimals ?? 2;
};

function Amount({ index }: { index: number }) {
  const line: Row | undefined = Form.useWatch(['lines', index]);
  const decimals = useDecimals()(Form.useWatch('currencyCode'));
  if (!isNumber(line?.quantity) || !isNumber(line?.unitPrice)) return <span className="cell-text muted">–</span>;
  return <b className="cell-text num">{grouped(multiply(line.quantity, line.unitPrice, decimals))}</b>;
}

/** 为哪张销售订单买的。只列还没出完、含这个产品的订单 */
function DemandSelect({ productId, code, ...props }: { productId?: string; code?: string; value?: string | null; onChange?: (v: string | null) => void }) {
  const { t } = useI18n();
  const found = useQuery({
    queryKey: ['purchase', 'demands', productId],
    queryFn: () => api<Row[]>('GET', `/purchase/options/demands/${productId}`),
    enabled: Boolean(productId),
  }).data;
  const options = (found ?? []).map((d) => ({
    value: d.id,
    label: t('purchase.demand', { code: d.code, quantity: `${grouped(d.remaining)} ${d.unitCode}` }),
  }));
  if (props.value && !options.some((o) => o.value === props.value)) options.unshift({ value: props.value, label: code || '…' });
  return (
    <Select
      {...props}
      value={props.value ?? undefined}
      onChange={(v?: string) => props.onChange?.(v ?? null)}
      allowClear
      disabled={!productId}
      aria-label={t('f.salesLineId')}
      placeholder={t('purchase.forStock')}
      popupMatchSelectWidth={false}
      options={options}
    />
  );
}

function Lines({
  known,
  onKnown,
  supplierId,
}: {
  known: Record<string, PurchaseProduct>;
  onKnown: (p: PurchaseProduct) => void;
  supplierId?: string;
}) {
  const { t } = useI18n();
  const form = Form.useFormInstance();
  const lines: Row[] = Form.useWatch('lines', { form, preserve: true }) ?? [];
  const currency: string | undefined = Form.useWatch('currencyCode');
  /** 带出上次的价格;币种不同就不带 */
  const pick = (index: number, p: PurchaseProduct) => {
    onKnown(p);
    if (p.last && p.last.currencyCode === currency) form.setFieldValue(['lines', index, 'unitPrice'], p.last.unitPrice);
    form.setFieldValue(['lines', index, 'salesLineId'], null);
  };
  return (
    <Form.List name="lines">
      {(rows, { add, remove }, { errors }) => (
        <>
          <Table
            className="edit-table"
            size="small"
            rowKey="key"
            pagination={false}
            dataSource={rows}
            scroll={{ x: 980 }}
            locale={{ emptyText: t('err.salesNoLines') }}
            columns={[
              { title: '', width: 36, render: (_, __, i) => <span className="cell-text muted num">{i + 1}</span> },
              {
                title: t('f.product'),
                render: (_, r) => (
                  <>
                    <Form.Item name={[r.name, 'id']} hidden noStyle>
                      <Input />
                    </Form.Item>
                    <Form.Item name={[r.name, 'productId']}>
                      <PurchaseProductSelect aria-label={t('f.product')} supplierId={supplierId} known={known} onPick={(p) => pick(r.name, p)} />
                    </Form.Item>
                  </>
                ),
              },
              {
                title: t('f.salesQuantity'),
                width: 140,
                render: (_, r) => (
                  <Form.Item name={[r.name, 'quantity']}>
                    <InputNumber
                      aria-label={t('f.salesQuantity')}
                      stringMode
                      controls={false}
                      suffix={<span className="muted">{known[lines[r.name]?.productId]?.unitCode}</span>}
                    />
                  </Form.Item>
                ),
              },
              {
                title: t('f.unitPrice'),
                width: 150,
                render: (_, r) => {
                  const last = known[lines[r.name]?.productId]?.last;
                  return (
                    <>
                      <Form.Item name={[r.name, 'unitPrice']}>
                        <InputNumber aria-label={t('f.unitPrice')} stringMode controls={false} />
                      </Form.Item>
                      {last && (
                        <small className="muted num">
                          {t('purchase.lastPrice', { price: grouped(last.unitPrice), currency: last.currencyCode, date: last.date })}
                          <PriceHistoryButton product={known[lines[r.name]!.productId]!} />
                        </small>
                      )}
                    </>
                  );
                },
              },
              { title: t('f.amount'), width: 120, align: 'right', render: (_, r) => <Amount index={r.name} /> },
              {
                title: t('f.salesLineId'),
                width: 180,
                render: (_, r) => (
                  <Form.Item name={[r.name, 'salesLineId']}>
                    <DemandSelect productId={lines[r.name]?.productId} code={lines[r.name]?.salesOrderCode} />
                  </Form.Item>
                ),
              },
              {
                title: t('f.remark'),
                width: 140,
                render: (_, r) => (
                  <Form.Item name={[r.name, 'remark']}>
                    <Input aria-label={t('f.remark')} />
                  </Form.Item>
                ),
              },
              {
                width: 48,
                render: (_, r) => (
                  <Button type="text" icon={<DeleteOutlined />} aria-label={t('act.remove')} title={t('act.remove')} onClick={() => remove(r.name)} />
                ),
              },
            ]}
          />
          <Form.ErrorList errors={errors} />
          <Button icon={<PlusOutlined />} onClick={() => add({ id: newId() })} style={{ marginBottom: 18 }}>
            {t('sales.addLine')}
          </Button>
        </>
      )}
    </Form.List>
  );
}

/** 合计。这里算的只给人看,保存时以后端算的为准 */
function Money({ fixedRate }: { fixedRate?: Row }) {
  const { t } = useI18n();
  const base = useMe().data!.company.baseCurrencyCode;
  const lines: Row[] = Form.useWatch('lines') ?? [];
  const currency: string | undefined = Form.useWatch('currencyCode');
  const date: string | undefined = Form.useWatch('date');
  const decimalsOf = useDecimals();
  const found = useQuery({
    queryKey: ['options', 'rate', 'purchase', currency, date],
    queryFn: () => api<{ rate: string | null; rateDate: string | null }>('GET', `/purchase/options/rate?currencyCode=${currency}&date=${date}`),
    enabled: !fixedRate && Boolean(currency && date),
  }).data;
  const rate = fixedRate ? { rate: fixedRate.rate, rateDate: fixedRate.rateDate } : found;
  const { total } = salesTotals(
    { lines: lines.filter((l) => isNumber(l?.quantity) && isNumber(l?.unitPrice)) as never, charges: [], discount: '0' },
    decimalsOf(currency),
  )!;
  return (
    <TotalsBox
      rows={[]}
      total={<span className="num">{`${grouped(total)} ${currency ?? ''}`}</span>}
      note={
        currency && currency !== base && rate
          ? rate.rate === null
            ? t('sales.noRate')
            : `${t('sales.inBase')} ${grouped(multiply(total, rate.rate, decimalsOf(base)))} ${base} · ${t('sales.rateLine', { rate: rate.rate, date: rate.rateDate! })}`
          : undefined
      }
    />
  );
}
