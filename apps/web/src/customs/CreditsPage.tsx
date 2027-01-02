import { useState } from 'react';
import { DeleteOutlined, PlusOutlined } from '@ant-design/icons';
import { Alert, Button, Checkbox, Col, Form, Input, InputNumber, Row as GridRow, Select, Table } from 'antd';
import { useQuery } from '@tanstack/react-query';
import { Link, useSearchParams } from 'react-router';
import { DOC_TYPE_KEYS, INCOTERMS, LC_PRESENT_DAYS, LC_STATUSES, LC_TENORS, letterOfCreditSchema, presentationActionSchema, presentationSchema, type LcIssue, type PresentationAction } from '@erp/shared';
import { api, newId, useCan, type Row } from '../api';
import { useI18n, type Key, type T } from '../i18n';
import { ListPage, OpenLink } from '../ListPage';
import { SourceSelect } from '../master/fields';
import { RemoteSelect, type RemoteSelectProps } from '../RemoteSelect';
import { DateItem, localToday } from '../sales/common';
import { DaysLeft, grouped, Info, TitleCell } from '../ui';
import { ActionModal, RecordDrawer, StateTag, type ActionField } from './common';

const issueText = (t: T, i: LcIssue) => t(`lc.issue.${i.code}` as Key, Object.fromEntries(Object.entries(i.values ?? {}).map(([k, v]) => [k, ['need', 'max', 'min', 'used'].includes(k) ? grouped(String(v)) : v || t('ui.none')])));

/** 核对出来的问题:红的很可能被拒付,黄的是提醒 */
export function LcIssues({ issues, title }: { issues: LcIssue[]; title?: string }) {
  const { t } = useI18n();
  if (issues.length === 0) return null;
  const sorted = [...issues].sort((a, b) => Number(b.level === 'error') - Number(a.level === 'error'));
  return (
    <Alert
      type={sorted[0]!.level === 'error' ? 'error' : 'warning'}
      showIcon
      style={{ marginBottom: 16 }}
      title={title}
      description={
        <ul className="lc-issues">
          {sorted.map((i, n) => (
            <li key={n} className={i.level}>
              {issueText(t, i)}
            </li>
          ))}
        </ul>
      }
    />
  );
}

/** 一张信用证的摘要:号码、状态、金额、装期和有效期 */
function LcLine({ c }: { c: Row }) {
  const { t } = useI18n();
  return (
    <p>
      <Link to={`/letters-of-credit?status=all&open=${c.id}`}>{c.lcNo}</Link>
      <span style={{ margin: '0 12px' }}>
        <StateTag of="lc" value={c.status} />
      </span>
      <span className="muted num">
        {[`${grouped(c.amount)} ${c.currencyCode}`, c.latestShipment && `${t('f.latestShipment')} ${c.latestShipment}`, `${t('f.lcExpiresOn')} ${c.expiresOn}`].filter(Boolean).join(' · ')}
      </span>
    </p>
  );
}
/** 订单里显示这张订单用的信用证。没有就什么也不显示 */
export function OrderCredits({ orderId }: { orderId: string }) {
  const { t } = useI18n();
  const today = localToday();
  const rows = useQuery({ queryKey: ['letters-of-credit', 'order', orderId, today], queryFn: () => api<Row[]>('GET', `/letters-of-credit/orders/${orderId}?today=${today}`) }).data;
  if (!rows?.length) return null;
  return (
    <section className="form-card">
      <h2>{t('letters-of-credit')}</h2>
      {rows.map((c) => (
        <div key={c.id}>
          <LcLine c={c} />
          {['DRAFT', 'ACTIVE'].includes(c.status) && <LcIssues issues={c.issues} />}
        </div>
      ))}
    </section>
  );
}
/** 发货单的“报关和单证”里显示这票货用的信用证 */
export function ShipmentCredits({ shipmentId }: { shipmentId: string }) {
  const { t } = useI18n();
  const today = localToday();
  const rows = useQuery({ queryKey: ['letters-of-credit', 'shipment', shipmentId, today], queryFn: () => api<Row[]>('GET', `/letters-of-credit/shipments/${shipmentId}?today=${today}`) }).data;
  if (!rows?.length) return null;
  return (
    <section className="form-card">
      <h2>{t('letters-of-credit')}</h2>
      {rows.map((c) => (
        <div key={c.id}>
          <LcLine c={c} />
          {['DRAFT', 'ACTIVE'].includes(c.status) && c.shipment && (
            <>
              {!c.shipment.presentedOn && <p className="muted">{t('lc.presentBy', { date: c.shipment.presentBy })}</p>}
              <LcIssues issues={c.shipment.issues} />
            </>
          )}
        </div>
      ))}
    </section>
  );
}

export function CreditsPage() {
  const { t } = useI18n();
  const can = useCan();
  return (
    <ListPage
      title={t('letters-of-credit')}
      name={t('lc.name')}
      url="/letters-of-credit"
      exportAs="letters-of-credit"
      search={t('lc.search')}
      emptyText={t('lc.empty')}
      newLabel={can('customs.edit') ? t('lc.new') : undefined}
      status={{
        label: t('lc.open'),
        options: [...(['SHIP', 'PRESENT', 'PAY'] as const).map((v) => ({ value: v, label: t(`lc.${v}`) })), ...LC_STATUSES.map((s) => ({ value: s, label: t(`lc.status.${s}`) })), { value: 'all', label: t('ui.all') }],
      }}
      columns={() => [
        {
          title: t('f.customer'),
          render: (_, r) => (
            <OpenLink id={r.id}>
              <TitleCell mark title={r.customerName} sub={r.lcNo} />
            </OpenLink>
          ),
        },
        { title: t('f.issuingBank'), render: (_, r) => <TitleCell title={r.issuingBank} sub={r.orders.join(t('ui.comma'))} /> },
        {
          title: t('f.amount'),
          align: 'right',
          render: (_, r) => (
            <span className="num nowrap">
              {grouped(r.amount)} {r.currencyCode}
              {r.presented !== '0' && <small className="block muted">{t('lc.presented', { amount: grouped(r.presented) })}</small>}
            </span>
          ),
        },
        { title: t('f.latestShipment'), width: 130, render: (_, r) => <span className="num nowrap">{r.latestShipment}</span> },
        { title: t('f.lcExpiresOn'), width: 130, render: (_, r) => <span className="num nowrap">{r.expiresOn}</span> },
        { title: t('f.presentBy'), width: 130, render: (_, r) => r.presentBy && <DaysLeft date={r.presentBy} /> },
        {
          title: t('ui.status'),
          width: 210,
          render: (_, r) => (
            <span className="tags">
              <StateTag of="lc" value={r.status} />
              {r.errors > 0 ? <span className="code-chip warn">{t('lc.errors', { n: r.errors })}</span> : r.warnings > 0 && <span className="code-chip">{t('lc.warnings', { n: r.warnings })}</span>}
            </span>
          ),
        },
      ]}
    >
      {(id, { open, close }) => <CreditDrawer key={id} id={id === 'new' ? null : id} onOpen={open} onClose={close} />}
    </ListPage>
  );
}

const ACTIONS = { ACCEPT: 'LC_ACTIVE', CLOSE: 'LC_CLOSE', REOPEN: 'REOPEN', VOID: 'VOID' } as const;
type Action = keyof typeof ACTIONS;

function CreditDrawer({ id, onOpen, onClose }: { id: string | null; onOpen: (id: string) => void; onClose: () => void }) {
  const { t } = useI18n();
  const [params] = useSearchParams();
  const canEdit = useCan()('customs.edit');
  const [action, setAction] = useState<{ row: Row; action: Action } | null>(null);
  const button = (row: Row, a: Action, main = false) => (
    <Button type={main ? 'primary' : undefined} danger={a === 'VOID'} onClick={() => setAction({ row, action: a })}>
      {t(`lc.${a}`)}
    </Button>
  );
  const risky = (r: Row) => r.issues.some((i: LcIssue) => i.level === 'error');
  return (
    <>
      <RecordDrawer
        id={id}
        url="/letters-of-credit"
        newTitle={t('lc.new')}
        titleOf={(r) => `${r.lcNo} ${r.customerName}`}
        tag={(r) => <StateTag of="lc" value={r.status} />}
        schema={letterOfCreditSchema}
        initial={{
          customerId: params.get('customerId'), currencyCode: 'USD', plusPercent: '0', minusPercent: '0', receivedOn: localToday(), presentDays: LC_PRESENT_DAYS, tenor: 'SIGHT', partialAllowed: true, transhipAllowed: true,
          orderIds: [params.get('orderId')].filter(Boolean),
          documents: ['INVOICE', 'PACKING', 'BL'].map((type) => ({ id: newId(), type, copies: '', note: '' })),
        }}
        editable={(r) => canEdit && ['DRAFT', 'ACTIVE'].includes(r.status)}
        toInput={(v, row) => ({ ...v, orderIds: (v.orderIds ?? []).filter(Boolean), ...(row?.status === 'ACTIVE' ? { amendNo: v.newAmendNo, amendedOn: v.newAmendedOn } : { amendNo: undefined, amendedOn: undefined }) })}
        formOf={(row) => <CreditForm row={row} />}
        viewOf={(r) => <CreditView row={r} />}
        tabs={(r) => [{ key: 'shipments', label: t('lc.shipments'), children: <Presentations row={r} canEdit={canEdit && r.status !== 'VOID'} /> }]}
        first={(r) => canEdit && ['DRAFT', 'ACTIVE'].includes(r.status) && button(r, 'VOID')}
        actions={(r) =>
          canEdit && (
            <>
              {r.status === 'DRAFT' && button(r, 'ACCEPT', true)}
              {r.status === 'ACTIVE' && button(r, 'CLOSE')}
              {r.status === 'CLOSED' && button(r, 'REOPEN')}
            </>
          )
        }
        onOpen={onOpen}
        onClose={onClose}
      />
      {action && (
        <ActionModal
          title={`${t(`lc.${action.action}`)} ${action.row.lcNo}`}
          text={t(action.action === 'ACCEPT' && risky(action.row) ? 'lc.ACCEPTrisky' : `lc.${action.action}Text`)}
          okText={t(`lc.${action.action}`)}
          danger={action.action === 'VOID'}
          fields={[{ name: 'note', label: 'f.note', kind: 'area', required: action.action === 'VOID' }]}
          onClose={() => setAction(null)}
          send={(v) => api('POST', `/letters-of-credit/${id}/action`, { ...v, version: action.row.version, action: action.action })}
        />
      )}
    </>
  );
}

type CustomerOption = { id: string; code: string; name: string; currencyCode: string; tradeTerm: string | null; active: boolean };
type OrderOption = { id: string; code: string; customerRef: string; currencyCode: string; total: string; tradeTerm: string | null; loadingPort: string; destinationPort: string; active: boolean };
const OrderSelect = ({ customerId, ...props }: RemoteSelectProps<OrderOption> & { customerId: string }) => (
  <RemoteSelect<OrderOption> {...props} url="/letters-of-credit/options/orders" params={{ customerId }} label={(o) => [o.code, `${grouped(o.total)} ${o.currencyCode}`, o.customerRef]} />
);

function CreditForm({ row }: { row?: Row }) {
  const { t } = useI18n();
  const form = Form.useFormInstance();
  const customerId: string | undefined = Form.useWatch('customerId');
  const tenor = Form.useWatch('tenor');
  const amending = row?.status === 'ACTIVE';
  const input = (name: string, span = 8, extra: { required?: boolean; hint?: Key } = {}) => (
    <Col xs={24} md={span}>
      <Form.Item name={name} label={t(`f.${name}` as Key)} required={extra.required} extra={extra.hint && t(extra.hint)}>
        <Input />
      </Form.Item>
    </Col>
  );
  const area = (name: string, rows: number, hint?: Key) => (
    <Form.Item name={name} label={t(`f.${name}` as Key)} extra={hint && t(hint)}>
      <Input.TextArea autoSize={{ minRows: rows, maxRows: 16 }} />
    </Form.Item>
  );
  // 订单上已经有的条款带过来,信用证写得不一样再改
  const pick = (o: OrderOption) => {
    for (const k of ['tradeTerm', 'loadingPort', 'destinationPort'] as const) if (!form.getFieldValue(k)) form.setFieldValue(k, o[k]);
    if (!row && !form.getFieldValue('amount')) form.setFieldsValue({ amount: o.total, currencyCode: o.currencyCode });
  };
  return (
    <>
      {amending && (
        <section className="form-card">
          <h2>{t('lc.amend')}</h2>
          <p className="muted">{t('lc.amendHint')}</p>
          <GridRow gutter={16}>
            <Col xs={12} md={8}>
              <DateItem name="newAmendedOn" label="f.amendedOn" />
            </Col>
            <Col xs={12} md={8}>
              <Form.Item name="newAmendNo" label={t('f.amendNo')}>
                <Input placeholder={String(row.amendments + 1)} />
              </Form.Item>
            </Col>
          </GridRow>
        </section>
      )}
      <section className="form-card">
        <h2>{t('sec.basic')}</h2>
        <GridRow gutter={16}>
          <Col xs={24} md={8}>
            <Form.Item name="customerId" label={t('f.customer')} required>
              <RemoteSelect<CustomerOption>
                disabled={Boolean(row)}
                url="/letters-of-credit/options/customers"
                label={(c) => [c.code, c.name]}
                onPick={(c) => form.setFieldsValue({ currencyCode: c.currencyCode, orderIds: [] })}
              />
            </Form.Item>
          </Col>
          {input('lcNo', 8, { required: true })}
          {input('issuingBank', 8, { required: true })}
          {input('advisingBank')}
          <Col xs={12} md={4}>
            <Form.Item name="currencyCode" label={t('f.currencyCode')} required>
              <SourceSelect source={{ lookup: 'currencies', by: 'code' }} disabled={amending} />
            </Form.Item>
          </Col>
          <Col xs={12} md={4}>
            <Form.Item name="amount" label={t('f.amount')} required>
              <InputNumber stringMode min="0" controls={false} style={{ width: '100%' }} />
            </Form.Item>
          </Col>
          {(['plusPercent', 'minusPercent'] as const).map((k) => (
            <Col xs={12} md={4} key={k}>
              <Form.Item name={k} label={t(`f.${k}`)}>
                <InputNumber stringMode min="0" max="100" controls={false} style={{ width: '100%' }} />
              </Form.Item>
            </Col>
          ))}
          <Col xs={12} md={8}>
            <DateItem name="issuedOn" label="f.issuedOn" />
          </Col>
          <Col xs={12} md={8}>
            <DateItem name="receivedOn" label="f.receivedOn" />
          </Col>
          <Col xs={12} md={4}>
            <Form.Item name="tenor" label={t('f.tenor')} required>
              <Select options={LC_TENORS.map((v) => ({ value: v, label: t(`lc.tenor.${v}`) }))} />
            </Form.Item>
          </Col>
          {tenor === 'USANCE' && (
            <Col xs={12} md={4}>
              <Form.Item name="usanceDays" label={t('f.usanceDays')} required>
                <InputNumber min={1} max={720} precision={0} controls={false} style={{ width: '100%' }} />
              </Form.Item>
            </Col>
          )}
        </GridRow>
        <Form.Item label={t('f.orderIds')} extra={t('lc.ordersHint')}>
          <Form.List name="orderIds">
            {(items, { add, remove }) => (
              <div className="inline-list">
                {items.map((r) => (
                  <span key={r.key}>
                    <Form.Item name={r.name} noStyle>
                      <OrderSelect customerId={customerId ?? ''} onPick={pick} aria-label={t('f.orderIds')} style={{ width: 300 }} />
                    </Form.Item>
                    <Button type="text" icon={<DeleteOutlined />} aria-label={t('act.remove')} onClick={() => remove(r.name)} />
                  </span>
                ))}
                <Button icon={<PlusOutlined />} disabled={!customerId} onClick={() => add(null)}>
                  {t('lc.addOrder')}
                </Button>
              </div>
            )}
          </Form.List>
        </Form.Item>
      </section>
      <section className="form-card">
        <h2>{t('lc.shipping')}</h2>
        <GridRow gutter={16}>
          <Col xs={12} md={6}>
            <DateItem name="latestShipment" label="f.latestShipment" />
          </Col>
          <Col xs={12} md={6}>
            <DateItem name="expiresOn" label="f.lcExpiresOn" required />
          </Col>
          <Col xs={12} md={6}>
            <Form.Item name="presentDays" label={t('f.presentDays')} extra={t('lc.presentDaysHint')}>
              <InputNumber min={1} max={365} precision={0} controls={false} style={{ width: '100%' }} />
            </Form.Item>
          </Col>
          {input('expiryPlace', 6)}
          <Col xs={12} md={6}>
            <Form.Item name="tradeTerm" label={t('f.tradeTerm')}>
              <Select allowClear options={INCOTERMS.map((v) => ({ value: v, label: v }))} />
            </Form.Item>
          </Col>
          {input('loadingPort', 9)}
          {input('destinationPort', 9)}
          <Col span={24}>
            {(['partialAllowed', 'transhipAllowed'] as const).map((k) => (
              <Form.Item key={k} name={k} valuePropName="checked" noStyle>
                <Checkbox>{t(`f.${k}`)}</Checkbox>
              </Form.Item>
            ))}
          </Col>
        </GridRow>
      </section>
      <section className="form-card">
        <h2>{t('lc.documents')}</h2>
        <p className="muted">{t('lc.documentsHint')}</p>
        <Form.List name="documents">
          {(items, { add, remove }) => (
            <div className="lc-docs">
              {items.map((r) => (
                <div key={r.key}>
                  <Form.Item name={[r.name, 'type']} noStyle>
                    <Select aria-label={t('f.docType')} options={DOC_TYPE_KEYS.filter((v) => v !== 'LC').map((v) => ({ value: v, label: t(`doc.type.${v}`) }))} />
                  </Form.Item>
                  <Form.Item name={[r.name, 'copies']} noStyle>
                    <Input aria-label={t('lc.copies')} placeholder={t('lc.copies')} />
                  </Form.Item>
                  <Form.Item name={[r.name, 'note']} style={{ margin: 0 }}>
                    <Input aria-label={t('lc.docNote')} placeholder={t('lc.docNote')} />
                  </Form.Item>
                  <Button type="text" icon={<DeleteOutlined />} aria-label={t('act.remove')} onClick={() => remove(r.name)} />
                </div>
              ))}
              <Button icon={<PlusOutlined />} onClick={() => add({ id: newId(), type: 'ORIGIN', copies: '', note: '' })}>
                {t('doc.add')}
              </Button>
            </div>
          )}
        </Form.List>
      </section>
      <section className="form-card">
        <h2>{t('lc.terms')}</h2>
        {area('goods', 2, 'lc.goodsHint')}
        {area('terms', 3, 'lc.termsHint')}
        {area('remark', 2)}
      </section>
    </>
  );
}

function CreditView({ row: r }: { row: Row }) {
  const { t } = useI18n();
  const can = useCan();
  const live = ['DRAFT', 'ACTIVE'].includes(r.status);
  const limits = r.limits.max === r.limits.min ? '' : t('lc.between', { min: grouped(r.limits.min), max: grouped(r.limits.max) });
  return (
    <>
      {live && <LcIssues issues={r.issues} title={t('lc.check')} />}
      {live && r.issues.length === 0 && r.orders.some((o: Row) => !o.gone) && <Alert type="success" showIcon style={{ marginBottom: 16 }} title={t('lc.checked')} />}
      <section className="form-card">
        <h2>{t('sec.basic')}</h2>
        <dl className="infos">
          <Info label={t('f.customer')}>{`${r.customerCode} ${r.customerName}`}</Info>
          <Info label={t('f.issuingBank')}>{r.issuingBank}</Info>
          <Info label={t('f.advisingBank')}>{r.advisingBank}</Info>
          <Info label={t('f.amount')}>
            <span className="num">{[`${grouped(r.amount)} ${r.currencyCode}`, limits].filter(Boolean).join(' · ')}</span>
          </Info>
          <Info label={t('lc.presentedTotal')}>{r.presented !== '0' && <span className="num">{`${grouped(r.presented)} ${r.currencyCode}`}</span>}</Info>
          <Info label={t('f.tenor')}>{r.tenor === 'USANCE' ? t('lc.usance', { n: r.usanceDays }) : t('lc.tenor.SIGHT')}</Info>
          <Info label={t('f.issuedOn')}>{r.issuedOn}</Info>
          <Info label={t('f.receivedOn')}>{r.receivedOn}</Info>
          <Info label={t('lc.amend')}>{r.amendments > 0 && t('lc.amended', { n: r.amendments, no: r.amendNo, date: r.amendedOn })}</Info>
          <Info label={t('f.orderIds')} wide>
            {r.orders.length > 0 && (
              <span className="tags">
                {r.orders.map((o: Row) => (can('order.view') ? <Link key={o.id} to={`/orders?open=${o.id}`}>{o.code}</Link> : <span key={o.id}>{o.code}</span>))}
              </span>
            )}
          </Info>
        </dl>
      </section>
      <section className="form-card">
        <h2>{t('lc.shipping')}</h2>
        <dl className="infos">
          <Info label={t('f.latestShipment')}>{r.latestShipment}</Info>
          <Info label={t('f.lcExpiresOn')}>{[r.expiresOn, r.expiryPlace].filter(Boolean).join(' · ')}</Info>
          <Info label={t('f.presentDays')}>{t('lc.days', { n: r.presentDays })}</Info>
          <Info label={t('f.tradeTerm')}>{r.tradeTerm}</Info>
          <Info label={t('f.loadingPort')}>{r.loadingPort}</Info>
          <Info label={t('f.destinationPort')}>{r.destinationPort}</Info>
          <Info label={t('f.partialAllowed')}>{t(r.partialAllowed ? 'ui.yes' : 'ui.no')}</Info>
          <Info label={t('f.transhipAllowed')}>{t(r.transhipAllowed ? 'ui.yes' : 'ui.no')}</Info>
        </dl>
      </section>
      {r.documents.length > 0 && (
        <section className="form-card">
          <h2>{t('lc.documents')}</h2>
          <Table<Row>
            size="small"
            rowKey="id"
            className="read-table"
            pagination={false}
            dataSource={r.documents}
            columns={[
              { title: t('f.docType'), render: (_, d) => t(`doc.type.${d.type}` as Key) },
              { title: t('lc.copies'), dataIndex: 'copies' },
              { title: t('lc.docNote'), dataIndex: 'note' },
            ]}
          />
        </section>
      )}
      {(r.goods || r.terms || r.remark) && (
        <section className="form-card">
          <h2>{t('lc.terms')}</h2>
          <dl className="infos">
            {(['goods', 'terms', 'remark'] as const).map((k) => (
              <Info key={k} label={t(`f.${k}`)} wide>
                {r[k] && <span className="lc-pre">{r[k]}</span>}
              </Info>
            ))}
          </dl>
        </section>
      )}
    </>
  );
}

/** 出货和交单:每票货核对一遍,登记交单,再跟到收汇 */
function Presentations({ row: r, canEdit }: { row: Row; canEdit: boolean }) {
  const { t } = useI18n();
  const can = useCan();
  const [presenting, setPresenting] = useState<Row | null>(null);
  const [acting, setActing] = useState<{ p: Row; action: PresentationAction } | null>(null);
  const base = `/letters-of-credit/${r.id}/presentations`;
  const [newPresentation, setNewPresentation] = useState(newId);
  const fields = (p: Row, action: PresentationAction): ActionField[] => {
    const on = (label: Key): ActionField => ({ name: 'on', label, kind: 'date', required: true });
    return {
      ACCEPT: [on('f.acceptedOn'), { name: 'dueOn', label: 'lc.payDue', kind: 'date', required: true, initial: null } as ActionField],
      PAY: [on('f.paidOn'), { name: 'amount', label: 'f.paidAmount', kind: 'decimal', required: true, initial: p.amount, hint: t('lc.paidHint') } as ActionField],
      REFUSE: [on('f.refusedOn'), { name: 'note', label: 'f.reason', kind: 'area', required: true } as ActionField],
      VOID: [{ name: 'note', label: 'f.reason', kind: 'area', required: true } as ActionField],
    }[action];
  };
  const today = localToday();
  const wait = (p: Row) => (p.status === 'ACCEPTED' && p.dueOn ? <DaysLeft date={p.dueOn} /> : null);
  return (
    <>
      {r.orders.length === 0 && <Alert type="info" showIcon style={{ marginBottom: 16 }} title={t('lc.noOrders')} />}
      {r.shipments.map((s: Row) => (
        <section className="form-card" key={s.id}>
          <div className="tab-tools">
            <h2>
              {can('shipment.view') ? <Link to={`/shipments?open=${s.id}`}>{s.code}</Link> : s.code}
            </h2>
            <span className={`status ${s.shipped ? 'on' : 'wait'}`}>{t(`shipping.status.${s.status}` as Key)}</span>
            {canEdit && r.status === 'ACTIVE' && s.shipped && !s.presentation && (
              <Button
                type="primary"
                onClick={() => {
                  setNewPresentation(newId());
                  setPresenting(s);
                }}
              >
                {t('lc.present')}
              </Button>
            )}
          </div>
          <dl className="infos">
            <Info label={t(s.shipped ? 'lc.shippedOn' : 'lc.shipPlan')}>{s.on}</Info>
            <Info label={t('f.amount')}>
              <span className="num">{`${grouped(s.amount)} ${s.currencyCode}`}</span>
            </Info>
            <Info label={t('f.presentBy')}>{s.shipped && !s.presentedOn && r.status === 'ACTIVE' ? <><span className="num">{s.presentBy}</span> <DaysLeft date={s.presentBy} /></> : s.presentBy}</Info>
          </dl>
          {['DRAFT', 'ACTIVE'].includes(r.status) && <LcIssues issues={s.issues} />}
        </section>
      ))}
      {r.orders.length > 0 && r.shipments.length === 0 && <p className="muted">{t('lc.noShipments')}</p>}
      {r.presentations.length > 0 && (
        <section className="form-card">
          <h2>{t('lc.presentations')}</h2>
          <Table<Row>
            size="small"
            rowKey="id"
            pagination={false}
            scroll={{ x: 'max-content' }}
            dataSource={r.presentations}
            columns={[
              { title: t('f.presentedOn'), render: (_, p) => <TitleCell title={p.presentedOn} sub={p.shipmentCode} /> },
              { title: t('f.amount'), align: 'right', render: (_, p) => <span className="num nowrap">{`${grouped(p.amount)} ${p.currencyCode}`}</span> },
              { title: t('f.trackingNo'), render: (_, p) => [p.courier, p.trackingNo].filter(Boolean).join(' ') },
              { title: t('f.discrepancy'), render: (_, p) => [p.discrepancy, p.note].filter(Boolean).join(' · ') },
              {
                title: t('lc.progress'),
                render: (_, p) =>
                  p.status === 'PAID' ? <TitleCell title={`${grouped(p.paidAmount)} ${p.currencyCode}`} sub={p.paidOn} /> : p.status === 'ACCEPTED' ? <TitleCell title={t('lc.due', { date: p.dueOn })} sub={wait(p)} /> : p.closedOn,
              },
              { title: t('ui.status'), render: (_, p) => <StateTag of="presentation" value={p.status} /> },
              {
                align: 'right',
                render: (_, p) =>
                  canEdit && (
                    <span className="tags nowrap">
                      {(['ACCEPT', 'PAY', 'REFUSE', 'VOID'] as const)
                        .filter((a) => ({ PRESENTED: r.tenor === 'USANCE' ? ['ACCEPT', 'REFUSE', 'VOID'] : ['PAY', 'REFUSE', 'VOID'], ACCEPTED: ['PAY', 'VOID'], PAID: ['VOID'], REFUSED: [] as string[], VOID: [] as string[] })[p.status as 'PAID']?.includes(a))
                        .map((a) => (
                          <Button key={a} size="small" type={a === 'VOID' ? 'text' : undefined} danger={a === 'REFUSE'} onClick={() => setActing({ p, action: a })}>
                            {t(`presentation.${a}`)}
                          </Button>
                        ))}
                    </span>
                  ),
              },
            ]}
          />
          <p className="muted">{t('lc.receiptHint')}</p>
        </section>
      )}
      {presenting && (
        <ActionModal
          title={t('lc.presentOf', { name: presenting.code })}
          text={t('lc.presentText', { date: presenting.presentBy })}
          okText={t('lc.present')}
          fields={[
            { name: 'presentedOn', label: 'f.presentedOn', kind: 'date', required: true, initial: today },
            { name: 'amount', label: 'f.amount', kind: 'decimal', required: true, initial: presenting.amount },
            { name: 'courier', label: 'f.courier', kind: 'text' },
            { name: 'trackingNo', label: 'f.trackingNo', kind: 'text' },
            { name: 'discrepancy', label: 'f.discrepancy', kind: 'area', hint: t('lc.discrepancyHint') },
          ]}
          onClose={() => setPresenting(null)}
          send={(v) => api('POST', base, presentationSchema.parse({ ...v, id: newPresentation, shipmentId: presenting.id }))}
        />
      )}
      {acting && (
        <ActionModal
          title={`${t(`presentation.${acting.action}`)} ${acting.p.shipmentCode}`}
          text={acting.action === 'VOID' ? t('lc.presentVoidText') : undefined}
          okText={t(`presentation.${acting.action}`)}
          danger={acting.action === 'VOID' || acting.action === 'REFUSE'}
          fields={fields(acting.p, acting.action)}
          onClose={() => setActing(null)}
          send={(v) => api('POST', `${base}/${acting.p.id}/action`, presentationActionSchema.parse({ ...v, version: acting.p.version, action: acting.action }))}
        />
      )}
    </>
  );
}
