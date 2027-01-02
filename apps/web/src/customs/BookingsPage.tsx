import { useState } from 'react';
import { DeleteOutlined, PlusOutlined, PrinterOutlined } from '@ant-design/icons';
import { Button, Checkbox, Col, Form, Input, InputNumber, Modal, Row as GridRow, Select, Table } from 'antd';
import { useQuery } from '@tanstack/react-query';
import { Link, useSearchParams } from 'react-router';
import { BL_TYPES, BOOKING_SHIPMENT_FIELDS, BOOKING_STATUSES, bookingSchema, CONTAINER_TYPES, FORWARDER_FEE_TYPES, forwarderBillSchema, FREIGHT_TERMS, fromInteger, toInteger, TRANSPORT_MODES } from '@erp/shared';
import { api, newId, useCan, useMe, type Row } from '../api';
import { FailureAlert, useSubmit } from '../forms';
import { Money } from '../finance/common';
import { useI18n, type Key } from '../i18n';
import { ListPage, OpenLink } from '../ListPage';
import { SourceSelect } from '../master/fields';
import { DateItem, localToday } from '../sales/common';
import { SalesFiles } from '../sales/SalesFiles';
import { grouped, Info, TitleCell } from '../ui';
import { ActionModal, ClockItem, isNumber, PartyItems, RecordDrawer, ShipmentSelect, StateTag, SupplierSelect } from './common';

export const containersText = (list: { type: string; count: number }[]) => list.map((c) => `${c.count} × ${c.type}`).join(' + ');
const CUTOFFS = ['docCutoff', 'cyCutoff', 'customsCutoff'] as const;

/** 最近的一个截止时间。过了的不算 */
const nextCutoff = (r: Row, today: string) =>
  CUTOFFS.map((k) => ({ k, at: r[k] as string })).filter((c) => c.at && c.at.slice(0, 10) >= today).sort((a, b) => a.at.localeCompare(b.at))[0];

export function BookingsPage() {
  const { t } = useI18n();
  const can = useCan();
  const today = localToday();
  return (
    <ListPage
      title={t('bookings')}
      name={t('booking.name')}
      url={`/bookings`}
      search={t('booking.search')}
      emptyText={t('booking.empty')}
      newLabel={can('customs.edit') ? t('booking.new') : undefined}
      tools={(tools) => (
        <>
          <Link to="/sailings">
            <Button>{t('sailings')}</Button>
          </Link>
          <Link to="/container-loading">
            <Button>{t('container-loading')}</Button>
          </Link>
          {can('customs.edit') && (
            <Button type="primary" icon={<PlusOutlined />} onClick={() => tools.change({ open: 'new' }, false)}>
              {t('booking.new')}
            </Button>
          )}
        </>
      )}
      status={{ label: t('booking.live'), options: [{ value: 'SOON', label: t('booking.soon') }, ...BOOKING_STATUSES.map((s) => ({ value: s, label: t(`booking.status.${s}`) })), { value: 'all', label: t('ui.all') }] }}
      filters={(tools) => (
        <Select
          allowClear
          aria-label={t('f.mode')}
          placeholder={t('f.mode')}
          style={{ width: 150 }}
          value={tools.params.get('mode') ?? undefined}
          onChange={(mode?: string) => tools.change({ mode: mode ?? null })}
          options={TRANSPORT_MODES.map((v) => ({ value: v, label: t(`booking.mode.${v}`) }))}
        />
      )}
      columns={() => [
        {
          title: t('f.customer'),
          render: (_, r) => (
            <OpenLink id={r.id}>
              <TitleCell mark title={r.customerName} sub={`${r.code} · ${r.shipmentCode}`} />
            </OpenLink>
          ),
        },
        { title: t('f.mode'), render: (_, r) => <TitleCell title={t(`booking.mode.${r.mode}` as Key)} sub={containersText(r.containers)} /> },
        { title: t('booking.route'), render: (_, r) => <TitleCell title={[r.loadingPort, r.destinationPort].filter(Boolean).join(' → ') || '–'} sub={[r.etd && `ETD ${r.etd}`, r.eta && `ETA ${r.eta}`].filter(Boolean).join(' · ')} /> },
        { title: t('f.forwarder'), render: (_, r) => <TitleCell title={r.forwarder || '–'} sub={r.bookingNo} /> },
        {
          title: t('booking.cutoff'),
          render: (_, r) => {
            const next = r.status === 'VOID' || r.shipmentStatus === 'SHIPPED' ? undefined : nextCutoff(r, today);
            return next && <TitleCell title={next.at} sub={t(`f.${next.k}`)} />;
          },
        },
        {
          title: t('ui.status'),
          width: 170,
          render: (_, r) => (
            <span className="tags">
              <StateTag of="booking" value={r.status} />
              {r.status !== 'VOID' && ['SHIPPED', 'VOID'].includes(r.shipmentStatus) && (
                <span className={`code-chip${r.shipmentStatus === 'VOID' ? ' warn' : ''}`}>{t(r.shipmentStatus === 'VOID' ? 'booking.shipmentVoid' : 'shipping.status.SHIPPED')}</span>
              )}
            </span>
          ),
        },
      ]}
    >
      {(id, { open, close }) => <BookingDrawer key={id} id={id === 'new' ? null : id} onOpen={open} onClose={close} />}
    </ListPage>
  );
}

export function BookingDrawer({ id, onOpen, onClose }: { id: string | null; onOpen: (id: string) => void; onClose: () => void }) {
  const { t } = useI18n();
  const can = useCan();
  const [params] = useSearchParams();
  const [action, setAction] = useState<'BOOK' | 'REOPEN' | 'VOID' | null>(null);
  const canEdit = can('customs.edit');
  const [current, setCurrent] = useState<Row | null>(null);
  const start = (row: Row, next: typeof action) => {
    setCurrent(row);
    setAction(next);
  };
  return (
    <>
      <RecordDrawer
        id={id}
        url="/bookings"
        newTitle={t('booking.new')}
        titleOf={(r) => `${r.code} ${r.shipment.customerName}`}
        tag={(r) => <StateTag of="booking" value={r.status} />}
        schema={bookingSchema}
        initial={{ shipmentId: params.get('shipmentId'), mode: 'FCL', freightTerm: 'COLLECT', blType: 'ORIGINAL', containers: [{ type: '40HQ', count: 1 }], quotes: [] }}
        editable={(r) => canEdit && r.status !== 'VOID'}
        toInput={(v) => ({ ...v, containers: ['FCL', 'RAIL'].includes(v.mode) ? v.containers : [] })}
        formOf={(row) => <BookingForm row={row} />}
        viewOf={(r) => <BookingView row={r} />}
        tabs={(r) => [
          ...(can('expense.view') ? [{ key: 'fees', label: t('booking.fees'), children: <Fees row={r} /> }] : []),
          ...(can('shipment.view') ? [{ key: 'files', label: t('sales.files'), children: <SalesFiles kind="shipments" row={{ id: r.shipmentId, status: r.shipment.status }} canEdit={can('shipment.edit')} /> }] : []),
        ]}
        first={(r) =>
          canEdit && r.status !== 'VOID' && r.shipment.status !== 'SHIPPED' && (
            <Button danger onClick={() => start(r, 'VOID')}>
              {t('booking.cancel')}
            </Button>
          )
        }
        actions={(r) => (
          <>
            {r.status !== 'VOID' && can('shipment.view') && (
              <Link to={`/container-loading?from=shipments&id=${r.shipmentId}`}>
                <Button>{t('container-loading')}</Button>
              </Link>
            )}
            {r.status !== 'VOID' && (
              <Button icon={<PrinterOutlined />} href={`/print/bookings/${id}`} target="_blank">
                {t('booking.print')}
              </Button>
            )}
            {canEdit && r.status === 'BOOKED' && <Button onClick={() => start(r, 'REOPEN')}>{t('booking.REOPEN')}</Button>}
            {canEdit && r.status === 'DRAFT' && (
              <Button type="primary" onClick={() => start(r, 'BOOK')}>
                {t('booking.BOOK')}
              </Button>
            )}
          </>
        )}
        onOpen={onOpen}
        onClose={onClose}
      />
      {action && current && (
        <ActionModal
          title={t(action === 'VOID' ? 'booking.cancelTitle' : `booking.${action}`, { name: current.code })}
          text={t(`booking.${action}Text`)}
          okText={t(action === 'VOID' ? 'booking.cancel' : `booking.${action}`)}
          danger={action === 'VOID'}
          fields={action === 'BOOK' ? [{ name: 'on', label: 'f.bookedOn', kind: 'date', required: true }] : [{ name: 'note', label: 'f.reason', kind: 'area', required: action === 'VOID' }]}
          onClose={() => setAction(null)}
          send={(v) => api('POST', `/bookings/${id}/action`, { ...v, version: current.version, action })}
        />
      )}
    </>
  );
}

const enumOptions = (t: (k: Key) => string, prefix: string, values: readonly string[]) => values.map((v) => ({ value: v, label: t(`${prefix}.${v}` as Key) }));

function BookingForm({ row }: { row?: Row }) {
  const { t } = useI18n();
  const form = Form.useFormInstance();
  const mode = Form.useWatch('mode');
  const shipmentId: string | undefined = Form.useWatch('shipmentId');
  const shipment = useQuery({
    queryKey: ['options', 'booking-shipment', shipmentId],
    queryFn: async () => (await api<Row[]>('GET', `/bookings/options/shipments?id=${shipmentId}`))[0] ?? null,
    enabled: Boolean(shipmentId) && !row,
  }).data;
  // 发货单上已经填过的船务资料带过来
  const pick = (s: Row) =>
    form.setFieldsValue({
      ...Object.fromEntries(BOOKING_SHIPMENT_FIELDS.map((k) => [k, s[k]])),
      // EXW、FCA、FAS、FOB 是客户付运费
      freightTerm: ['E', 'F'].includes(s.tradeTerm?.[0]) ? 'COLLECT' : 'PREPAID',
    });
  return (
    <>
      <section className="form-card">
        <h2>{t('sec.basic')}</h2>
        <GridRow gutter={16}>
          <Col xs={24} md={12}>
            <Form.Item name="shipmentId" label={t('f.shipment')} required extra={row ? undefined : t('booking.shipmentHint')}>
              <ShipmentSelect of="bookings" disabled={Boolean(row)} onPick={pick} />
            </Form.Item>
          </Col>
          <Col xs={12} md={6}>
            <Form.Item name="mode" label={t('f.mode')} required>
              <Select options={enumOptions(t, 'booking.mode', TRANSPORT_MODES)} />
            </Form.Item>
          </Col>
          <Col xs={12} md={6}>
            <Form.Item name="freightTerm" label={t('f.freightTerm')} required>
              <Select options={enumOptions(t, 'booking.freight', FREIGHT_TERMS)} />
            </Form.Item>
          </Col>
        </GridRow>
        {['FCL', 'RAIL'].includes(mode) && <Containers />}
        {(row?.shipment ?? shipment) && <Cargo cargo={row?.shipment ?? shipment} />}
      </section>
      <section className="form-card">
        <h2>{t('booking.quotes')}</h2>
        <p className="muted">{t('booking.quotesHint')}</p>
        <Quotes />
      </section>
      <section className="form-card">
        <h2>{t('booking.details')}</h2>
        <GridRow gutter={16}>
          <PartyItems nameField="forwarder" label="f.forwarder" span={8} />
          <Col xs={12} md={8}>
            <Form.Item name="carrier" label={t('f.carrier')}>
              <Input />
            </Form.Item>
          </Col>
          <Col xs={12} md={8}>
            <Form.Item name="bookingNo" label={t('f.bookingNo')}>
              <Input />
            </Form.Item>
          </Col>
          <Col xs={12} md={8}>
            <Form.Item name="vessel" label={t('f.vessel')}>
              <Input />
            </Form.Item>
          </Col>
          <Col xs={12} md={8}>
            <Form.Item name="blType" label={t('f.blType')} required>
              <Select options={enumOptions(t, 'booking.bl', BL_TYPES)} />
            </Form.Item>
          </Col>
          <Col xs={12} md={8}>
            <Form.Item name="blNo" label={t('f.blNo')}>
              <Input />
            </Form.Item>
          </Col>
          <Col xs={12} md={8}>
            <Form.Item name="containerNo" label={t('f.containerNo')}>
              <Input />
            </Form.Item>
          </Col>
          <Col xs={12} md={8}>
            <Form.Item name="sealNo" label={t('f.sealNo')}>
              <Input />
            </Form.Item>
          </Col>
        </GridRow>
      </section>
      <section className="form-card">
        <h2>{t('booking.times')}</h2>
        <p className="muted">{t('booking.timesHint')}</p>
        <GridRow gutter={16}>
          <Col xs={12} md={8}>
            <DateItem name="etd" label="f.etd" />
          </Col>
          <Col xs={12} md={8}>
            <DateItem name="eta" label="f.eta" />
          </Col>
          {[...CUTOFFS, 'loadingAt' as const].map((k) => (
            <Col xs={12} md={8} key={k}>
              <ClockItem name={k} label={`f.${k}`} />
            </Col>
          ))}
          <Col span={24}>
            <Form.Item name="loadingPlace" label={t('f.loadingPlace')}>
              <Input />
            </Form.Item>
          </Col>
        </GridRow>
      </section>
      <section className="form-card">
        <h2>{t('sales.notes')}</h2>
        <GridRow gutter={16}>
          <Col xs={24} md={12}>
            <Form.Item name="remark" label={t('booking.remark')}>
              <Input.TextArea autoSize={{ minRows: 2, maxRows: 6 }} />
            </Form.Item>
          </Col>
          <Col xs={24} md={12}>
            <Form.Item name="internalNote" label={t('f.internalNote')}>
              <Input.TextArea autoSize={{ minRows: 2, maxRows: 6 }} />
            </Form.Item>
          </Col>
        </GridRow>
      </section>
    </>
  );
}

function Cargo({ cargo: c }: { cargo: Row }) {
  const { t } = useI18n();
  return (
    <dl className="infos">
      <Info label={t('booking.route')}>{[c.loadingPort, c.destinationPort].filter(Boolean).join(' → ')}</Info>
      <Info label={t('f.tradeTerm')}>{c.tradeTerm}</Info>
      <Info label={t('f.cartons')}>{c.cartons === null ? null : grouped(String(c.cartons))}</Info>
      <Info label={t('f.grossWeight')}>{c.grossWeight && grouped(c.grossWeight)}</Info>
      <Info label={t('f.volume')}>{c.volume && grouped(c.volume)}</Info>
      <Info label={t('booking.goods')} wide>
        {c.goods.map((g: Row) => `${g.nameZh} ${grouped(g.quantity)} ${g.unitCode}`).join(t('ui.comma'))}
      </Info>
    </dl>
  );
}

function Containers() {
  const { t } = useI18n();
  return (
    <Form.Item label={t('f.containers')}>
      <Form.List name="containers">
        {(items, { add, remove }) => (
          <div className="inline-list">
            {items.map((r) => (
              <span key={r.key}>
                <Form.Item name={[r.name, 'count']} noStyle>
                  <InputNumber aria-label={t('booking.count')} min={1} max={999} precision={0} style={{ width: 70 }} />
                </Form.Item>
                <Form.Item name={[r.name, 'type']} noStyle>
                  <Select aria-label={t('f.containers')} style={{ width: 110 }} options={CONTAINER_TYPES.map((v) => ({ value: v, label: v === 'OTHER' ? t('doc.type.OTHER') : v }))} />
                </Form.Item>
                <Button type="text" icon={<DeleteOutlined />} aria-label={t('act.remove')} onClick={() => remove(r.name)} />
              </span>
            ))}
            <Button icon={<PlusOutlined />} onClick={() => add({ type: '20GP', count: 1 })}>
              {t('booking.addContainer')}
            </Button>
          </div>
        )}
      </Form.List>
    </Form.Item>
  );
}

/** 各币种的合计 */
const feeTotals = (fees: Row[] | undefined) => {
  const totals = new Map<string, bigint>();
  for (const f of fees ?? []) if (isNumber(f?.amount) && f!.currencyCode) totals.set(f!.currencyCode, (totals.get(f!.currencyCode) ?? 0n) + toInteger(f!.amount, 8));
  return [...totals].map(([c, v]) => `${grouped(fromInteger(v, 8))} ${c}`).join(' + ');
};

function Quotes() {
  const { t } = useI18n();
  const form = Form.useFormInstance();
  const quotes: Row[] = Form.useWatch('quotes', { form, preserve: true }) ?? [];
  const choose = (index: number, on: boolean) => {
    const all: Row[] = form.getFieldValue('quotes');
    form.setFieldValue('quotes', all.map((q, i) => ({ ...q, chosen: on && i === index })));
    const q = all[index]!;
    if (on && q.name) form.setFieldsValue({ supplierId: q.supplierId ?? null, forwarder: q.name, carrier: q.carrier || form.getFieldValue('carrier') });
  };
  return (
    <Form.List name="quotes">
      {(items, { add, remove }) => (
        <>
          {items.map((r) => (
            <div className={`quote-card${quotes[r.name]?.chosen ? ' chosen' : ''}`} key={r.key}>
              <div className="quote-head">
                <Checkbox checked={Boolean(quotes[r.name]?.chosen)} onChange={(e) => choose(r.name, e.target.checked)}>
                  {t('booking.choose')}
                </Checkbox>
                <b className="num push">{feeTotals(quotes[r.name]?.fees)}</b>
                <Button type="text" icon={<DeleteOutlined />} aria-label={t('act.remove')} title={t('act.remove')} onClick={() => remove(r.name)} />
              </div>
              <GridRow gutter={12}>
                <Col xs={12} md={6}>
                  <Form.Item name={[r.name, 'supplierId']} label={t('customs.registered', { name: t('f.forwarder') })}>
                    <SupplierSelect
                      allowClear
                      onPick={(s) => {
                        form.setFieldValue(['quotes', r.name, 'name'], s.name);
                        // 先勾了“选这家”再选货代的,下面也跟着换
                        if (quotes[r.name]?.chosen) form.setFieldsValue({ supplierId: s.id, forwarder: s.name });
                      }}
                    />
                  </Form.Item>
                </Col>
                <Col xs={12} md={6}>
                  <Form.Item name={[r.name, 'name']} label={t('f.forwarder')} required>
                    <Input />
                  </Form.Item>
                </Col>
                <Col xs={8} md={5}>
                  <Form.Item name={[r.name, 'carrier']} label={t('f.carrier')}>
                    <Input />
                  </Form.Item>
                </Col>
                <Col xs={8} md={3}>
                  <Form.Item name={[r.name, 'transitDays']} label={t('f.transitDays')}>
                    <InputNumber min={0} max={365} precision={0} style={{ width: '100%' }} />
                  </Form.Item>
                </Col>
                <Col xs={8} md={4}>
                  <DateItem name={[r.name, 'validUntil']} label="f.validUntil" />
                </Col>
              </GridRow>
              <FeeLines name={[r.name, 'fees']} />
              <Form.Item name={[r.name, 'remark']}>
                <Input aria-label={t('f.remark')} placeholder={t('f.remark')} />
              </Form.Item>
            </div>
          ))}
          <Button icon={<PlusOutlined />} onClick={() => add({ id: newId(), chosen: false, fees: [{ id: newId(), type: 'FREIGHT', name: t('expense.type.FREIGHT'), currencyCode: 'USD' }] })}>
            {t('booking.addQuote')}
          </Button>
        </>
      )}
    </Form.List>
  );
}

/** 费用明细:类型、名称、币种、金额。报价和账单共用 */
function FeeLines({ name, rated }: { name: (string | number)[]; rated?: string }) {
  const { t } = useI18n();
  const base = useMe().data!.company.baseCurrencyCode;
  const form = Form.useFormInstance();
  const root = rated ? name : ['quotes', ...name];
  const rows: Row[] = Form.useWatch(root, { form, preserve: true }) ?? [];
  return (
    <Form.List name={name}>
      {(items, { add, remove }) => (
        <>
          {items.map((f) => (
            <div className={`fee-row${rated ? ' rated' : ''}`} key={f.key}>
              <Form.Item name={[f.name, 'type']}>
                <Select
                  aria-label={t('f.expenseType')}
                  options={FORWARDER_FEE_TYPES.map((v) => ({ value: v, label: t(`expense.type.${v}`) }))}
                  onChange={(v: string) => form.setFieldValue([...root, f.name, 'name'], t(`expense.type.${v}` as Key))}
                />
              </Form.Item>
              <Form.Item name={[f.name, 'name']}>
                <Input aria-label={t('booking.feeName')} placeholder={t('booking.feeName')} />
              </Form.Item>
              <Form.Item name={[f.name, 'currencyCode']}>
                <SourceSelect source={{ lookup: 'currencies', by: 'code' }} />
              </Form.Item>
              <Form.Item name={[f.name, 'amount']}>
                <InputNumber aria-label={t('f.amount')} placeholder={t('f.amount')} stringMode controls={false} style={{ width: '100%' }} />
              </Form.Item>
              {rated && (
                <Form.Item name={[f.name, 'rate']}>
                  <InputNumber aria-label={t('f.rate')} placeholder={t('f.rate')} disabled={rows[f.name]?.currencyCode === base} stringMode controls={false} style={{ width: '100%' }} />
                </Form.Item>
              )}
              <Button type="text" icon={<DeleteOutlined />} aria-label={t('act.remove')} title={t('act.remove')} onClick={() => remove(f.name)} />
            </div>
          ))}
          <Button size="small" icon={<PlusOutlined />} style={{ marginBottom: 12 }} onClick={() => add({ id: newId(), type: 'FREIGHT', name: '', currencyCode: rows.at(-1)?.currencyCode ?? base })}>
            {t('booking.addFee')}
          </Button>
        </>
      )}
    </Form.List>
  );
}

function BookingView({ row: r }: { row: Row }) {
  const { t } = useI18n();
  return (
    <>
      <section className="form-card">
        <h2>{t('booking.details')}</h2>
        <dl className="infos">
          <Info label={t('f.shipment')}>{r.shipment.code}</Info>
          <Info label={t('f.mode')}>{[t(`booking.mode.${r.mode}` as Key), containersText(r.containers)].filter(Boolean).join(' · ')}</Info>
          <Info label={t('f.freightTerm')}>{t(`booking.freight.${r.freightTerm}` as Key)}</Info>
          <Info label={t('f.forwarder')}>{r.forwarder}</Info>
          <Info label={t('f.carrier')}>{r.carrier}</Info>
          <Info label={t('f.bookingNo')}>{r.bookingNo}</Info>
          <Info label={t('f.bookedOn')}>{r.bookedOn}</Info>
          <Info label={t('f.vessel')}>{r.vessel}</Info>
          <Info label={t('f.etd')}>{r.etd}</Info>
          <Info label={t('f.eta')}>{r.eta}</Info>
          <Info label={t('f.blType')}>{t(`booking.bl.${r.blType}` as Key)}</Info>
          <Info label={t('f.blNo')}>{r.blNo}</Info>
          <Info label={t('f.containerNo')}>{r.containerNo}</Info>
          <Info label={t('f.sealNo')}>{r.sealNo}</Info>
          {[...CUTOFFS, 'loadingAt' as const].map((k) => (
            <Info key={k} label={t(`f.${k}`)}>
              {r[k]}
            </Info>
          ))}
          <Info label={t('f.loadingPlace')} wide>
            {r.loadingPlace}
          </Info>
          <Info label={t('booking.remark')} wide>
            {r.remark}
          </Info>
          <Info label={t('f.internalNote')} wide>
            {r.internalNote}
          </Info>
        </dl>
      </section>
      <section className="form-card">
        <h2>{t('booking.goods')}</h2>
        <Cargo cargo={r.shipment} />
      </section>
      {r.quotes?.length > 0 && (
        <section className="form-card">
          <h2>{t('booking.quotes')}</h2>
          <Table<Row>
            size="small"
            rowKey="id"
            className="read-table"
            pagination={false}
            dataSource={r.quotes}
            scroll={{ x: 'max-content' }}
            columns={[
              { title: t('f.forwarder'), render: (_, q) => <TitleCell title={q.name} sub={q.carrier} /> },
              { title: t('f.transitDays'), align: 'right', render: (_, q) => q.transitDays !== null && <span className="num">{q.transitDays}</span> },
              { title: t('f.validUntil'), render: (_, q) => <span className="num nowrap">{q.validUntil}</span> },
              { title: t('expenses'), render: (_, q) => q.fees.map((f: Row) => <div key={f.id}>{`${f.name} `}<Money value={f.amount} currency={f.currencyCode} /></div>) },
              { title: t('booking.total'), align: 'right', render: (_, q) => <b className="num">{feeTotals(q.fees)}</b> },
              { title: '', width: 90, render: (_, q) => q.chosen && <span className="status on">{t('booking.chosen')}</span> },
            ]}
          />
        </section>
      )}
    </>
  );
}

/** 报价和实际账单对比,并录账单 */
function Fees({ row }: { row: Row }) {
  const { t } = useI18n();
  const can = useCan();
  const [billing, setBilling] = useState(false);
  const fees = useQuery({ queryKey: ['bookings', 'fees', row.id], queryFn: () => api<{ rows: Row[]; expenses: Row[] }>('GET', `/bookings/${row.id}/fees`) });
  const ready = ['READY', 'SHIPPED'].includes(row.shipment.status);
  return (
    <>
      <div className="tab-tools">
        <span className="muted">{t(ready ? 'booking.feesHint' : 'err.billNotReady')}</span>
        {can('expense.edit') && ready && row.status !== 'VOID' && (
          <Button type="primary" icon={<PlusOutlined />} onClick={() => setBilling(true)}>
            {t('booking.bill')}
          </Button>
        )}
      </div>
      <div className="panel">
        <Table<Row>
          size="small"
          rowKey={(r) => `${r.type}${r.currencyCode}`}
          pagination={false}
          loading={fees.isPending}
          dataSource={fees.data?.rows}
          locale={{ emptyText: t('booking.noFees') }}
          columns={[
            { title: t('f.expenseType'), render: (_, r) => t(`expense.type.${r.type}` as Key) },
            { title: t('booking.quoted'), align: 'right', render: (_, r) => <Money value={r.quoted} currency={r.currencyCode} /> },
            { title: t('booking.actual'), align: 'right', render: (_, r) => <Money strong value={r.actual} currency={r.currencyCode} /> },
            {
              title: t('booking.difference'),
              align: 'right',
              render: (_, r) => r.actual !== '0' && r.difference !== '0' && <span className={`num ${r.difference.startsWith('-') ? 'qty-in' : 'qty-out'}`}>{r.difference.startsWith('-') ? `−${grouped(r.difference.slice(1))}` : `+${grouped(r.difference)}`}</span>,
            },
          ]}
        />
      </div>
      {fees.data && fees.data.expenses.length > 0 && (
        <div className="panel" style={{ marginTop: 16 }}>
          <Table<Row>
            size="small"
            rowKey="id"
            pagination={false}
            dataSource={fees.data.expenses}
            columns={[
              { title: t('f.documentCode'), width: 150, render: (_, e) => <a href={`/expenses?open=${e.id}`}>{e.code}</a> },
              { title: t('f.date'), width: 120, render: (_, e) => <span className="num nowrap">{e.date}</span> },
              { title: t('f.payee'), dataIndex: 'payeeName' },
              { title: t('f.expenseType'), render: (_, e) => <TitleCell title={t(`expense.type.${e.type}` as Key)} sub={e.remark} /> },
              { title: t('f.invoiceNo'), dataIndex: 'reference' },
              { title: t('f.amount'), align: 'right', render: (_, e) => <Money value={e.amount} currency={e.currencyCode} /> },
            ]}
          />
        </div>
      )}
      {billing && <BillModal row={row} onClose={() => setBilling(false)} />}
    </>
  );
}

function BillModal({ row, onClose }: { row: Row; onClose: () => void }) {
  const { t } = useI18n();
  const base = useMe().data!.company.baseCurrencyCode;
  const [form] = Form.useForm();
  const { submit, busy, failure, clearErrors } = useSubmit(form);
  const chosen = row.quotes?.find((q: Row) => q.chosen);
  const [initial] = useState(() => ({
    date: localToday(),
    supplierId: row.supplierId,
    payeeName: row.supplierId ? '' : row.forwarder,
    lines: (chosen?.fees ?? [{ type: 'FREIGHT', name: t('expense.type.FREIGHT'), currencyCode: base }]).map((f: Row) => ({ id: newId(), type: f.type, name: f.name, currencyCode: f.currencyCode, amount: f.amount })),
  }));
  return (
    <Modal open width={860} title={t('booking.billTitle', { name: row.shipment.code })} okText={t('act.save')} okButtonProps={{ loading: busy }} onOk={() => form.submit()} onCancel={onClose}>
      <FailureAlert code={failure} />
      <Form
        form={form}
        layout="vertical"
        initialValues={initial}
        onValuesChange={clearErrors}
        onFinish={async () => {
          const values: Row = form.getFieldsValue(true);
          const input: Row = { ...values, payeeName: values.supplierId ? '' : values.payeeName };
          if (!input.supplierId && !input.payeeName) return form.setFields([{ name: 'payeeName', errors: [t('err.required')] }]);
          if (await submit(forwarderBillSchema, input, () => api('POST', `/bookings/${row.id}/bill`, input))) onClose();
        }}
      >
        <GridRow gutter={16}>
          <Col xs={12} md={8}>
            <DateItem name="date" label="f.date" required />
          </Col>
          <Col xs={12} md={8}>
            <DateItem name="dueDate" label="f.payBy" />
          </Col>
          <Col xs={24} md={8}>
            <Form.Item name="reference" label={t('f.invoiceNo')}>
              <Input />
            </Form.Item>
          </Col>
          <Col span={24}>
            {row.supplierId ? (
              <Form.Item label={t('f.payee')}>
                <b>{row.supplierName}</b>
              </Form.Item>
            ) : (
              <Form.Item name="payeeName" label={t('f.payee')} required>
                <Input />
              </Form.Item>
            )}
          </Col>
        </GridRow>
        <FeeLines name={['lines']} rated={base} />
        <p className="muted">{t('booking.billHint')}</p>
      </Form>
    </Modal>
  );
}
