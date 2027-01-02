import { useEffect, useState } from 'react';
import { DeleteOutlined, PlusOutlined, SnippetsOutlined, SplitCellsOutlined } from '@ant-design/icons';
import { Alert, AutoComplete, Button, Col, DatePicker, Form, Input, InputNumber, Row as GridRow, Select, Table } from 'antd';
import { keepPreviousData, useQuery } from '@tanstack/react-query';
import dayjs from 'dayjs';
import { compareDecimal, convertPrice, INCOTERMS, isZero, marginPercentOf, multiply, salesTotals, standardPrice, wholeCartons, type BomProduct, type PriceTier, type SalesKind } from '@erp/shared';
import { api, newId, useLookups, useMe, type Row } from '../api';
import { ProductSelect } from '../bom/ProductSelect';
import { useI18n } from '../i18n';
import { SourceSelect } from '../master/fields';
import { grouped } from '../ui';
import { Balance } from '../master/Balance';
import { CustomerSelect, DateItem, OldRate, type CustomerOption } from './common';
import { PasteLines } from './PasteLines';
import { TotalsBox } from './SalesView';

const isNumber = (v: unknown): v is string => typeof v === 'string' && /^\d{1,14}(\.\d{1,6})?$/.test(v);

/** 报价单和订单共用的表单内容。fixed 表示正在变更:客户、币种和日期不能改 */
export function SalesForm({
  kind,
  fixed,
  prefilled,
  doc,
  known,
  onKnown,
  onTouched,
}: {
  kind: SalesKind;
  fixed: boolean;
  /** 客户是从别的页面带来的,打开时就要带出他的交易条件 */
  prefilled: boolean;
  doc?: Row;
  known: Record<string, BomProduct>;
  onKnown: (p: BomProduct) => void;
  /** 用按钮填进表单时不会触发 onValuesChange,要自己说有改动,否则没保存就能提交。传填了什么,就去掉那几格的红字 */
  onTouched: (changed?: Row) => void;
}) {
  const { t } = useI18n();
  const form = Form.useFormInstance();
  const customerId: string | undefined = Form.useWatch('customerId');
  const currency: string | undefined = Form.useWatch('currencyCode');
  const date: string | undefined = Form.useWatch('date');
  const customer = useQuery({
    queryKey: ['options', 'customer', kind, customerId],
    queryFn: async () => (await api<CustomerOption[]>('GET', `/sales/${kind}/options/customers?id=${customerId}`))[0] ?? null,
    enabled: Boolean(customerId),
  }).data;
  const banks = useQuery({
    queryKey: ['options', 'banks', kind],
    queryFn: () => api<Row[]>('GET', `/sales/${kind}/options/banks`),
    enabled: kind === 'orders',
  }).data;

  const address = (a: CustomerOption['addresses'][number]) => [a.consignee, a.address].filter(Boolean).join('\n');
  /** 换客户时带出他的交易条件,之后仍可以在这张单上改 */
  const pickCustomer = (c: CustomerOption) =>
    form.setFieldsValue({
      currencyCode: c.currencyCode,
      tradeTerm: c.tradeTerm,
      destinationPortId: c.destinationPortId,
      paymentTermId: c.paymentTermId,
      contactName: c.contacts[0]?.name ?? '',
      shipTo: c.addresses[0] ? address(c.addresses[0]) : '',
      bankAccountId: null,
    });
  const [filled, setFilled] = useState(!prefilled);
  useEffect(() => {
    if (filled || !customer) return;
    pickCustomer(customer);
    setFilled(true);
  }, [filled, customer]);
  const bankOptions = (selected?: string | null) =>
    (banks ?? [])
      .filter((b) => b.id === selected || (b.active && b.currencyCode === currency))
      .map((b) => ({ value: b.id, label: `${b.code} ${b.bankName}` }));
  const bankId = Form.useWatch('bankAccountId');

  return (
    <>
      <section className="form-card">
        <h2>{t('sec.basic')}</h2>
        <GridRow gutter={16}>
          <Col xs={24} md={12}>
            <Form.Item name="customerId" label={t('f.customer')} required>
              <CustomerSelect kind={kind} disabled={fixed} onPick={pickCustomer} />
            </Form.Item>
            {customerId && <Balance id={customerId} brief />}
          </Col>
          <Col xs={12} md={6}>
            <DateItem name="date" label="f.documentDate" required disabled={fixed} />
          </Col>
          <Col xs={12} md={6}>
            <Form.Item name="currencyCode" label={t('f.currencyCode')} required>
              <SourceSelect source={{ lookup: 'currencies', by: 'code' }} disabled={fixed} />
            </Form.Item>
          </Col>
          <Col xs={24} md={12}>
            <Form.Item name="contactName" label={t('f.contactName')}>
              <AutoComplete options={(customer?.contacts ?? []).map((c) => ({ value: c.name }))} />
            </Form.Item>
          </Col>
          <Col xs={24} md={12}>
            <Form.Item name="customerRef" label={t(kind === 'orders' ? 'f.customerPo' : 'f.customerRef')}>
              <Input />
            </Form.Item>
          </Col>
          <Col span={24}>
            <Form.Item
              name="shipTo"
              label={t('f.shipTo')}
              extra={
                customer &&
                customer.addresses.length > 1 && (
                  <>
                    {t('sales.pickAddress')}
                    {customer.addresses.map((a) => (
                      <Button key={a.id} type="link" size="small" onClick={() => { form.setFieldValue('shipTo', address(a)); onTouched(); }}>
                        {a.label}
                      </Button>
                    ))}
                  </>
                )
              }
            >
              <Input.TextArea autoSize={{ minRows: 2, maxRows: 6 }} />
            </Form.Item>
          </Col>
        </GridRow>
      </section>

      <section className="form-card">
        <h2>{t('sec.trade')}</h2>
        <GridRow gutter={16}>
          <Col xs={24} md={8}>
            <Form.Item name="tradeTerm" label={t('f.tradeTerm')} required>
              <SourceSelect source={{ enum: INCOTERMS }} />
            </Form.Item>
          </Col>
          <Col xs={12} md={8}>
            <Form.Item name="loadingPortId" label={t('f.loadingPortId')}>
              <SourceSelect source={{ lookup: 'ports', by: 'id' }} allowClear />
            </Form.Item>
          </Col>
          <Col xs={12} md={8}>
            <Form.Item name="destinationPortId" label={t('f.destinationPortId')}>
              <SourceSelect source={{ lookup: 'ports', by: 'id' }} allowClear />
            </Form.Item>
          </Col>
          <Col xs={24} md={8}>
            <Form.Item name="paymentTermId" label={t('f.paymentTermId')} required>
              <SourceSelect source={{ lookup: 'paymentTerms', by: 'id' }} />
            </Form.Item>
          </Col>
          <Col xs={24} md={8}>
            <DateItem
              name={kind === 'quotations' ? 'validUntil' : 'deliveryDate'}
              label={kind === 'quotations' ? 'f.validUntil' : 'f.deliveryDate'}
              required
              extra={
                date &&
                (kind === 'quotations' ? [15, 30, 60] : [30, 45, 60]).map((n) => (
                  <Button
                    key={n}
                    type="link"
                    size="small"
                    onClick={() => {
                      const value = { [kind === 'quotations' ? 'validUntil' : 'deliveryDate']: dayjs(date).add(n, 'day').format('YYYY-MM-DD') };
                      form.setFieldsValue(value);
                      onTouched(value);
                    }}
                  >
                    {t('sales.inDays', { n })}
                  </Button>
                ))
              }
            />
          </Col>
          {kind === 'orders' && (
            <Col xs={24} md={8}>
              <Form.Item name="tolerancePercent" label={t('f.tolerancePercent')}>
                <InputNumber stringMode controls={false} style={{ width: '100%' }} />
              </Form.Item>
            </Col>
          )}
          {kind === 'orders' && (
            <Col xs={24} md={12}>
              <Form.Item name="bankAccountId" label={t('f.bankAccountId')}>
                <Select allowClear placeholder={t('ui.select')} options={bankOptions(bankId)} popupMatchSelectWidth={false} />
              </Form.Item>
            </Col>
          )}
          <Col xs={24} md={kind === 'orders' ? 12 : 8}>
            <Form.Item name="leadTime" label={t('f.leadTime')} extra={t('hint.leadTime')}>
              <Input />
            </Form.Item>
          </Col>
        </GridRow>
      </section>

      <section className="form-card">
        <h2>{t('sales.lines')}</h2>
        {!fixed && <ConvertPrices kind={kind} onTouched={onTouched} />}
        <Lines kind={kind} fixed={fixed} known={known} onKnown={onKnown} docId={doc?.id} onTouched={onTouched} />
        <Money kind={kind} fixedRate={fixed ? doc : undefined} />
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

/** 换了币种,明细里的单价还是原来的数字。问一下要不要按汇率换算,不自动改 */
function ConvertPrices({ kind, onTouched }: { kind: SalesKind; onTouched: (changed?: Row) => void }) {
  const { t } = useI18n();
  const form = Form.useFormInstance();
  const currency: string | undefined = Form.useWatch('currencyCode');
  const date: string | undefined = Form.useWatch('date');
  const priced = ((Form.useWatch('lines') ?? []) as Row[]).some((l) => isNumber(l?.unitPrice) && !isZero(l.unitPrice));
  const decimals = useDecimals()(currency);
  /** 单价现在是按哪种币种填的 */
  const [meant, setMeant] = useState<string>();
  useEffect(() => {
    if (currency && (!meant || !priced)) setMeant(currency);
  }, [currency, meant, priced]);
  const ask = Boolean(priced && meant && currency && meant !== currency);
  const from = useRate(kind, meant, date, ask)?.rate;
  const to = useRate(kind, currency, date, ask)?.rate;
  if (!ask) return null;
  const convert = () => {
    const rates = { from: from!, to: to! };
    const money = (v: unknown, places: number) => (isNumber(v) && !isZero(v) ? convertPrice(v, rates, places) : v);
    const next = {
      lines: (form.getFieldValue('lines') as Row[]).map((l) => ({ ...l, unitPrice: money(l?.unitPrice, 4) })),
      charges: ((form.getFieldValue('charges') ?? []) as Row[]).map((c) => ({ ...c, amount: money(c?.amount, decimals) })),
      discount: money(form.getFieldValue('discount'), decimals),
    };
    form.setFieldsValue(next);
    onTouched(next);
    setMeant(currency);
  };
  return (
    <Alert
      type="warning"
      showIcon
      style={{ marginBottom: 14 }}
      title={t('convert.ask', { from: meant!, to: currency! })}
      description={from && to ? t('convert.rate', { from: meant!, to: currency!, rate: grouped(convertPrice('1', { from, to }, 6)) }) : t('convert.noRate')}
      action={
        <span className="tags">
          <Button size="small" type="primary" disabled={!from || !to} onClick={convert}>
            {t('convert.go')}
          </Button>
          <Button size="small" onClick={() => setMeant(currency)}>
            {t('convert.keep')}
          </Button>
        </span>
      }
    />
  );
}

const useDecimals = () => {
  const lookups = useLookups().data;
  return (code?: string) => (lookups?.currencies.find((c) => c.code === code) as Row | undefined)?.decimals ?? 2;
};

/** 跟着所选的产品显示它的单位 */
function Unit({ known, index }: { known: Record<string, BomProduct>; index: number }) {
  const productId = Form.useWatch(['lines', index, 'productId']);
  return <span className="muted">{known[productId]?.unitCode ?? ''}</span>;
}

function Amount({ index }: { index: number }) {
  const line: Row | undefined = Form.useWatch(['lines', index]);
  const decimals = useDecimals()(Form.useWatch('currencyCode'));
  if (!isNumber(line?.quantity) || !isNumber(line?.unitPrice)) return <span className="cell-text muted">–</span>;
  return <b className="cell-text num">{grouped(multiply(line.quantity, line.unitPrice, decimals))}</b>;
}

/** 单据日期当天用的汇率 */
const useRate = (kind: SalesKind, currency: string | undefined, date: string | undefined, enabled: boolean) =>
  useQuery({
    queryKey: ['options', 'rate', kind, currency, date],
    queryFn: () => api<{ rate: string | null; rateDate: string | null }>('GET', `/sales/${kind}/options/rate?currencyCode=${currency}&date=${date}`),
    enabled: enabled && Boolean(currency && date),
  }).data;

interface LastPrice {
  productId: string;
  unitPrice: string;
  quantity: string;
  code: string;
  date: string;
}
interface PriceHints {
  last: LastPrice[];
  itemNos: { productId: string; customerItemNo: string }[];
  standard: { productId: string; tiers: PriceTier[] }[];
  agreed: { productId: string; tiers: PriceTier[]; validTo: string | null }[];
  stock: { productId: string; available: string }[];
  packing: { productId: string; minOrder: string | null; qtyPerCarton: string | null }[];
  /** 只有能看利润的人才有 */
  costs?: { minMarginPercent: string | null; products: { productId: string; cost: string }[] };
}

/** 仓库里现在还能用多少,已经留给别的订单的不算。不够时标出来,不拦住 */
function StockHint({ index, hints }: { index: number; hints?: PriceHints }) {
  const { t } = useI18n();
  const productId = Form.useWatch(['lines', index, 'productId']);
  const quantity = Form.useWatch(['lines', index, 'quantity']);
  const available = hints?.stock.find((x) => x.productId === productId)?.available;
  if (available === undefined) return null;
  const short = isNumber(quantity) && compareDecimal(available, quantity) < 0;
  return <small className={`num block ${short ? 'rate-stale' : 'muted'}`}>{t('sales.availableNow', { n: grouped(available) })}</small>;
}

/** 这个单价按参考成本的利润率,没算整单折扣。只有能看利润的人看得到 */
function MarginHint({ kind, index, hints }: { kind: SalesKind; index: number; hints?: PriceHints }) {
  const { t } = useI18n();
  const base = useMe().data!.company.baseCurrencyCode;
  const productId = Form.useWatch(['lines', index, 'productId']);
  const unitPrice = Form.useWatch(['lines', index, 'unitPrice']);
  const rate = useRate(kind, Form.useWatch('currencyCode'), Form.useWatch('date'), Boolean(hints?.costs))?.rate;
  const cost = hints?.costs?.products.find((x) => x.productId === productId)?.cost;
  if (!cost || !rate || !isNumber(unitPrice) || isZero(unitPrice)) return null;
  const percent = marginPercentOf({ cost, rate, unitPrice });
  const least = hints?.costs?.minMarginPercent;
  const low = percent.startsWith('-') || (least && compareDecimal(percent, least) < 0);
  return (
    <small className={`num block ${low ? 'loss' : 'muted'}`} title={t('sales.marginFrom', { cost: grouped(cost), base })}>
      {t('price.margin', { percent })}
    </small>
  );
}

/** 低于起订量、装不满整箱时提醒,点一下改成起订量或整箱数。不拦住 */
function PackingHint({ index, hints, onTouched }: { index: number; hints?: PriceHints; onTouched: () => void }) {
  const { t } = useI18n();
  const form = Form.useFormInstance();
  const productId = Form.useWatch(['lines', index, 'productId']);
  const quantity = Form.useWatch(['lines', index, 'quantity']);
  const packing = hints?.packing.find((x) => x.productId === productId);
  if (!packing || !isNumber(quantity) || compareDecimal(quantity, '0') <= 0) return null;
  const fill = (value: string) => {
    const lines: Row[] = form.getFieldValue('lines');
    form.setFieldValue('lines', lines.map((l, i) => (i === index ? { ...l, quantity: value } : l)));
    onTouched();
  };
  const few = packing.minOrder !== null && compareDecimal(quantity, packing.minOrder) < 0;
  const full = packing.qtyPerCarton ? wholeCartons(quantity, packing.qtyPerCarton) : quantity;
  return (
    <>
      {few && (
        <Button type="link" size="small" className="last-price num rate-stale" onClick={() => fill(packing.minOrder!)}>
          {t('sales.minOrder', { n: grouped(packing.minOrder!) })}
        </Button>
      )}
      {!few && compareDecimal(full, quantity) > 0 && (
        <Button type="link" size="small" className="last-price num" title={t('sales.perCarton', { n: grouped(packing.qtyPerCarton!) })} onClick={() => fill(full)}>
          {t('sales.fullCartons', { n: grouped(full) })}
        </Button>
      )}
    </>
  );
}

/** 客户自己的货号。换了产品而且还没填时,带出上次写的 */
function CustomerItemNo({ index, hints }: { index: number; hints?: PriceHints }) {
  const { t } = useI18n();
  const form = Form.useFormInstance();
  const productId = Form.useWatch(['lines', index, 'productId']);
  const before = hints?.itemNos.find((x) => x.productId === productId)?.customerItemNo;
  useEffect(() => {
    // 已经保存过的行是空字串,不会再自动填
    if (before && form.getFieldValue(['lines', index, 'customerItemNo']) === undefined) form.setFieldValue(['lines', index, 'customerItemNo'], before);
  }, [before, form, index]);
  return (
    <Form.Item name={[index, 'customerItemNo']}>
      <Input size="small" aria-label={t('f.customerItemNo')} placeholder={t('f.customerItemNo')} />
    </Form.Item>
  );
}

/** 上次给这个客户的单价和标准价,点一下填进来 */
function PriceHint({ index, hints, onTouched }: { index: number; hints?: PriceHints; onTouched: () => void }) {
  const { t } = useI18n();
  const form = Form.useFormInstance();
  const productId = Form.useWatch(['lines', index, 'productId']);
  const current = Form.useWatch(['lines', index, 'unitPrice']);
  const quantity = Form.useWatch(['lines', index, 'quantity']);
  const last = hints?.last.find((p) => p.productId === productId);
  const tiers = hints?.standard.find((p) => p.productId === productId)?.tiers ?? [];
  const standard = tiers.length && isNumber(quantity) ? standardPrice(tiers, quantity) : null;
  const deal = hints?.agreed.find((p) => p.productId === productId);
  const agreed = deal && isNumber(quantity) ? standardPrice(deal.tiers, quantity) : null;
  /** 填了单价,却和谈好的不一样 */
  const differs = agreed !== null && isNumber(current) && compareDecimal(current, agreed) !== 0;
  const fill = (unitPrice: string) => {
    const lines: Row[] = form.getFieldValue('lines');
    // 整个 lines 一起设,金额和合计才会跟着更新;和手动输入一样算作有改动
    form.setFieldValue('lines', lines.map((l, i) => (i === index ? { ...l, unitPrice } : l)));
    onTouched();
  };
  return (
    <>
      {agreed && agreed !== current && (
        <Button
          type="link"
          size="small"
          className={`last-price num${differs ? ' rate-stale' : ''}`}
          title={[...deal!.tiers.map((p) => `≥ ${grouped(p.minQuantity)}: ${grouped(p.unitPrice)}`), deal!.validTo ? t('agreed.until', { date: deal!.validTo }) : ''].filter(Boolean).join('\n')}
          onClick={() => fill(agreed)}
        >
          {t('agreed.price', { price: grouped(agreed) })}
        </Button>
      )}
      {standard && standard !== current && (
        <Button
          type="link"
          size="small"
          className="last-price num"
          title={tiers.map((p) => `≥ ${grouped(p.minQuantity)}: ${grouped(p.unitPrice)}`).join('\n')}
          onClick={() => fill(standard)}
        >
          {t('price.standard', { price: grouped(standard) })}
        </Button>
      )}
      {last && last.unitPrice !== current && (
        <Button
          type="link"
          size="small"
          className="last-price num"
          title={t('sales.lastPriceFrom', { date: last.date, code: last.code, quantity: grouped(last.quantity) })}
          onClick={() => fill(last.unitPrice)}
        >
          {t('sales.lastPrice', { price: grouped(last.unitPrice) })}
        </Button>
      )}
    </>
  );
}

function Lines({
  kind,
  fixed,
  docId,
  known,
  onKnown,
  onTouched,
}: {
  kind: SalesKind;
  docId?: string;
  known: Record<string, BomProduct>;
  onKnown: (p: BomProduct) => void;
  onTouched: (changed?: Row) => void;
  /** 变更时保留的行用当时的成本,这里算不准,不显示利润率 */
  fixed: boolean;
}) {
  const { t } = useI18n();
  const form = Form.useFormInstance();
  const customerId: string | undefined = Form.useWatch('customerId');
  const currencyCode: string | undefined = Form.useWatch('currencyCode');
  const lines: Row[] = Form.useWatch('lines') ?? [];
  const date: string | undefined = Form.useWatch('date');
  const [pasting, setPasting] = useState(false);
  const productIds = [...new Set(lines.map((l) => l?.productId).filter(Boolean))].sort();
  const hints = useQuery({
    queryKey: ['options', 'prices', kind, customerId, currencyCode, date, docId, productIds],
    queryFn: () => api<PriceHints>('POST', `/sales/${kind}/options/prices`, { customerId, currencyCode, productIds, date: date || undefined, exceptId: docId }),
    enabled: Boolean(customerId && currencyCode && productIds.length),
    placeholderData: keepPreviousData,
  }).data;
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
            scroll={{ x: 900 }}
            locale={{ emptyText: t('err.salesNoLines') }}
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
                      <ProductSelect
                        url={`/sales/${kind}/options/products`}
                        aria-label={t('f.product')}
                        known={known}
                        onPick={(p) => {
                          onKnown(p);
                          // 货号是原来那个产品的,换了产品就清掉,再带出新产品的
                          form.setFieldValue(['lines', r.name, 'customerItemNo'], undefined);
                        }}
                      />
                    </Form.Item>
                    <CustomerItemNo index={r.name} hints={hints} />
                  </>
                ),
              },
              {
                title: t('f.salesQuantity'),
                width: 150,
                render: (_, r) => (
                  <>
                  <Form.Item name={[r.name, 'quantity']}>
                    <InputNumber
                      aria-label={t('f.salesQuantity')}
                      stringMode
                      controls={false}
                      suffix={<Unit known={known} index={r.name} />}
                    />
                  </Form.Item>
                    <StockHint index={r.name} hints={hints} />
                    <PackingHint index={r.name} hints={hints} onTouched={onTouched} />
                  </>
                ),
              },
              {
                title: t('f.unitPrice'),
                width: 130,
                render: (_, r) => (
                  <>
                    <Form.Item name={[r.name, 'unitPrice']}>
                      <InputNumber aria-label={t('f.unitPrice')} stringMode controls={false} />
                    </Form.Item>
                    {!fixed && <MarginHint kind={kind} index={r.name} hints={hints} />}
                    <PriceHint index={r.name} hints={hints} onTouched={onTouched} />
                  </>
                ),
              },
              { title: t('f.amount'), width: 130, align: 'right', render: (_, r) => <Amount index={r.name} /> },
              {
                title: kind === 'orders' ? `${t('f.remark')} / ${t('f.deliveryDate')}` : t('f.remark'),
                width: 170,
                render: (_, r) => (
                  <>
                    <Form.Item name={[r.name, 'remark']}>
                      <Input aria-label={t('f.remark')} />
                    </Form.Item>
                    {kind === 'orders' && (
                      <Form.Item name={[r.name, 'deliveryDate']} getValueProps={(v) => ({ value: v ? dayjs(v) : null })} normalize={(v) => v?.format('YYYY-MM-DD') ?? null}>
                        <DatePicker size="small" aria-label={t('batch.date')} placeholder={t('batch.same')} style={{ width: '100%' }} />
                      </Form.Item>
                    )}
                  </>
                ),
              },
              {
                width: 52,
                render: (_, r) => (
                  <>
                    <Button
                      type="text"
                      icon={<DeleteOutlined />}
                      aria-label={t('act.remove')}
                      title={t('act.remove')}
                      onClick={() => remove(r.name)}
                    />
                    {kind === 'orders' && lines[r.name]?.productId && (
                      <Button
                        type="text"
                        icon={<SplitCellsOutlined />}
                        aria-label={t('batch.split')}
                        title={t('batch.split')}
                        onClick={() => add({ ...form.getFieldValue(['lines', r.name]), id: newId(), quantity: null, deliveryDate: null }, r.name + 1)}
                      />
                    )}
                  </>
                ),
              },
            ]}
          />
          <Form.ErrorList errors={errors} />
          <div className="tags" style={{ marginBottom: 18 }}>
            <Button icon={<PlusOutlined />} onClick={() => add({ id: newId() })}>
              {t('sales.addLine')}
            </Button>
            <Button icon={<SnippetsOutlined />} onClick={() => setPasting(true)}>
              {t('paste.button')}
            </Button>
          </div>
          {pasting && (
            <PasteLines
              kind={kind}
              customerId={customerId}
              room={200 - lines.filter((l) => l?.productId).length}
              onClose={() => setPasting(false)}
              onAdd={(added, products) => {
                products.forEach(onKnown);
                // 还没选产品的空行去掉
                const next = [...(form.getFieldValue('lines') ?? []).filter((l: Row) => l?.productId), ...added];
                form.setFieldValue('lines', next);
                onTouched({ lines: next });
              }}
            />
          )}
        </>
      )}
    </Form.List>
  );
}

/** 折扣、其他费用和合计。这里算的只给人看,保存时以后端算的为准 */
function Money({ kind, fixedRate }: { kind: SalesKind; fixedRate?: Row }) {
  const { t } = useI18n();
  const base = useMe().data!.company.baseCurrencyCode;
  const lines: Row[] = Form.useWatch('lines') ?? [];
  const charges: Row[] = Form.useWatch('charges') ?? [];
  const discount: unknown = Form.useWatch('discount');
  const currency: string | undefined = Form.useWatch('currencyCode');
  const date: string | undefined = Form.useWatch('date');
  const decimalsOf = useDecimals();
  const found = useRate(kind, currency, date, !fixedRate);
  const rate = fixedRate ? { rate: fixedRate.rate, rateDate: fixedRate.rateDate } : found;

  const totals = salesTotals(
    {
      lines: lines.filter((l) => isNumber(l?.quantity) && isNumber(l?.unitPrice)) as never,
      charges: charges.filter((c) => isNumber(c?.amount)) as never,
      discount: isNumber(discount) ? discount : '0',
    },
    decimalsOf(currency),
  );
  const money = (v: string) => <span className="num">{`${grouped(v)} ${currency ?? ''}`}</span>;
  return (
    <div className="money">
      <div>
        <Form.Item name="discount" label={t('f.discount')} extra={t('hint.discount')} style={{ maxWidth: 220 }}>
          <InputNumber stringMode controls={false} style={{ width: '100%' }} />
        </Form.Item>
        <Form.List name="charges">
          {(rows, { add, remove }) => (
            <>
              {rows.map((r) => (
                <div className="charge-row" key={r.key}>
                  <Form.Item name={[r.name, 'id']} hidden noStyle>
                    <Input />
                  </Form.Item>
                  <Form.Item name={[r.name, 'name']}>
                    <Input aria-label={t('f.chargeName')} placeholder={t('f.chargeName')} />
                  </Form.Item>
                  <Form.Item name={[r.name, 'amount']}>
                    <InputNumber aria-label={t('f.amount')} placeholder={t('f.amount')} stringMode controls={false} style={{ width: '100%' }} />
                  </Form.Item>
                  <Button
                    type="text"
                    icon={<DeleteOutlined />}
                    aria-label={t('act.remove')}
                    title={t('act.remove')}
                    onClick={() => remove(r.name)}
                  />
                </div>
              ))}
              <Button icon={<PlusOutlined />} onClick={() => add({ id: newId() })} style={{ marginBottom: 18 }}>
                {t('sales.addCharge')}
              </Button>
            </>
          )}
        </Form.List>
      </div>
      <TotalsBox
        rows={totals ? [[t('sales.goods'), money(totals.goods)]] : []}
        total={totals ? money(totals.total) : t('err.discountTooLarge')}
        note={
          currency && currency !== base && rate
            ? rate.rate === null
              ? (
                t('sales.noRate')
              ) : (
                <>
                  {`${totals ? `${t('sales.inBase')} ${grouped(multiply(totals.total, rate.rate!, decimalsOf(base)))} ${base} · ` : ''}${t('sales.rateLine', { rate: rate.rate!, date: rate.rateDate! })}`}
                  {!fixedRate && <OldRate rateDate={rate.rateDate} date={date} />}
                </>
              )
            : undefined
        }
      />
    </div>
  );
}
