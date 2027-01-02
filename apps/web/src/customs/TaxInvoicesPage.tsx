import { useEffect, useState } from 'react';
import { ArrowLeftOutlined, DeleteOutlined, PlusOutlined } from '@ant-design/icons';
import { Alert, Button, Col, Drawer, Form, Input, InputNumber, Modal, Result, Row as GridRow, Select, Skeleton, Table, Tabs } from 'antd';
import { useQuery } from '@tanstack/react-query';
import { Link, useNavigate, useSearchParams } from 'react-router';
import { fromInteger, multiply, TAX_INVOICE_KINDS, TAX_INVOICE_USAGES, taxInvoiceSchema, taxOf, toInteger, withoutTax } from '@erp/shared';
import { api, newId, useCan, useMe, type Row } from '../api';
import { DateRange, Money, MoneyStatusTag } from '../finance/common';
import { FailureAlert, useSubmit } from '../forms';
import { errorText, useI18n, type Key } from '../i18n';
import { ListPage, OpenLink } from '../ListPage';
import { RemoteSelect, type RemoteSelectProps } from '../RemoteSelect';
import { DateItem, localToday } from '../sales/common';
import { TotalsBox } from '../sales/SalesView';
import { Quantity, ReasonModal } from '../stock/common';
import { grouped, Info, TitleCell } from '../ui';
import { ActionModal, History, isNumber, SupplierSelect } from './common';
import { ImportInvoices } from './ImportInvoices';

const SUPPLIERS = '/tax-invoices/options/suppliers';
const DEFAULT_RATE = '13';

function UsageTag({ usage, claimed }: { usage: string; claimed?: boolean }) {
  const { t } = useI18n();
  return (
    <span className="tags">
      <span className={`status ${{ NONE: 'draft', REFUND: 'on', DEDUCT: 'done' }[usage]}`}>{t(`taxInvoice.usage.${usage}` as Key)}</span>
      {claimed && <span className="code-chip">{t('taxInvoice.claimed')}</span>}
    </span>
  );
}

export function TaxInvoicesPage() {
  const { t } = useI18n();
  const can = useCan();
  const canEdit = can('taxInvoice.edit');
  const [marking, setMarking] = useState(false);
  const [importing, setImporting] = useState(false);
  return (
    <>
      <ListPage
        exportAs="tax-invoices"
        title={t('tax-invoices')}
        name={t('taxInvoice.name')}
        url="/tax-invoices"
        search={t('taxInvoice.search')}
        emptyText={t('taxInvoice.empty')}
        newLabel={canEdit ? t('taxInvoice.new') : undefined}
        tools={(tools) => (
          <>
            <Link to="/missing-invoices">
              <Button>{t('missing-invoices')}</Button>
            </Link>
            {canEdit && <Button onClick={() => setMarking(true)}>{t('taxInvoice.mark')}</Button>}
            {canEdit && <Button onClick={() => setImporting(true)}>{t('taxImport.open')}</Button>}
            {canEdit && (
              <Button type="primary" icon={<PlusOutlined />} onClick={() => tools.change({ open: 'new' }, false)}>
                {t('taxInvoice.new')}
              </Button>
            )}
          </>
        )}
        status={{ label: t('finance.status.VALID'), options: [{ value: 'VOID', label: t('finance.status.VOID') }, { value: 'all', label: t('ui.all') }] }}
        filters={(tools) => (
          <>
            <Select
              allowClear
              aria-label={t('f.invoiceUsage')}
              placeholder={t('f.invoiceUsage')}
              style={{ width: 150 }}
              value={tools.params.get('usage') ?? undefined}
              onChange={(usage?: string) => tools.change({ usage: usage ?? null })}
              options={TAX_INVOICE_USAGES.map((v) => ({ value: v, label: t(`taxInvoice.usage.${v}`) }))}
            />
            <DateRange {...tools} />
          </>
        )}
        summary={(d) => (
          <>
            {(['amount', 'tax', 'total'] as const).map((k) => (
              <span key={k}>
                {t(`taxInvoice.${k}`)} <b>{grouped(d.sums[k])}</b>
              </span>
            ))}
          </>
        )}
        columns={() => [
          {
            title: t('f.supplier'),
            render: (_, r) => (
              <OpenLink id={r.id}>
                <TitleCell mark title={r.supplierName} sub={r.invoiceNo} />
              </OpenLink>
            ),
          },
          { title: t('f.date'), width: 120, render: (_, r) => <span className="num nowrap">{r.date}</span> },
          { title: t('declaration.goods'), render: (_, r) => <TitleCell title={r.goods[0]} sub={[r.orders.join(', '), r.lineCount > 1 && t('declaration.more', { n: r.lineCount })].filter(Boolean).join(' · ')} /> },
          { title: t('taxInvoice.amount'), align: 'right', render: (_, r) => <Money value={r.amount} /> },
          { title: t('taxInvoice.tax'), align: 'right', render: (_, r) => <Money value={r.tax} /> },
          { title: t('taxInvoice.total'), align: 'right', render: (_, r) => <Money strong value={r.total} currency={r.baseCurrencyCode} /> },
          { title: t('ui.status'), width: 190, render: (_, r) => (r.status === 'VOID' ? <MoneyStatusTag status="VOID" /> : r.kind === 'NORMAL' ? <span className="muted">{t('taxInvoice.kind.NORMAL')}</span> : <UsageTag usage={r.usage} claimed={r.claimed} />) },
        ]}
      >
        {(id, { open, close }) => (id === 'new' ? <InvoiceForm onClose={close} onOpen={open} /> : <InvoiceDrawer key={id} id={id} onClose={close} />)}
      </ListPage>
      {marking && <MarkModal onClose={() => setMarking(false)} />}
      {importing && <ImportInvoices onClose={() => setImporting(false)} />}
    </>
  );
}

/** 货收了、发票还没开齐的采购单 */
export function MissingInvoicesPage() {
  const { t } = useI18n();
  const navigate = useNavigate();
  const canEdit = useCan()('taxInvoice.edit');
  const base = useMe().data!.company.baseCurrencyCode;
  return (
    <ListPage
      title={t('missing-invoices')}
      name={t('taxInvoice.missingName')}
      url="/tax-invoices/pending"
      search={t('taxInvoice.missingSearch')}
      emptyTitle={t('taxInvoice.missingNone')}
      emptyText={t('taxInvoice.missingEmpty')}
      tools={() => (
        <Link to="/tax-invoices">
          <Button icon={<ArrowLeftOutlined />}>{t('tax-invoices')}</Button>
        </Link>
      )}
      filters={() => <span className="muted">{t('taxInvoice.missingHint')}</span>}
      summary={(d) => (
        <span>
          {t('taxInvoice.missing')} <b>{`${grouped(d.missing)} ${base}`}</b>
        </span>
      )}
      columns={() => [
        { title: t('f.supplier'), render: (_, r) => <TitleCell mark title={r.supplierName} sub={r.code} /> },
        { title: t('f.date'), width: 120, render: (_, r) => <span className="num nowrap">{r.date}</span> },
        { title: t('taxInvoice.received'), align: 'right', render: (_, r) => <Money value={r.received} /> },
        { title: t('taxInvoice.invoiced'), align: 'right', render: (_, r) => <Money value={r.invoiced} /> },
        { title: t('taxInvoice.missing'), align: 'right', render: (_, r) => <Money strong value={r.missing} currency={r.currencyCode} /> },
        {
          width: 120,
          align: 'right',
          render: (_, r) =>
            canEdit && (
              <Button size="small" onClick={() => void navigate(`/tax-invoices?open=new&orderId=${r.id}&supplierId=${r.supplierId}`)}>
                {t('taxInvoice.register')}
              </Button>
            ),
        },
      ]}
    />
  );
}

interface PurchaseLineOption extends Row {
  id: string;
  active: boolean;
  orderCode: string;
  productCode: string;
  nameZh: string;
  left: string;
  unitCode: string;
}
export const PurchaseLineSelect = ({ supplierId, ...props }: RemoteSelectProps<PurchaseLineOption> & { supplierId?: string }) => (
  <RemoteSelect<PurchaseLineOption>
    {...props}
    url="/tax-invoices/options/purchase-lines"
    params={supplierId ? { supplierId } : undefined}
    label={(l) => [l.orderCode, l.productCode, l.nameZh, l.left !== '0' && `(${grouped(l.left)} ${l.unitCode})`]}
  />
);
interface ProductOption extends Row {
  id: string;
  active: boolean;
  code: string;
  nameZh: string;
}
export const ProductPick = (props: RemoteSelectProps<ProductOption>) => <RemoteSelect<ProductOption> {...props} url="/tax-invoices/options/products" label={(p) => [p.code, p.nameZh]} />;

/** 采购价含税:先算含税金额,再拆成不含税金额和税额 */
function lineFrom(l: Row): Row {
  const total = l.unitPrice && l.left !== '0' ? multiply(l.left, l.unitPrice, 2) : null;
  const amount = total && withoutTax(total, DEFAULT_RATE);
  return {
    id: newId(),
    purchaseLineId: l.id,
    productId: l.productId,
    nameZh: l.nameZh,
    unitCode: l.unitCode,
    quantity: l.left === '0' ? undefined : l.left,
    taxRate: DEFAULT_RATE,
    ...(total && amount && { amount, tax: fromInteger(toInteger(total, 2) - toInteger(amount, 2), 2) }),
  };
}

function InvoiceForm({ onClose, onOpen }: { onClose: () => void; onOpen: (id: string) => void }) {
  const { t } = useI18n();
  const [params] = useSearchParams();
  const base = useMe().data!.company.baseCurrencyCode;
  const [form] = Form.useForm();
  const [id] = useState(newId);
  const { submit, busy, failure, clearErrors } = useSubmit(form);
  const orderId = params.get('orderId');
  const supplierId: string | undefined = Form.useWatch('supplierId', form);
  const lines: Row[] = Form.useWatch('lines', { form, preserve: true }) ?? [];
  // 从“待收发票”点过来,带出整张采购单还没开票的货
  const order = useQuery({
    queryKey: ['tax-invoices', 'order', orderId],
    queryFn: () => api<Row[]>('GET', `/tax-invoices/options/purchase-lines?orderId=${orderId}`),
    enabled: Boolean(orderId),
    refetchOnWindowFocus: false,
  }).data;
  useEffect(() => {
    if (order) form.setFieldValue('lines', order.filter((l) => l.left !== '0').map(lineFrom));
  }, [order, form]);
  const total = (field: 'amount' | 'tax') => fromInteger(lines.reduce((s, l) => s + (isNumber(l?.[field]) ? toInteger(l[field], 8) : 0n), 0n), 8);
  const [amount, tax] = [total('amount'), total('tax')];
  const patch = (index: number, values: Row) => form.setFieldValue(['lines', index], { ...form.getFieldValue(['lines', index]), ...values });
  const retax = (index: number) => {
    const l = form.getFieldValue(['lines', index]);
    if (isNumber(l?.amount) && isNumber(l?.taxRate) && /^\d+(\.\d{1,2})?$/.test(l.amount) && /^\d+(\.\d{1,2})?$/.test(l.taxRate)) patch(index, { tax: taxOf(l.amount, l.taxRate) });
  };
  const money = (v: string) => <span className="num">{`${grouped(v)} ${base}`}</span>;
  return (
    <Drawer
      open
      size={1120}
      className="record-drawer"
      onClose={onClose}
      mask={{ closable: false }}
      title={t('taxInvoice.new')}
      footer={
        <div className="drawer-foot">
          <div className="first muted">{t('taxInvoice.lockHint')}</div>
          <Button onClick={onClose}>{t('act.cancel')}</Button>
          <Button type="primary" loading={busy} onClick={() => form.submit()}>
            {t('act.save')}
          </Button>
        </div>
      }
    >
      <FailureAlert code={failure} />
      <Form
        form={form}
        layout="vertical"
        initialValues={{ kind: 'SPECIAL', date: localToday(), supplierId: params.get('supplierId'), lines: [{ id: newId(), taxRate: DEFAULT_RATE }] }}
        onValuesChange={clearErrors}
        onFinish={async () => {
          const values = form.getFieldsValue(true);
          if (await submit(taxInvoiceSchema, values, () => api('POST', '/tax-invoices', { ...values, id }))) onOpen(id);
        }}
      >
        <section className="form-card">
          <GridRow gutter={16}>
            <Col xs={24} md={12}>
              <Form.Item name="supplierId" label={t('f.supplier')} required>
                <SupplierSelect url={SUPPLIERS} onPick={() => form.setFieldValue('lines', [{ id: newId(), taxRate: DEFAULT_RATE }])} />
              </Form.Item>
            </Col>
            <Col xs={24} md={12}>
              <Form.Item name="invoiceNo" label={t('f.taxInvoiceNo')} required extra={t('taxInvoice.noHint')}>
                <Input />
              </Form.Item>
            </Col>
            <Col xs={12} md={6}>
              <Form.Item name="kind" label={t('f.invoiceKind')} required>
                <Select options={TAX_INVOICE_KINDS.map((v) => ({ value: v, label: t(`taxInvoice.kind.${v}`) }))} popupMatchSelectWidth={false} />
              </Form.Item>
            </Col>
            <Col xs={12} md={6}>
              <DateItem name="date" label="f.invoiceDate" required />
            </Col>
            <Col xs={24} md={12}>
              <Form.Item name="remark" label={t('f.remark')}>
                <Input maxLength={500} />
              </Form.Item>
            </Col>
          </GridRow>
        </section>
        <section className="form-card">
          <h2>{t('taxInvoice.lines')}</h2>
          <p className="muted">{t('taxInvoice.linesHint')}</p>
          <Form.List name="lines">
            {(rows, { add, remove }) => (
              <>
                <Table
                  className="edit-table"
                  size="small"
                  rowKey="key"
                  pagination={false}
                  dataSource={rows}
                  tableLayout="fixed"
                  scroll={{ x: 1040 }}
                  locale={{ emptyText: t('err.salesNoLines') }}
                  columns={[
                    {
                      title: t('f.purchaseLine'),
                      width: 240,
                      render: (_, r) => (
                        <Form.Item name={[r.name, 'purchaseLineId']}>
                          <PurchaseLineSelect
                            aria-label={t('f.purchaseLine')}
                            allowClear
                            disabled={!supplierId}
                            supplierId={supplierId}
                            onPick={(l) => patch(r.name, { ...lineFrom(l), id: lines[r.name]?.id ?? newId() })}
                          />
                        </Form.Item>
                      ),
                    },
                    {
                      title: t('f.product'),
                      width: 160,
                      render: (_, r) => (
                        <Form.Item name={[r.name, 'productId']}>
                          <ProductPick aria-label={t('f.product')} disabled={Boolean(lines[r.name]?.purchaseLineId)} onPick={(p) => patch(r.name, { productId: p.id, nameZh: p.nameZh, unitCode: p.unitCode })} />
                        </Form.Item>
                      ),
                    },
                    {
                      title: t('f.invoiceName'),
                      width: 150,
                      render: (_, r) => (
                        <Form.Item name={[r.name, 'nameZh']}>
                          <Input aria-label={t('f.invoiceName')} />
                        </Form.Item>
                      ),
                    },
                    {
                      title: t('f.salesQuantity'),
                      width: 140,
                      render: (_, r) => (
                        <Form.Item name={[r.name, 'quantity']}>
                          <InputNumber aria-label={t('f.salesQuantity')} stringMode controls={false} suffix={<span className="muted">{lines[r.name]?.unitCode}</span>} />
                        </Form.Item>
                      ),
                    },
                    {
                      title: t('taxInvoice.amount'),
                      width: 120,
                      render: (_, r) => (
                        <Form.Item name={[r.name, 'amount']}>
                          <InputNumber aria-label={t('taxInvoice.amount')} stringMode controls={false} onChange={() => retax(r.name)} />
                        </Form.Item>
                      ),
                    },
                    {
                      title: t('f.taxRate'),
                      width: 76,
                      render: (_, r) => (
                        <Form.Item name={[r.name, 'taxRate']}>
                          <InputNumber aria-label={t('f.taxRate')} stringMode controls={false} onChange={() => retax(r.name)} />
                        </Form.Item>
                      ),
                    },
                    {
                      title: t('taxInvoice.tax'),
                      width: 110,
                      render: (_, r) => (
                        <Form.Item name={[r.name, 'tax']}>
                          <InputNumber aria-label={t('taxInvoice.tax')} stringMode controls={false} />
                        </Form.Item>
                      ),
                    },
                    { width: 48, render: (_, r) => <Button type="text" icon={<DeleteOutlined />} aria-label={t('act.remove')} title={t('act.remove')} onClick={() => remove(r.name)} /> },
                  ]}
                />
                <Button icon={<PlusOutlined />} onClick={() => add({ id: newId(), taxRate: DEFAULT_RATE })} style={{ margin: '12px 0 18px' }}>
                  {t('sales.addLine')}
                </Button>
              </>
            )}
          </Form.List>
          <TotalsBox
            rows={[
              [t('taxInvoice.amount'), money(amount)],
              [t('taxInvoice.tax'), money(tax)],
            ]}
            total={money(fromInteger(toInteger(amount, 8) + toInteger(tax, 8), 8))}
          />
        </section>
      </Form>
    </Drawer>
  );
}

function InvoiceDrawer({ id, onClose }: { id: string; onClose: () => void }) {
  const { t } = useI18n();
  const canEdit = useCan()('taxInvoice.edit');
  const [action, setAction] = useState<'REFUND' | 'DEDUCT' | 'NONE' | 'VOID' | null>(null);
  const record = useQuery({ queryKey: ['tax-invoices', 'record', id], queryFn: () => api('GET', `/tax-invoices/${id}`) });
  const row = record.data;
  const claimed = row?.lines.some((l: Row) => l.claimed !== '0');
  const live = canEdit && row?.status === 'VALID';
  const mark = (usage: string, usageOn: string | null) => api('POST', '/tax-invoices/usage', { items: [{ id, version: row!.version }], usage, usageOn });
  return (
    <Drawer
      open
      size={1120}
      className="record-drawer"
      onClose={onClose}
      title={row && `${row.invoiceNo} ${row.supplierName}`}
      extra={row && (row.status === 'VOID' ? <MoneyStatusTag status="VOID" /> : <UsageTag usage={row.usage} claimed={claimed} />)}
      footer={
        <div className="drawer-foot">
          <div className="first">
            {live && !claimed && (
              <Button danger onClick={() => setAction('VOID')}>
                {t('act.void')}
              </Button>
            )}
          </div>
          <Button onClick={onClose}>{t('act.close')}</Button>
          {live && row.kind !== 'NORMAL' && (
            <>
              {row.usage !== 'NONE' && <Button onClick={() => setAction('NONE')}>{t('taxInvoice.unmark')}</Button>}
              {row.usage !== 'DEDUCT' && !claimed && <Button onClick={() => setAction('DEDUCT')}>{t('taxInvoice.toDeduct')}</Button>}
              {row.usage !== 'REFUND' && (
                <Button type="primary" onClick={() => setAction('REFUND')}>
                  {t('taxInvoice.toRefund')}
                </Button>
              )}
            </>
          )}
        </div>
      }
    >
      {record.error ? (
        <Result status="warning" title={errorText(t, record.error.message)} />
      ) : !row ? (
        <Skeleton active />
      ) : (
        <Tabs
          items={[
            {
              key: 'details',
              label: t('sales.content'),
              children: (
                <>
                  {row.status === 'VOID' && <Alert type="info" showIcon style={{ marginBottom: 16 }} title={t('finance.voidNote', { reason: row.voidReason, name: row.voidedByName })} />}
                  {row.status === 'VALID' && row.lines.some((l: Row) => l.over) && <Alert type="warning" showIcon style={{ marginBottom: 16 }} title={t('taxInvoice.over')} />}
                  <section className="form-card">
                    <dl className="infos">
                      <Info label={t('f.supplier')}>{`${row.supplierCode} ${row.supplierName}`}</Info>
                      <Info label={t('f.invoiceKind')}>{t(`taxInvoice.kind.${row.kind}` as Key)}</Info>
                      <Info label={t('f.invoiceDate')}>{row.date}</Info>
                      <Info label={t('taxInvoice.amount')}>
                        <Money value={row.amount} currency={row.baseCurrencyCode} />
                      </Info>
                      <Info label={t('taxInvoice.tax')}>
                        <Money value={row.tax} currency={row.baseCurrencyCode} />
                      </Info>
                      <Info label={t('taxInvoice.total')}>
                        <Money strong value={row.total} currency={row.baseCurrencyCode} />
                      </Info>
                      <Info label={t('f.usageOn')}>{row.usageOn}</Info>
                      <Info label={t('f.createdBy')}>{row.createdByName}</Info>
                      <Info label={t('f.remark')} wide>
                        {row.remark}
                      </Info>
                    </dl>
                  </section>
                  <div className="panel">
                    <Table<Row>
                      size="small"
                      rowKey="id"
                      pagination={false}
                      dataSource={row.lines}
                      scroll={{ x: 'max-content' }}
                      columns={[
                        { title: t('f.invoiceName'), render: (_, l) => <TitleCell title={l.nameZh} sub={[l.productCode, l.orderedName && l.orderedName !== l.nameZh && t('taxInvoice.ordered', { name: l.orderedName })].filter(Boolean).join(' · ')} /> },
                        { title: t('f.purchaseLine'), dataIndex: 'purchaseOrderCode' },
                        { title: t('f.salesQuantity'), align: 'right', render: (_, l) => <Quantity strong value={l.quantity} unit={l.unitCode} /> },
                        { title: t('taxInvoice.amount'), align: 'right', render: (_, l) => <Money value={l.amount} /> },
                        { title: t('f.taxRate'), align: 'right', render: (_, l) => <span className="num">{`${l.taxRate}%`}</span> },
                        { title: t('taxInvoice.tax'), align: 'right', render: (_, l) => <Money value={l.tax} /> },
                        { title: t('taxInvoice.claimedQuantity'), align: 'right', render: (_, l) => <Quantity value={l.claimed} /> },
                      ]}
                    />
                  </div>
                </>
              ),
            },
            { key: 'history', label: t('ui.history'), children: <History url={`/tax-invoices/${id}/history`} /> },
          ]}
        />
      )}
      {row && action === 'VOID' && (
        <ReasonModal title={t('sales.voidTitle', { name: row.invoiceNo })} okText={t('act.void')} onClose={() => setAction(null)} send={(v) => api('POST', `/tax-invoices/${id}/void`, { version: row.version, reason: v.reason })} />
      )}
      {row && action && action !== 'VOID' && (
        <ActionModal
          title={t({ REFUND: 'taxInvoice.toRefund', DEDUCT: 'taxInvoice.toDeduct', NONE: 'taxInvoice.unmark' }[action] as Key)}
          text={t(action === 'NONE' ? 'taxInvoice.unmarkText' : 'taxInvoice.markText')}
          okText={t('act.save')}
          fields={action === 'NONE' ? [] : [{ name: 'usageOn', label: 'f.usageOn', kind: 'date', required: true }]}
          onClose={() => setAction(null)}
          send={(v) => mark(action, v.usageOn ?? null)}
        />
      )}
    </Drawer>
  );
}

/** 在税务平台一次勾选很多张,这里也一次标记 */
function MarkModal({ onClose }: { onClose: () => void }) {
  const { t } = useI18n();
  const [form] = Form.useForm();
  const { submit, busy, failure } = useSubmit(form);
  const [picked, setPicked] = useState<string[]>([]);
  const list = useQuery({ queryKey: ['tax-invoices', 'unmarked'], queryFn: () => api<{ items: Row[]; total: number }>('GET', '/tax-invoices?usage=NONE&pageSize=100') });
  const rows = (list.data?.items ?? []).filter((r) => r.kind !== 'NORMAL');
  return (
    <Modal
      open
      width={860}
      title={t('taxInvoice.mark')}
      okText={t('taxInvoice.markN', { n: picked.length })}
      okButtonProps={{ loading: busy, disabled: picked.length === 0 }}
      onOk={() => form.submit()}
      onCancel={onClose}
    >
      <FailureAlert code={failure} />
      <Form
        form={form}
        layout="vertical"
        initialValues={{ usage: 'REFUND', usageOn: localToday() }}
        onFinish={async (v: Row) => {
          const items = rows.filter((r) => picked.includes(r.id)).map((r) => ({ id: r.id, version: r.version }));
          if (await submit(null, v, () => api('POST', '/tax-invoices/usage', { ...v, items }))) onClose();
        }}
      >
        <p className="muted">{t('taxInvoice.markText')}</p>
        <GridRow gutter={16}>
          <Col span={12}>
            <Form.Item name="usage" label={t('f.invoiceUsage')} required>
              <Select options={(['REFUND', 'DEDUCT'] as const).map((v) => ({ value: v, label: t(`taxInvoice.usage.${v}`) }))} />
            </Form.Item>
          </Col>
          <Col span={12}>
            <DateItem name="usageOn" label="f.usageOn" required />
          </Col>
        </GridRow>
      </Form>
      <Table<Row>
        size="small"
        rowKey="id"
        loading={list.isPending}
        dataSource={rows}
        scroll={{ y: 320 }}
        pagination={false}
        locale={{ emptyText: t('taxInvoice.allMarked') }}
        rowSelection={{ selectedRowKeys: picked, onChange: (keys) => setPicked(keys as string[]) }}
        columns={[
          { title: t('f.supplier'), render: (_, r) => <TitleCell title={r.supplierName} sub={r.invoiceNo} /> },
          { title: t('f.date'), width: 110, render: (_, r) => <span className="num nowrap">{r.date}</span> },
          { title: t('taxInvoice.amount'), align: 'right', render: (_, r) => <Money value={r.amount} /> },
          { title: t('taxInvoice.tax'), align: 'right', render: (_, r) => <Money value={r.tax} /> },
        ]}
      />
    </Modal>
  );
}
