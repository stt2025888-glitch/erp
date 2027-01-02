import { useEffect, useState } from 'react';
import { DeleteOutlined, PlusOutlined, PrinterOutlined } from '@ant-design/icons';
import { Alert, Button, Checkbox, Col, Form, Input, InputNumber, Row as GridRow, Select, Spin, Table } from 'antd';
import { useQuery } from '@tanstack/react-query';
import { Link, useSearchParams } from 'react-router';
import { canRefundMode, DECLARATION_STATUSES, declarationSchema, DEFAULT_TRADE_MODE, INCOTERMS, TRADE_MODES } from '@erp/shared';
import { api, newId, useCan, useMe, type Row } from '../api';
import { DateRange, Money } from '../finance/common';
import { localName, useI18n } from '../i18n';
import { ListPage, OpenLink } from '../ListPage';
import { SourceSelect } from '../master/fields';
import { Quantity } from '../stock/common';
import { grouped, Info, TitleCell } from '../ui';
import { ActionModal, PartyItems, RecordDrawer, ShipmentSelect, StateTag, type ActionField } from './common';

export function DeclarationsPage() {
  const { t } = useI18n();
  const can = useCan();
  return (
    <ListPage
      exportAs="declarations"
      title={t('declarations')}
      name={t('declaration.name')}
      url="/declarations"
      search={t('declaration.search')}
      emptyText={t('declaration.empty')}
      newLabel={can('customs.edit') ? t('declaration.new') : undefined}
      tools={(tools) => (
        <>
          <Link to="/customs-stats">
            <Button>{t('customs-stats')}</Button>
          </Link>
          {can('customs.edit') && (
            <Button type="primary" icon={<PlusOutlined />} onClick={() => tools.change({ open: 'new' }, false)}>
              {t('declaration.new')}
            </Button>
          )}
        </>
      )}
      status={{ label: t('sales.notVoid'), options: [...DECLARATION_STATUSES.map((s) => ({ value: s, label: t(`declaration.status.${s}`) })), { value: 'all', label: t('ui.all') }] }}
      filters={(tools) => (
        <>
          <Select
            allowClear
            aria-label={t('f.refundable')}
            placeholder={t('f.refundable')}
            style={{ width: 130 }}
            value={tools.params.get('refundable') ?? undefined}
            onChange={(v?: string) => tools.change({ refundable: v ?? null })}
            options={[
              { value: 'true', label: t('declaration.refund') },
              { value: 'false', label: t('declaration.noRefund') },
            ]}
          />
          <DateRange {...tools} />
        </>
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
        { title: t('f.declarationNo'), render: (_, r) => <TitleCell title={r.declarationNo || '–'} sub={r.broker} /> },
        { title: t('declaration.goods'), render: (_, r) => <TitleCell title={r.goods[0]} sub={r.lineCount > 1 ? t('declaration.more', { n: r.lineCount }) : undefined} /> },
        { title: t('f.exportedOn'), width: 120, render: (_, r) => <span className="num nowrap">{r.exportedOn}</span> },
        { title: t('f.fob'), align: 'right', render: (_, r) => <Money strong value={r.fob} currency={r.currencyCode} /> },
        {
          title: t('ui.status'),
          width: 160,
          render: (_, r) => (
            <span className="tags">
              <StateTag of="declaration" value={r.status} />
              {!r.refundable && <span className="code-chip">{t('declaration.noRefund')}</span>}
            </span>
          ),
        },
      ]}
    >
      {(id, { open, close }) => <DeclarationDrawer key={id} id={id === 'new' ? null : id} onOpen={open} onClose={close} />}
    </ListPage>
  );
}

const modeText = (locale: 'zh' | 'en', code: string) => {
  const mode = TRADE_MODES.find((m) => m.code === code);
  return mode ? `${mode.code} ${localName(locale, mode)}` : code;
};

export function DeclarationDrawer({ id, onOpen, onClose }: { id: string | null; onOpen: (id: string) => void; onClose: () => void }) {
  const { t } = useI18n();
  const can = useCan();
  const [params] = useSearchParams();
  const canEdit = can('customs.edit');
  const [action, setAction] = useState<{ row: Row; name: 'DECLARE' | 'RELEASE' | 'REOPEN' | 'VOID' } | null>(null);
  const button = (row: Row, name: NonNullable<typeof action>['name'], type?: 'primary') => (
    <Button type={type} danger={name === 'VOID'} onClick={() => setAction({ row, name })}>
      {t(name === 'VOID' ? 'act.void' : `declaration.${name}`)}
    </Button>
  );
  const row = action?.row;
  const fieldsOf = (r: Row, name: NonNullable<typeof action>['name']): ActionField[] => {
    if (name === 'REOPEN' || name === 'VOID') return [{ name: 'note', label: 'f.reason', kind: 'area', required: true }];
    const fields: ActionField[] = [
      { name: 'declarationNo', label: 'f.declarationNo', kind: 'text', required: true, initial: r.declarationNo, hint: t('declaration.noHint') },
      { name: 'declaredOn', label: 'f.declaredOn', kind: 'date', required: true, initial: r.declaredOn },
    ];
    if (name === 'RELEASE') {
      fields.push({ name: 'exportedOn', label: 'f.exportedOn', kind: 'date', required: true, hint: t('declaration.exportedHint') });
      if (r.currencyCode !== r.baseCurrencyCode) fields.push({ name: 'rate', label: 'f.rate', kind: 'decimal', hint: t('declaration.rateHint') });
    }
    return fields;
  };
  return (
    <>
      <RecordDrawer
        id={id}
        url="/declarations"
        newTitle={t('declaration.new')}
        titleOf={(r) => `${r.code} ${r.customerName}`}
        tag={(r) => <StateTag of="declaration" value={r.status} />}
        schema={declarationSchema}
        initial={{ shipmentId: params.get('shipmentId'), tradeMode: DEFAULT_TRADE_MODE, refundable: true, freight: '0', insurance: '0', lines: [] }}
        editable={(r) => canEdit && r.status === 'DRAFT'}
        formOf={(r, touch) => <DeclarationForm row={r} touch={touch} />}
        viewOf={(r) => <DeclarationView row={r} />}
        first={(r) => canEdit && r.status === 'DRAFT' && button(r, 'VOID')}
        actions={(r) => (
          <>
            {r.status !== 'VOID' && (
              <Button icon={<PrinterOutlined />} href={`/print/declarations/${id}`} target="_blank">
                {t('declaration.print')}
              </Button>
            )}
            {canEdit && ['DECLARED', 'RELEASED'].includes(r.status) && button(r, 'REOPEN')}
            {canEdit && r.status === 'DRAFT' && button(r, 'DECLARE')}
            {canEdit && ['DRAFT', 'DECLARED'].includes(r.status) && button(r, 'RELEASE', r.status === 'DECLARED' ? 'primary' : undefined)}
          </>
        )}
        onOpen={onOpen}
        onClose={onClose}
      />
      {action && row && (
        <ActionModal
          title={action.name === 'VOID' ? t('sales.voidTitle', { name: row.code }) : t(`declaration.${action.name}`)}
          text={action.name === 'VOID' ? undefined : t(`declaration.${action.name}Text`)}
          okText={t(action.name === 'VOID' ? 'act.void' : `declaration.${action.name}`)}
          danger={action.name === 'VOID'}
          fields={fieldsOf(row, action.name)}
          onClose={() => setAction(null)}
          send={(v) => api('POST', `/declarations/${id}/action`, { ...v, version: row.version, action: action.name })}
        />
      )}
    </>
  );
}

function DeclarationForm({ row, touch }: { row?: Row; touch: () => void }) {
  const { t, locale } = useI18n();
  const form = Form.useFormInstance();
  const shipmentId: string | undefined = Form.useWatch('shipmentId');
  const mode: string | undefined = Form.useWatch('tradeMode');
  const refundable = Form.useWatch('refundable');
  const start = useQuery({
    queryKey: ['declarations', 'start', shipmentId],
    queryFn: () => api<Row>('GET', `/declarations/start/${shipmentId}`),
    enabled: Boolean(shipmentId),
    refetchOnWindowFocus: false,
    staleTime: 0,
    gcTime: 0,
  }).data;
  const lineOf = (l: Row) => ({
    id: newId(),
    shipmentLineId: l.shipmentLineId, hsCode: l.hsCode, nameZh: l.nameZh, elements: l.elements, quantity: l.available,
    quantity1: l.quantity1, unit1: l.unit1, quantity2: l.quantity2, unit2: l.unit2, sourcePlace: l.sourcePlace,
  });
  useEffect(() => {
    if (row || !start) return;
    const { tradeMode, tradeTerm, supplierId, broker, exitPort, packageKind } = start;
    form.setFieldsValue({ tradeMode, tradeTerm, supplierId, broker, exitPort, packageKind, lines: start.lines.filter((l: Row) => l.available !== '0').map(lineOf) });
  }, [start, row, form]);
  const currency = row?.currencyCode ?? start?.shipment.currencyCode;
  return (
    <>
      <section className="form-card">
        <h2>{t('sec.basic')}</h2>
        <GridRow gutter={16}>
          <Col xs={24} md={12}>
            <Form.Item name="shipmentId" label={t('f.shipment')} required extra={row ? undefined : t('declaration.shipmentHint')}>
              <ShipmentSelect of="declarations" disabled={Boolean(row)} />
            </Form.Item>
          </Col>
          <Col xs={24} md={12}>
            <Form.Item name="tradeMode" label={t('f.tradeMode')} required>
              <Select
                options={TRADE_MODES.map((m) => ({ value: m.code, label: modeText(locale, m.code) }))}
                onChange={(v: string) => !canRefundMode(v) && form.setFieldValue('refundable', false)}
              />
            </Form.Item>
          </Col>
          <PartyItems nameField="broker" label="f.broker" />
          <Col xs={12} md={6}>
            <Form.Item name="exitPort" label={t('f.exitPort')}>
              <Input />
            </Form.Item>
          </Col>
          <Col xs={12} md={6}>
            <Form.Item name="packageKind" label={t('f.packageKind')}>
              <Input placeholder={t('declaration.packageHint')} />
            </Form.Item>
          </Col>
          <Col xs={12} md={4}>
            <Form.Item name="tradeTerm" label={t('f.tradeTerm')} required>
              <SourceSelect source={{ enum: INCOTERMS }} />
            </Form.Item>
          </Col>
          <Col xs={12} md={4}>
            <Form.Item name="freight" label={t('declaration.freight')} extra={t('declaration.freightHint')}>
              <InputNumber stringMode controls={false} style={{ width: '100%' }} suffix={currency && <span className="muted">{currency}</span>} />
            </Form.Item>
          </Col>
          <Col xs={12} md={4}>
            <Form.Item name="insurance" label={t('declaration.insurance')}>
              <InputNumber stringMode controls={false} style={{ width: '100%' }} suffix={currency && <span className="muted">{currency}</span>} />
            </Form.Item>
          </Col>
          <Col xs={24} md={12}>
            <Form.Item name="refundable" valuePropName="checked" style={{ marginBottom: 8 }}>
              <Checkbox disabled={Boolean(mode) && !canRefundMode(mode!)}>{t('declaration.refundable')}</Checkbox>
            </Form.Item>
            {refundable === false && (
              <Form.Item name="refundNote" label={t('f.refundNote')} required>
                <Input />
              </Form.Item>
            )}
          </Col>
          <Col xs={24} md={12}>
            <Form.Item name="remark" label={t('f.remark')}>
              <Input.TextArea autoSize={{ minRows: 1, maxRows: 4 }} />
            </Form.Item>
          </Col>
        </GridRow>
      </section>
      <section className="form-card">
        <h2>{t('declaration.lines')}</h2>
        {!shipmentId ? <p className="muted">{t('declaration.pickShipment')}</p> : !start ? <Spin /> : <Lines start={start} row={row} lineOf={lineOf} touch={touch} />}
      </section>
    </>
  );
}

function Lines({ start, row, lineOf, touch }: { start: Row; row?: Row; lineOf: (l: Row) => Row; touch: () => void }) {
  const { t } = useI18n();
  const form = Form.useFormInstance();
  const lines: Row[] = Form.useWatch('lines', { form, preserve: true }) ?? [];
  const source = (shipmentLineId: string) => start.lines.find((l: Row) => l.shipmentLineId === shipmentLineId);
  const others = start.lines.filter((l: Row) => !lines.some((x) => x?.shipmentLineId === l.shipmentLineId) && (l.available !== '0' || row?.lines.some((x: Row) => x.shipmentLineId === l.shipmentLineId)));
  if (start.lines.every((l: Row) => l.available === '0') && !row) return <p className="muted">{t('declaration.allDone')}</p>;
  return (
    <Form.List name="lines">
      {(items, { add, remove }) => (
        <>
          {items.map((r, i) => {
            const s = source(lines[r.name]?.shipmentLineId) ?? {};
            const own = row?.lines.find((l: Row) => l.shipmentLineId === s.shipmentLineId)?.quantity;
            return (
              <div className="form-list-row" key={r.key}>
                <div>
                  <p className="line-title">
                    <b>{`${i + 1}. ${s.productName ?? ''}`}</b> <span className="muted">{[s.productCode, s.spec, s.orderCode].filter(Boolean).join(' · ')}</span>
                    {s.refundRate && <span className="code-chip">{t('declaration.rate', { rate: s.refundRate })}</span>}
                  </p>
                  <GridRow gutter={12}>
                    <Col xs={12} md={4}>
                      <Form.Item name={[r.name, 'quantity']} label={t('f.declaredQuantity')} required extra={s.available !== undefined && s.available !== '0' ? t('declaration.left', { quantity: grouped(s.available) }) : undefined}>
                        <InputNumber aria-label={t('f.declaredQuantity')} stringMode controls={false} style={{ width: '100%' }} suffix={<span className="muted">{s.unitCode}</span>} placeholder={own} />
                      </Form.Item>
                    </Col>
                    <Col xs={12} md={5}>
                      <Form.Item name={[r.name, 'hsCode']} label={t('f.hsCode')} required>
                        <Input />
                      </Form.Item>
                    </Col>
                    <Col xs={24} md={9}>
                      <Form.Item name={[r.name, 'nameZh']} label={t('f.declaredName')} required>
                        <Input />
                      </Form.Item>
                    </Col>
                    <Col xs={12} md={6}>
                      <Form.Item name={[r.name, 'sourcePlace']} label={t('f.sourcePlace')}>
                        <Input />
                      </Form.Item>
                    </Col>
                    {([1, 2] as const).map((n) => [
                      <Col xs={6} md={4} key={`q${n}`}>
                        <Form.Item name={[r.name, `quantity${n}`]} label={t(`f.quantity${n}`)}>
                          <InputNumber stringMode controls={false} style={{ width: '100%' }} />
                        </Form.Item>
                      </Col>,
                      <Col xs={6} md={2} key={`u${n}`}>
                        <Form.Item name={[r.name, `unit${n}`]} label={t('f.unitCode')}>
                          <Input aria-label={t(`f.unit${n}`)} />
                        </Form.Item>
                      </Col>,
                    ])}
                    <Col xs={24} md={12}>
                      <Form.Item name={[r.name, 'elements']} label={t('f.elements')}>
                        <Input.TextArea autoSize={{ minRows: 1, maxRows: 5 }} placeholder={t('declaration.elementsHint')} />
                      </Form.Item>
                    </Col>
                  </GridRow>
                </div>
                <Button type="text" icon={<DeleteOutlined />} aria-label={t('act.remove')} title={t('declaration.notThisTime')} onClick={() => remove(r.name)} />
              </div>
            );
          })}
          {items.length === 0 && <p className="muted">{t('err.salesNoLines')}</p>}
          {others.map((l: Row) => (
            <Button
              key={l.shipmentLineId}
              icon={<PlusOutlined />}
              style={{ margin: '0 8px 12px 0' }}
              onClick={() => {
                add(lineOf(l));
                touch();
              }}
            >
              {`${l.productName} ${l.spec}`.trim()}
            </Button>
          ))}
        </>
      )}
    </Form.List>
  );
}

function DeclarationView({ row: r }: { row: Row }) {
  const { t, locale } = useI18n();
  const can = useCan();
  const base = useMe().data!.company.baseCurrencyCode;
  const rates = [...new Set(r.lines.map((l: Row) => l.refundRate).filter((v: string | null) => v !== null))];
  const missing = [...new Set(r.lines.filter((l: Row) => l.refundRate === null).map((l: Row) => l.hsCode))];
  const live = r.status !== 'VOID' && r.refundable;
  return (
    <>
      {live && rates.length > 1 && <Alert type="warning" showIcon style={{ marginBottom: 16 }} title={t('declaration.mixed', { rates: rates.map((v) => `${v}%`).join(t('ui.comma')) })} />}
      {live && missing.length > 0 && (
        <Alert
          type="warning"
          showIcon
          style={{ marginBottom: 16 }}
          title={t('declaration.noRate', { codes: missing.join(t('ui.comma')) })}
          action={can('refundRate.edit') && <Link to="/refund-rates">{t('refund-rates')}</Link>}
        />
      )}
      {r.status !== 'VOID' && r.charges.length > 0 && <Alert type="info" showIcon style={{ marginBottom: 16 }} title={t('declaration.charges', { names: r.charges.map((c: Row) => `${c.name} ${grouped(c.amount)}`).join(t('ui.comma')) })} />}
      <section className="form-card">
        <h2>{t('sec.basic')}</h2>
        <dl className="infos">
          <Info label={t('f.shipment')}>{can('shipment.view') ? <Link to={`/shipments?open=${r.shipmentId}`}>{r.shipmentCode}</Link> : r.shipmentCode}</Info>
          <Info label={t('f.declarationNo')}>{r.declarationNo}</Info>
          <Info label={t('f.declaredOn')}>{r.declaredOn}</Info>
          <Info label={t('f.exportedOn')}>{r.exportedOn}</Info>
          <Info label={t('f.broker')}>{r.broker}</Info>
          <Info label={t('f.tradeMode')}>{modeText(locale, r.tradeMode)}</Info>
          <Info label={t('f.refundable')}>{t(r.refundable ? 'declaration.refund' : 'declaration.noRefund')}</Info>
          <Info label={t('f.refundNote')}>{r.refundNote}</Info>
          <Info label={t('f.tradeTerm')}>{r.tradeTerm}</Info>
          <Info label={t('f.exitPort')}>{r.exitPort}</Info>
          <Info label={t('f.destinationPortId')}>{r.destinationPort}</Info>
          <Info label={t('f.packageKind')}>{r.packageKind}</Info>
          <Info label={t('f.total')}>
            <Money value={r.total} currency={r.currencyCode} />
          </Info>
          <Info label={t('declaration.freight')}>{r.freight !== '0' && <Money value={r.freight} currency={r.currencyCode} />}</Info>
          <Info label={t('declaration.insurance')}>{r.insurance !== '0' && <Money value={r.insurance} currency={r.currencyCode} />}</Info>
          <Info label={t('f.fob')}>
            <Money strong value={r.fob} currency={r.currencyCode} />
          </Info>
          {r.fobBase !== null && r.currencyCode !== base && (
            <Info label={`${t('sales.inBase')} (${r.rate})`}>
              <Money value={r.fobBase} currency={r.baseCurrencyCode} />
            </Info>
          )}
          <Info label={t('f.remark')} wide>
            {r.remark}
          </Info>
        </dl>
      </section>
      <section className="form-card">
        <h2>{t('declaration.lines')}</h2>
        <Table<Row>
          size="small"
          rowKey="id"
          className="read-table"
          pagination={false}
          dataSource={r.lines}
          scroll={{ x: 'max-content' }}
          expandable={{ expandedRowRender: (l) => <><span className="muted">{t('f.elements')}</span> {l.elements}</>, rowExpandable: (l) => l.elements !== '', defaultExpandAllRows: r.lines.length <= 5 }}
          columns={[
            { title: t('f.hsCode'), render: (_, l) => <span className="num nowrap">{l.hsCode}</span> },
            { title: t('f.declaredName'), render: (_, l) => <TitleCell title={l.nameZh} sub={[l.productCode, l.spec, l.orderCode].filter(Boolean).join(' · ')} /> },
            { title: t('f.declaredQuantity'), align: 'right', render: (_, l) => <Quantity value={l.quantity} unit={l.unitCode} strong /> },
            { title: t('declaration.legal'), align: 'right', render: (_, l) => [1, 2].map((n) => l[`quantity${n}`] && <div key={n}><Quantity value={l[`quantity${n}`]} unit={l[`unit${n}`]} /></div>) },
            { title: t('f.amount'), align: 'right', render: (_, l) => <Money value={l.amount} /> },
            { title: t('f.fob'), align: 'right', render: (_, l) => <Money strong value={l.fob} /> },
            { title: t('f.refundRate'), align: 'right', render: (_, l) => (l.refundRate === null ? <span className="qty-out">{t('declaration.none')}</span> : <span className="num">{`${l.refundRate}%`}</span>) },
          ]}
        />
      </section>
    </>
  );
}
