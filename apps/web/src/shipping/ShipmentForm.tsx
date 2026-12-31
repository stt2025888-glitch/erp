import { DeleteOutlined, PlusOutlined } from '@ant-design/icons';
import { Button, Checkbox, Col, Empty, Form, Input, InputNumber, Row as GridRow, Select, Spin, Table } from 'antd';
import { useQuery } from '@tanstack/react-query';
import { compareDecimal, fromInteger, INCOTERMS, multiply, packingOf, salesTotals, toInteger, type PackingData } from '@erp/shared';
import { api, newId, useLookups, type Row } from '../api';
import { localName, useI18n } from '../i18n';
import { SourceSelect } from '../master/fields';
import { DateItem } from '../sales/common';
import { TotalsBox } from '../sales/SalesView';
import { grouped, TitleCell } from '../ui';
import { ShipmentCustomerSelect, type ShipmentCustomer } from './common';

const isNumber = (v: unknown): v is string => typeof v === 'string' && /^\d{1,14}(\.\d{1,6})?$/.test(v);
const add4 = (a: string, b: string, sign: 1n | -1n) => {
  const total = toInteger(isNumber(a) ? a : '0', 4) + sign * toInteger(b, 4);
  return fromInteger(total < 0n ? 0n : total, 4);
};

/** 发货单的表单。先选客户,再在他还没出完的订单里勾选要出的 */
export function ShipmentForm({ doc, onChanged }: { doc?: Row; onChanged: () => void }) {
  const { t } = useI18n();
  const form = Form.useFormInstance();
  const customerId: string | undefined = Form.useWatch('customerId');
  const currencyCode: string | undefined = Form.useWatch('currencyCode');
  const customer = useQuery({
    queryKey: ['options', 'shipment-customer', customerId],
    queryFn: async () => (await api<ShipmentCustomer[]>('GET', `/shipments/options/customers?id=${customerId}`))[0] ?? null,
    enabled: Boolean(customerId),
  }).data;
  const banks = useQuery({ queryKey: ['options', 'shipment-banks'], queryFn: () => api<Row[]>('GET', '/shipments/options/banks') }).data ?? [];
  const bankId = Form.useWatch('bankAccountId');
  const reset = (currency?: string) => form.setFieldsValue({ currencyCode: currency, lines: [], charges: [], discount: '0', bankAccountId: null });
  return (
    <>
      <section className="form-card">
        <h2>{t('sec.basic')}</h2>
        <GridRow gutter={16}>
          <Col xs={24} md={12}>
            <Form.Item name="customerId" label={t('f.customer')} required extra={doc ? undefined : t('shipping.customerHint')}>
              <ShipmentCustomerSelect
                disabled={Boolean(doc)}
                onPick={(c) => {
                  reset(c.currencies[0]);
                  form.setFieldValue('shipTo', '');
                }}
              />
            </Form.Item>
          </Col>
          <Col xs={12} md={6}>
            <DateItem name="date" label="f.shipDate" required />
          </Col>
          <Col xs={12} md={6}>
            <Form.Item name="currencyCode" label={t('f.currencyCode')} required>
              <Select
                disabled={(customer?.currencies.length ?? 0) < 2}
                placeholder={t('ui.select')}
                onChange={(v: string) => reset(v)}
                options={(customer?.currencies ?? []).map((c) => ({ value: c, label: c }))}
              />
            </Form.Item>
          </Col>
        </GridRow>
      </section>
      <section className="form-card">
        <h2>{t('shipping.pickLines')}</h2>
        {customerId && currencyCode ? (
          <Lines customerId={customerId} currencyCode={currencyCode} doc={doc} onChanged={onChanged} />
        ) : (
          <p className="muted">{t('shipping.pickCustomer')}</p>
        )}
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
          <Col xs={24} md={12}>
            <Form.Item
              name="shipTo"
              label={t('f.shipTo')}
              extra={
                customer &&
                customer.addresses.length > 0 && (
                  <>
                    {t('sales.pickAddress')}
                    {customer.addresses.map((a) => (
                      <Button key={a.id} type="link" size="small" onClick={() => form.setFieldValue('shipTo', [a.consignee, a.address].filter(Boolean).join('\n'))}>
                        {a.label || a.consignee}
                      </Button>
                    ))}
                  </>
                )
              }
            >
              <Input.TextArea autoSize={{ minRows: 2, maxRows: 6 }} />
            </Form.Item>
          </Col>
          <Col xs={24} md={12}>
            <Form.Item name="notifyParty" label={t('f.notifyParty')}>
              <Input.TextArea autoSize={{ minRows: 2, maxRows: 6 }} />
            </Form.Item>
          </Col>
          <Col xs={24} md={12}>
            <Form.Item name="marks" label={t('f.marks')} extra={t('hint.marks')}>
              <Input.TextArea autoSize={{ minRows: 2, maxRows: 6 }} />
            </Form.Item>
          </Col>
          <Col xs={24} md={12}>
            <Form.Item name="bankAccountId" label={t('f.bankAccountId')}>
              <Select
                allowClear
                placeholder={t('ui.select')}
                popupMatchSelectWidth={false}
                options={banks
                  .filter((b) => b.currencyCode === currencyCode && (b.active || b.id === bankId))
                  .map((b) => ({ value: b.id, label: `${b.code} ${b.bankName}` }))}
              />
            </Form.Item>
          </Col>
        </GridRow>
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

type OpenLine = Row & { id: string; order: Row; packing: PackingData };

function Lines({ customerId, currencyCode, doc, onChanged }: { customerId: string; currencyCode: string; doc?: Row; onChanged: () => void }) {
  const { t, locale } = useI18n();
  const form = Form.useFormInstance();
  const lines: Row[] = Form.useWatch('lines', { form, preserve: true }) ?? [];
  const found = useQuery({
    queryKey: ['shipments', 'open-lines', customerId, currencyCode, doc?.id],
    queryFn: () => api<Row[]>('GET', `/shipments/options/lines?customerId=${customerId}&currencyCode=${currencyCode}${doc ? `&except=${doc.id}` : ''}`),
    refetchOnWindowFocus: false,
  });
  const orders = found.data ?? [];
  const rows: OpenLine[] = orders.flatMap((o) => o.lines.map((l: Row) => ({ ...l, order: o })) as OpenLine[]);
  // 已经在草稿里、但订单后来完成或作废了的,也要列出来才能取消勾选
  for (const l of doc?.lines ?? []) {
    if (found.data && !rows.some((r) => r.id === l.salesLineId)) {
      rows.push({ ...l, id: l.salesLineId, left: '0', most: '0', order: { id: l.orderId, code: l.orderCode, charges: [], discount: '0' }, packing: {} as PackingData });
    }
  }
  const fill = (row: OpenLine, quantity: string) => (isNumber(quantity) && row.packing.qtyPerCarton !== undefined ? packingOf(quantity, row.packing) : {});
  const orderOf = (salesLineId: string) => rows.find((r) => r.id === salesLineId)?.order;

  const toggle = (picked: OpenLine[], on: boolean) => {
    const current: Row[] = form.getFieldValue('lines') ?? [];
    const next = on
      ? [...current, ...picked.filter((p) => !current.some((l) => l.salesLineId === p.id)).map((p) => ({ id: newId(), salesLineId: p.id, quantity: p.left, ...fill(p, p.left) }))]
      : current.filter((l) => !picked.some((p) => p.id === l.salesLineId));
    // 第一次勾到某张订单时,把它的费用和折扣带过来;整张订单都取消时拿掉
    const idsOf = (list: Row[]) => new Set(list.map((l) => orderOf(l.salesLineId)?.id));
    const [before, after] = [idsOf(current), idsOf(next)];
    let charges: Row[] = form.getFieldValue('charges') ?? [];
    let discount: string = form.getFieldValue('discount') ?? '0';
    for (const o of new Map(picked.map((p) => [p.order.id, p.order])).values()) {
      if (!before.has(o.id) && after.has(o.id)) {
        charges = [...charges, ...o.charges];
        discount = add4(discount, o.discount, 1n);
        if (before.size === 0) {
          const { tradeTerm, loadingPortId, destinationPortId, bankAccountId, shipTo } = o;
          form.setFieldsValue({ tradeTerm, loadingPortId, destinationPortId, bankAccountId, ...(shipTo && { shipTo }) });
        }
      } else if (before.has(o.id) && !after.has(o.id)) {
        charges = charges.filter((c) => !o.charges.some((x: Row) => x.id === c.id));
        discount = add4(discount, o.discount, -1n);
      }
    }
    form.setFieldsValue({ lines: next, charges, discount });
    onChanged();
  };
  const change = (index: number, row: OpenLine, quantity: string | null) => {
    if (!isNumber(quantity)) return;
    form.setFieldValue(['lines', index], { ...form.getFieldValue(['lines', index]), quantity, ...fill(row, quantity) });
  };

  if (found.isPending) return <Spin />;
  if (rows.length === 0) return <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description={t('shipping.nothingOpen')} />;
  const all = rows.filter((r) => r.left !== '0');
  const chosen = rows.filter((r) => lines.some((l) => l.salesLineId === r.id));
  const at = (r: OpenLine) => lines.findIndex((l) => l.salesLineId === r.id);
  const cell = (r: OpenLine, field: string, label: 'f.cartons' | 'f.netWeight' | 'f.grossWeight' | 'f.volume') =>
    at(r) >= 0 && (
      <Form.Item name={['lines', at(r), field]}>
        {field === 'cartons' ? (
          <InputNumber aria-label={t(label)} controls={false} precision={0} min={0} />
        ) : (
          <InputNumber aria-label={t(label)} stringMode controls={false} />
        )}
      </Form.Item>
    );
  return (
    <>
      <Table<OpenLine>
        className="edit-table"
        size="small"
        rowKey="id"
        pagination={false}
        dataSource={rows}
        scroll={{ x: 1060 }}
        columns={[
          {
            title: (
              <Checkbox
                aria-label={t('shipping.all')}
                checked={chosen.length > 0 && chosen.length === rows.length}
                indeterminate={chosen.length > 0 && chosen.length < rows.length}
                onChange={(e) => toggle(e.target.checked ? all : rows, e.target.checked)}
              />
            ),
            width: 40,
            render: (_, r) => (
              <span className="cell-text">
                <Checkbox aria-label={`${r.order.code} ${r.productCode}`} checked={at(r) >= 0} onChange={(e) => toggle([r], e.target.checked)} />
              </span>
            ),
          },
          {
            title: t('f.orderCode'),
            width: 130,
            render: (_, r) => (
              <>
                <b className="nowrap">{r.order.code}</b>
                <small className="muted" style={{ display: 'block' }}>{r.order.deliveryDate}</small>
              </>
            ),
          },
          { title: t('f.product'), render: (_, r) => <TitleCell title={localName(locale, r as Row)} sub={[r.productCode, r.spec].filter(Boolean).join(' · ')} /> },
          {
            title: t('shipping.left'),
            width: 120,
            align: 'right',
            render: (_, r) => (
              <span className="num nowrap">
                {grouped(r.left)} <span className="muted">{r.unitCode}</span>
              </span>
            ),
          },
          {
            title: t('shipping.quantity'),
            width: 130,
            render: (_, r) =>
              at(r) >= 0 && (
                <Form.Item name={['lines', at(r), 'quantity']}>
                  <InputNumber aria-label={t('shipping.quantity')} stringMode controls={false} onChange={(v) => change(at(r), r, v as string | null)} />
                </Form.Item>
              ),
          },
          { title: t('f.cartons'), width: 90, render: (_, r) => cell(r, 'cartons', 'f.cartons') },
          { title: t('f.netWeight'), width: 110, render: (_, r) => cell(r, 'netWeight', 'f.netWeight') },
          { title: t('f.grossWeight'), width: 110, render: (_, r) => cell(r, 'grossWeight', 'f.grossWeight') },
          { title: t('f.volume'), width: 110, render: (_, r) => cell(r, 'volume', 'f.volume') },
        ]}
      />
      {chosen.some((r) => compareDecimal(r.left, lines[at(r)]?.quantity && isNumber(lines[at(r)]!.quantity) ? lines[at(r)]!.quantity : '0') < 0) && (
        <p className="muted">{t('shipping.over')}</p>
      )}
      <Money currencyCode={currencyCode} rows={rows} lines={lines} decimals={orders[0]?.currencyDecimals ?? doc?.currencyDecimals} />
    </>
  );
}

function Money({ currencyCode, rows, lines, decimals }: { currencyCode: string; rows: OpenLine[]; lines: Row[]; decimals?: number }) {
  const { t } = useI18n();
  const lookups = useLookups().data;
  const digits = decimals ?? (lookups?.currencies.find((c) => c.code === currencyCode) as Row | undefined)?.decimals ?? 2;
  const charges: Row[] = Form.useWatch('charges') ?? [];
  const discount: unknown = Form.useWatch('discount');
  const totals = salesTotals(
    {
      lines: lines.flatMap((l) => {
        const price = rows.find((r) => r.id === l.salesLineId)?.unitPrice;
        return isNumber(l.quantity) && price !== undefined ? [{ quantity: l.quantity, unitPrice: price }] : [];
      }),
      charges: charges.filter((c) => isNumber(c?.amount)) as never,
      discount: isNumber(discount) ? discount : '0',
    },
    digits,
  );
  const money = (v: string) => <span className="num">{`${grouped(v)} ${currencyCode}`}</span>;
  const cartons = lines.reduce((s, l) => s + (Number(l.cartons) || 0), 0);
  const sum = (field: string) => fromInteger(lines.reduce((s, l) => s + (isNumber(l[field]) ? toInteger(multiply(l[field], '1', 6), 6) : 0n), 0n), 6);
  return (
    <div className="money">
      <div>
        <Form.Item name="discount" label={t('f.discount')} extra={t('shipping.chargeHint')} style={{ maxWidth: 320 }}>
          <InputNumber stringMode controls={false} style={{ width: 220 }} />
        </Form.Item>
        <Form.List name="charges">
          {(items, { add, remove }) => (
            <>
              {items.map((r) => (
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
                  <Button type="text" icon={<DeleteOutlined />} aria-label={t('act.remove')} title={t('act.remove')} onClick={() => remove(r.name)} />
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
        rows={[
          ...(cartons ? ([[t('f.cartons'), <span className="num">{grouped(String(cartons))}</span>]] as const) : []),
          ...(sum('grossWeight') !== '0' ? ([[t('f.grossWeight'), <span className="num">{`${grouped(sum('grossWeight'))} kg`}</span>]] as const) : []),
          ...(sum('volume') !== '0' ? ([[t('f.volume'), <span className="num">{`${grouped(sum('volume'))} m³`}</span>]] as const) : []),
          ...(totals ? ([[t('sales.goods'), money(totals.goods)]] as const) : []),
        ]}
        total={totals ? money(totals.total) : t('err.discountTooLarge')}
      />
    </div>
  );
}
