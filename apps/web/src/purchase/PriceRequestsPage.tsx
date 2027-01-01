import { useState } from 'react';
import { CopyOutlined, DeleteOutlined, PlusOutlined, PrinterOutlined } from '@ant-design/icons';
import { Alert, App, Button, Col, Drawer, Form, Input, InputNumber, Modal, Radio, Result, Row as GridRow, Skeleton, Table, Tabs } from 'antd';
import { useQuery } from '@tanstack/react-query';
import { useLocation, useNavigate } from 'react-router';
import { addDecimal, compareDecimal, priceRequestSchema, REQUEST_STATUSES, supplierQuoteSchema, type AuditEntry, type RequestStatus } from '@erp/shared';
import { api, newId, useCan, type Row } from '../api';
import { AuditTable } from '../AuditTable';
import { Money } from '../finance/common';
import { FailureAlert, useAction, useCopy, useSubmit } from '../forms';
import { errorText, localName, useI18n, type T } from '../i18n';
import { ListPage, OpenLink } from '../ListPage';
import { SourceSelect } from '../master/fields';
import { DateItem, localToday } from '../sales/common';
import { TotalsBox } from '../sales/SalesView';
import { Quantity, ReasonModal } from '../stock/common';
import { grouped, Info, TitleCell } from '../ui';
import { PurchaseProductSelect, SupplierSelect, type PurchaseProduct, type SupplierOption } from './common';

const TONES: Record<RequestStatus, string> = { OPEN: 'wait', DONE: 'on', CLOSED: 'done', VOID: 'off' };
function RequestStatusTag({ status }: { status: RequestStatus }) {
  const { t } = useI18n();
  return <span className={`status ${TONES[status]}`}>{t(`rfq.status.${status}`)}</span>;
}

/** 询价比价:同一批货问几家供应商,比完直接生成采购单 */
export function PriceRequestsPage() {
  const { t, locale } = useI18n();
  const can = useCan();
  return (
    <ListPage
      title={t('price-requests')}
      name={t('rfq.name')}
      emptyText={t('rfq.empty')}
      url="/purchase/requests"
      search={t('rfq.search')}
      newLabel={can('purchase.edit') ? t('rfq.new') : undefined}
      status={{ label: t('sales.notVoid'), options: [...REQUEST_STATUSES.map((s) => ({ value: s, label: t(`rfq.status.${s}`) })), { value: 'all', label: t('ui.all') }] }}
      columns={() => [
        {
          title: t('rfq.goods'),
          render: (_, r) => (
            <OpenLink id={r.id}>
              <TitleCell
                mark
                title={r.products.map((p: Row) => localName(locale, p)).join(t('ui.comma')) + (r.lineCount > r.products.length ? t('rfq.more', { n: r.lineCount }) : '')}
                sub={r.code}
              />
            </OpenLink>
          ),
        },
        { title: t('f.date'), width: 120, render: (_, r) => <span className="num nowrap">{r.date}</span> },
        { title: t('f.neededOn'), width: 130, render: (_, r) => <span className="num nowrap">{r.neededOn}</span> },
        {
          title: t('rfq.quoted'),
          render: (_, r) => (r.suppliers.length ? <TitleCell title={t('rfq.quotedCount', { n: r.suppliers.length })} sub={r.suppliers.join(t('ui.comma'))} /> : <span className="muted">{t('rfq.noQuotes')}</span>),
        },
        { title: t('f.buyer'), width: 130, dataIndex: 'createdByName' },
        { title: t('ui.status'), width: 130, render: (_, r) => <RequestStatusTag status={r.status} /> },
      ]}
    >
      {(id, { open, close }) => <RequestDrawer key={id} id={id === 'new' ? null : id} onOpen={open} onClose={close} />}
    </ListPage>
  );
}

function RequestDrawer({ id, onOpen, onClose }: { id: string | null; onOpen: (id: string) => void; onClose: () => void }) {
  const { t } = useI18n();
  const { modal } = App.useApp();
  const canEdit = useCan()('purchase.edit');
  const copy = useCopy();
  const act = useAction();
  const location = useLocation();
  const [form] = Form.useForm();
  const { submit, busy, failure, clearFailure, clearErrors } = useSubmit(form);
  const [newDocId] = useState(newId);
  const [editing, setEditing] = useState(id === null);
  const [dirty, setDirty] = useState(false);
  const [quoting, setQuoting] = useState<{ supplierId?: string } | null>(null);
  const [asking, setAsking] = useState<'CLOSE' | 'VOID' | null>(null);
  const [known, setKnown] = useState<Record<string, PurchaseProduct>>({});
  const path = `/purchase/requests/${id}`;
  const record = useQuery({ queryKey: ['purchase', 'request', id], queryFn: () => api('GET', path), enabled: id !== null, refetchOnWindowFocus: false, staleTime: 0 });
  const row = record.data;
  // 从缺料页带过来的产品和数量
  const from = (location.state as { lines?: Row[] } | null)?.lines;
  const quoted = Boolean(row?.quotes.length || row?.old.length);

  const startEdit = () => {
    setKnown(Object.fromEntries(row!.lines.map((l: Row) => [l.productId, { ...l, id: l.productId, code: l.productCode, active: true }])));
    form.resetFields();
    form.setFieldsValue(row!);
    setEditing(true);
  };
  const leave = () => {
    setDirty(false);
    setEditing(false);
    clearFailure();
  };
  const save = async (values: Row) => {
    const saved = await submit(priceRequestSchema, values, () =>
      id === null ? api('POST', '/purchase/requests', { ...values, id: newDocId }) : api('PATCH', path, { ...values, version: row!.version }),
    );
    if (!saved) return;
    if (id !== null) return leave();
    setDirty(false);
    onOpen(newDocId);
  };
  const discard = (then: () => void) =>
    dirty
      ? void modal.confirm({ title: t('ui.unsavedTitle'), content: t('ui.unsavedText'), okText: t('act.discard'), cancelText: t('act.continue'), okButtonProps: { danger: true }, onOk: then })
      : then();

  const content = editing ? (
    <>
      <FailureAlert
        code={failure}
        onReload={() => {
          leave();
          void record.refetch();
        }}
      />
      <Form
        form={form}
        layout="vertical"
        initialValues={id === null ? { date: localToday(), lines: from?.map((l) => ({ id: newId(), ...l })) ?? [{ id: newId() }] } : undefined}
        onFinish={save}
        onValuesChange={(changed: Row) => {
          setDirty(true);
          clearErrors(changed);
        }}
      >
        <section className="form-card">
          <h2>{t('sec.basic')}</h2>
          <GridRow gutter={16}>
            <Col xs={12} md={6}>
              <DateItem name="date" label="f.documentDate" required />
            </Col>
            <Col xs={12} md={6}>
              <DateItem name="neededOn" label="f.neededOn" />
            </Col>
            <Col xs={24} md={12}>
              <Form.Item name="remark" label={t('rfq.remark')}>
                <Input.TextArea autoSize={{ minRows: 1, maxRows: 6 }} placeholder={t('rfq.remarkHint')} />
              </Form.Item>
            </Col>
          </GridRow>
        </section>
        <section className="form-card">
          <h2>{t('rfq.goods')}</h2>
          {quoted && <Alert type="info" showIcon style={{ marginBottom: 14 }} title={t('rfq.linesFixed')} />}
          <Lines known={known} onKnown={(p) => setKnown((k) => ({ ...k, [p.id]: p }))} fixed={quoted} />
        </section>
      </Form>
    </>
  ) : (
    row && (
      <>
        {row.reason && <Alert type="info" showIcon style={{ marginBottom: 16 }} title={`${t(`rfq.status.${row.status as RequestStatus}`)}：${row.reason}`} />}
        <section className="form-card">
          <h2>{t('sec.basic')}</h2>
          <dl className="infos">
            <Info label={t('f.date')}>{row.date}</Info>
            <Info label={t('f.neededOn')}>{row.neededOn}</Info>
            <Info label={t('f.buyer')}>{row.createdByName}</Info>
            <Info label={t('rfq.remark')} wide>
              {row.remark}
            </Info>
          </dl>
        </section>
        <Compare key={row.version} row={row} canEdit={canEdit} onQuote={(supplierId) => setQuoting({ supplierId })} onClose={onClose} />
      </>
    )
  );

  return (
    <Drawer
      open
      size={1160}
      className="record-drawer"
      onClose={() => discard(onClose)}
      mask={{ closable: !dirty }}
      title={row ? row.code : t('rfq.new')}
      extra={row && <RequestStatusTag status={row.status} />}
      footer={
        (id === null || row) && (
          <div className="drawer-foot">
            <div className="first">
              {row?.status === 'OPEN' && canEdit && !editing && (
                <>
                  <Button danger onClick={() => setAsking('VOID')}>
                    {t('act.void')}
                  </Button>
                  <Button onClick={() => setAsking('CLOSE')}>{t('rfq.close')}</Button>
                </>
              )}
              {row?.status === 'CLOSED' && canEdit && <Button onClick={() => void act(() => api('POST', `${path}/status`, { version: row.version, action: 'REOPEN' }))}>{t('sales.reopen')}</Button>}
            </div>
            <Button onClick={() => discard(editing && id !== null ? leave : onClose)}>{t(editing ? 'act.cancel' : 'act.close')}</Button>
            {row && !editing && row.status !== 'VOID' && (
              <>
                <Button icon={<CopyOutlined />} onClick={() => void copy(inquiryText(t, row))}>
                  {t('rfq.copy')}
                </Button>
                <Button icon={<PrinterOutlined />} href={`/print/price-requests/${id}`} target="_blank">
                  {t('rfq.print')}
                </Button>
              </>
            )}
            {row?.status === 'OPEN' && canEdit && !editing && (
              <>
                <Button onClick={startEdit}>{t('act.edit')}</Button>
                <Button type={row.quotes.length ? 'default' : 'primary'} icon={<PlusOutlined />} onClick={() => setQuoting({})}>
                  {t('rfq.addQuote')}
                </Button>
              </>
            )}
            {editing && (
              <Button type="primary" loading={busy} onClick={() => form.submit()}>
                {t('act.save')}
              </Button>
            )}
          </div>
        )
      }
    >
      {record.error ? (
        <Result status="warning" title={errorText(t, record.error.message)} />
      ) : id !== null && !row ? (
        <Skeleton active />
      ) : editing ? (
        content
      ) : (
        <Tabs
          items={[
            { key: 'details', label: t('rfq.compare'), children: content },
            ...(row!.old.length ? [{ key: 'old', label: t('rfq.old'), children: <OldQuotes row={row!} /> }] : []),
            { key: 'history', label: t('ui.history'), children: <History id={id!} /> },
          ]}
        />
      )}
      {quoting && <QuoteModal request={row!} supplierId={quoting.supplierId} onClose={() => setQuoting(null)} />}
      {asking && (
        <ReasonModal
          title={t(asking === 'VOID' ? 'sales.voidTitle' : 'rfq.closeTitle', { name: row!.code })}
          text={t(asking === 'VOID' ? 'rfq.voidText' : 'rfq.closeText')}
          okText={t(asking === 'VOID' ? 'act.void' : 'rfq.close')}
          onClose={() => setAsking(null)}
          send={(v) => api('POST', `${path}/status`, { version: row!.version, action: asking, reason: v.reason })}
        />
      )}
    </Drawer>
  );
}

/** 发给供应商的文字,贴到微信或邮件里。不写别家的价格 */
const inquiryText = (t: T, row: Row) =>
  [
    t('rfq.letter', { code: row.code }),
    ...row.lines.map((l: Row, i: number) => `${i + 1}. ${[l.nameZh, l.spec, l.remark].filter(Boolean).join('，')}  ${grouped(l.quantity)} ${l.unitCode}`),
    ...(row.neededOn ? [t('rfq.letterDate', { date: row.neededOn })] : []),
    ...(row.remark ? [row.remark] : []),
    t('rfq.letterEnd'),
  ].join('\n');

function Lines({ known, onKnown, fixed }: { known: Record<string, PurchaseProduct>; onKnown: (p: PurchaseProduct) => void; fixed: boolean }) {
  const { t } = useI18n();
  const lines: Row[] = Form.useWatch('lines') ?? [];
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
            scroll={{ x: 720 }}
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
                      <PurchaseProductSelect aria-label={t('f.product')} disabled={fixed} known={known} onPick={onKnown} />
                    </Form.Item>
                  </>
                ),
              },
              {
                title: t('f.salesQuantity'),
                width: 160,
                render: (_, r) => (
                  <Form.Item name={[r.name, 'quantity']}>
                    <InputNumber aria-label={t('f.salesQuantity')} disabled={fixed} stringMode controls={false} suffix={<span className="muted">{known[lines[r.name]?.productId]?.unitCode}</span>} />
                  </Form.Item>
                ),
              },
              {
                title: t('rfq.lineRemark'),
                width: 260,
                render: (_, r) => (
                  <Form.Item name={[r.name, 'remark']}>
                    <Input aria-label={t('rfq.lineRemark')} disabled={fixed} />
                  </Form.Item>
                ),
              },
              {
                width: 48,
                render: (_, r) => !fixed && <Button type="text" icon={<DeleteOutlined />} aria-label={t('act.remove')} title={t('act.remove')} onClick={() => remove(r.name)} />,
              },
            ]}
          />
          <Form.ErrorList errors={errors} />
          {!fixed && (
            <Button icon={<PlusOutlined />} onClick={() => add({ id: newId() })} style={{ marginBottom: 18 }}>
              {t('sales.addLine')}
            </Button>
          )}
        </>
      )}
    </Form.List>
  );
}

const priceOf = (quote: Row, lineId: string): Row | undefined => quote.prices.find((p: Row) => p.lineId === lineId);
/** 每一行最便宜的那家,折成本位币比。过期的和不够起订量的买不到这个价,别家有报价时不选它 */
const cheapest = (row: Row): Record<string, string> =>
  Object.fromEntries(
    row.lines.flatMap((l: Row) => {
      const all = row.quotes.filter((q: Row) => priceOf(q, l.id));
      const usable = all.filter((q: Row) => !q.expired && !priceOf(q, l.id)!.belowMoq);
      const offers = usable.length ? usable : all;
      const best = offers.reduce((a: Row | null, q: Row) => (a && compareDecimal(priceOf(a, l.id)!.basePrice, priceOf(q, l.id)!.basePrice) <= 0 ? a : q), null);
      return best ? [[l.id, best.id]] : [];
    }),
  );

/** 比价表:一行一种货,一列一家。默认选最便宜的,可以改选 */
function Compare({ row, canEdit, onQuote, onClose }: { row: Row; canEdit: boolean; onQuote: (supplierId: string) => void; onClose: () => void }) {
  const { t, locale } = useI18n();
  const { modal } = App.useApp();
  const navigate = useNavigate();
  const act = useAction();
  const open = row.status === 'OPEN';
  const best = cheapest(row);
  const [picks, setPicks] = useState<Record<string, string>>(() => (open ? best : Object.fromEntries(row.lines.filter((l: Row) => l.quoteId).map((l: Row) => [l.id, l.quoteId]))));
  const picking = open && canEdit;
  const base = row.baseCurrencyCode;
  const chosen = row.quotes.filter((q: Row) => Object.values(picks).includes(q.id));
  const goods = row.lines.reduce((s: string, l: Row) => addDecimal(s, row.quotes.find((q: Row) => q.id === picks[l.id]) ? priceOf(row.quotes.find((q: Row) => q.id === picks[l.id])!, l.id)!.baseAmount : '0'), '0');
  const charges = chosen.reduce((s: string, q: Row) => addDecimal(s, q.baseCharges), '0');
  const missing = row.lines.filter((l: Row) => !picks[l.id]).length;

  const award = () =>
    modal.confirm({
      title: t('rfq.awardTitle', { n: chosen.length }),
      content: (
        <>
          <ul className="plain-list">
            {chosen.map((q: Row) => (
              <li key={q.id}>{t('rfq.awardLine', { supplier: q.supplierName, n: Object.values(picks).filter((id) => id === q.id).length })}</li>
            ))}
          </ul>
          {missing > 0 && <p className="negative">{t('rfq.awardMissing', { n: missing })}</p>}
          <p className="muted">{t('rfq.awardText')}</p>
        </>
      ),
      okText: t('needs.create'),
      onOk: async () => {
        const orders = chosen.map((q: Row) => ({ id: newId(), quoteId: q.id, lineIds: row.lines.filter((l: Row) => picks[l.id] === q.id).map((l: Row) => l.id) }));
        if (!(await act(() => api('POST', `/purchase/requests/${row.id}/award`, { version: row.version, date: localToday(), orders })))) return;
        onClose();
        void navigate(orders.length === 1 ? `/purchase-orders?open=${orders[0]!.id}` : '/purchase-orders?status=DRAFT');
      },
    });

  return (
    <section className="form-card">
      <h2>
        {t('rfq.compare')}
        {picking && row.quotes.length > 1 && (
          <Button size="small" style={{ marginLeft: 12 }} onClick={() => setPicks(best)}>
            {t('rfq.pickBest')}
          </Button>
        )}
      </h2>
      <Table<Row>
        size="small"
        rowKey="id"
        className="read-table quote-compare"
        pagination={false}
        dataSource={row.lines}
        scroll={{ x: 'max-content' }}
        columns={[
          {
            title: t('f.product'),
            fixed: 'left',
            render: (_, l) => (
              <>
                <TitleCell title={localName(locale, l)} sub={[l.productCode, l.spec, l.remark].filter(Boolean).join(' · ')} />
                {l.orderCode && <small className="muted num" style={{ display: 'block' }}>{t('rfq.ordered', { code: l.orderCode })}</small>}
              </>
            ),
          },
          { title: t('f.salesQuantity'), align: 'right', render: (_, l) => <Quantity value={l.quantity} unit={l.unitCode} strong /> },
          {
            title: t('rfq.last'),
            align: 'right',
            render: (_, l) =>
              l.last ? (
                <span title={l.last.supplierName}>
                  <span className="num nowrap">{`${grouped(l.last.unitPrice)} ${l.last.currencyCode}`}</span>
                  <small className="muted num" style={{ display: 'block' }}>{l.last.date}</small>
                </span>
              ) : (
                <span className="muted">–</span>
              ),
          },
          ...row.quotes.map((q: Row) => ({
            key: q.id,
            title: (
              <div className="quote-head">
                <b>{q.supplierName}</b>
                <small className="num">{[q.currencyCode, q.leadDays !== null && t('rfq.days', { n: q.leadDays }), q.validUntil && t('rfq.until', { date: q.validUntil })].filter(Boolean).join(' · ')}</small>
                {q.expired && open && <span className="code-chip warn">{t('rfq.expired')}</span>}
                {picking && (
                  <span className="quote-tools">
                    <Button type="link" size="small" onClick={() => setPicks((p) => ({ ...p, ...Object.fromEntries(q.prices.map((x: Row) => [x.lineId, q.id])) }))}>
                      {t('rfq.pickAll')}
                    </Button>
                    <Button type="link" size="small" onClick={() => onQuote(q.supplierId)}>
                      {t('rfq.again')}
                    </Button>
                  </span>
                )}
              </div>
            ),
            onCell: (l: Row) => ({ className: picks[l.id] === q.id ? 'picked' : undefined }),
            render: (_: unknown, l: Row) => {
              const p = priceOf(q, l.id);
              if (!p) return <span className="muted">{t('rfq.notQuoted')}</span>;
              const cell = (
                <span>
                  <b className="num nowrap">{`${grouped(p.unitPrice)} ${q.currencyCode}`}</b>
                  {best[l.id] === q.id && row.quotes.length > 1 && <span className="code-chip kind-in" style={{ marginLeft: 6 }}>{t('rfq.best')}</span>}
                  {q.currencyCode !== base && <small className="muted num" style={{ display: 'block' }}>{`≈ ${grouped(p.basePrice)} ${base}`}</small>}
                  {p.moq && <small className={p.belowMoq ? 'negative num' : 'muted num'} style={{ display: 'block' }}>{t(p.belowMoq ? 'rfq.belowMoq' : 'rfq.moqIs', { n: grouped(p.moq) })}</small>}
                </span>
              );
              return picking ? (
                <Radio checked={picks[l.id] === q.id} onChange={() => setPicks((v) => ({ ...v, [l.id]: q.id }))} aria-label={`${q.supplierName} ${l.productCode}`}>
                  {cell}
                </Radio>
              ) : (
                cell
              );
            },
          })),
        ]}
        summary={() =>
          row.quotes.length > 0 && (
            <Table.Summary.Row>
              <Table.Summary.Cell index={0} colSpan={3}>
                <span className="muted">{t('rfq.allFrom', { currency: base })}</span>
              </Table.Summary.Cell>
              {row.quotes.map((q: Row, i: number) => (
                <Table.Summary.Cell index={i + 3} key={q.id}>
                  <Money value={q.baseTotal} strong />
                  {q.prices.length < row.lines.length && <small className="muted" style={{ display: 'block' }}>{t('rfq.partial', { n: q.prices.length, total: row.lines.length })}</small>}
                  {q.charges !== '0' && <small className="muted num" style={{ display: 'block' }}>{t('rfq.withCharges', { amount: `${grouped(q.charges)} ${q.currencyCode}` })}</small>}
                  {q.remark && <small className="muted" style={{ display: 'block' }}>{q.remark}</small>}
                </Table.Summary.Cell>
              ))}
            </Table.Summary.Row>
          )
        }
      />
      {row.quotes.length === 0 ? (
        <p className="muted">{t('rfq.noQuotesText')}</p>
      ) : (
        chosen.length > 0 && (
          <>
            <TotalsBox rows={charges === '0' ? [] : [[t('rfq.goodsTotal'), <Money key="g" value={goods} />], [t('f.charges'), <Money key="c" value={charges} />]]} total={<span className="num">{`${grouped(addDecimal(goods, charges))} ${base}`}</span>} />
            {picking && (
              <div style={{ textAlign: 'right', marginBottom: 18 }}>
                <Button type="primary" onClick={award}>
                  {t('rfq.award', { n: chosen.length })}
                </Button>
              </div>
            )}
          </>
        )
      )}
    </section>
  );
}

/** 录一家的报价。没报的货留空 */
function QuoteModal({ request, supplierId, onClose }: { request: Row; supplierId?: string; onClose: () => void }) {
  const { t, locale } = useI18n();
  const [form] = Form.useForm();
  const [id] = useState(newId);
  const { submit, busy, failure, clearErrors } = useSubmit(form);
  const old: Row | undefined = request.quotes.find((q: Row) => q.supplierId === supplierId);
  const currency: string | undefined = Form.useWatch('currencyCode', form);
  const pick = (s: SupplierOption) => form.setFieldsValue({ currencyCode: s.currencyCode, leadDays: s.leadTimeDays });
  return (
    <Modal open width={820} title={t(old ? 'rfq.againTitle' : 'rfq.addQuote')} okText={t('act.save')} okButtonProps={{ loading: busy }} onOk={() => form.submit()} onCancel={onClose}>
      <FailureAlert code={failure === 'validation' ? null : failure} />
      {old && <p className="muted">{t('rfq.againText')}</p>}
      <Form
        form={form}
        layout="vertical"
        initialValues={{
          date: localToday(),
          supplierId,
          ...(old && { currencyCode: old.currencyCode, leadDays: old.leadDays, charges: old.charges === '0' ? undefined : old.charges, remark: old.remark }),
          lines: request.lines.map((l: Row) => ({ lineId: l.id, unitPrice: old && priceOf(old, l.id)?.unitPrice, moq: old && priceOf(old, l.id)?.moq })),
        }}
        onValuesChange={clearErrors}
        onFinish={async (v: Row) => {
          // 错误要标在原来那一行,所以记住每一行的位置
          const filled = v.lines.filter((l: Row) => l.unitPrice);
          const values = { ...v, id, leadDays: v.leadDays == null || v.leadDays === '' ? null : Number(v.leadDays), lines: filled };
          if (await submit(supplierQuoteSchema, values, () => api('POST', `/purchase/requests/${request.id}/quotes`, values))) onClose();
        }}
      >
        <GridRow gutter={16}>
          <Col xs={24} md={12}>
            <Form.Item name="supplierId" label={t('f.supplier')} required>
              <SupplierSelect disabled={Boolean(old)} onPick={pick} />
            </Form.Item>
          </Col>
          <Col xs={12} md={6}>
            <Form.Item name="currencyCode" label={t('f.currencyCode')} required>
              <SourceSelect source={{ lookup: 'currencies', by: 'code' }} />
            </Form.Item>
          </Col>
          <Col xs={12} md={6}>
            <DateItem name="date" label="rfq.quoteDate" required />
          </Col>
        </GridRow>
        <Table<Row>
          size="small"
          className="edit-table quote-prices"
          rowKey="id"
          pagination={false}
          dataSource={request.lines}
          scroll={{ y: 320 }}
          columns={[
            { title: t('f.product'), render: (_, l) => <TitleCell title={localName(locale, l)} sub={[l.productCode, l.spec].filter(Boolean).join(' · ')} /> },
            { title: t('f.salesQuantity'), width: 130, align: 'right', render: (_, l) => <Quantity value={l.quantity} unit={l.unitCode} /> },
            {
              title: t('f.unitPrice'),
              width: 170,
              render: (_, l, i) => (
                <>
                  <Form.Item name={['lines', i, 'lineId']} hidden noStyle>
                    <Input />
                  </Form.Item>
                  <Form.Item name={['lines', i, 'unitPrice']}>
                    <InputNumber aria-label={`${t('f.unitPrice')} ${l.productCode}`} stringMode controls={false} min="0" placeholder={t('rfq.notQuoted')} suffix={<span className="muted">{currency}</span>} />
                  </Form.Item>
                </>
              ),
            },
            {
              title: t('f.moq'),
              width: 130,
              render: (_, l, i) => (
                <Form.Item name={['lines', i, 'moq']}>
                  <InputNumber aria-label={`${t('f.moq')} ${l.productCode}`} stringMode controls={false} min="0" />
                </Form.Item>
              ),
            },
          ]}
        />
        <GridRow gutter={16} style={{ marginTop: 4 }}>
          <Col xs={12} md={6}>
            <Form.Item name="leadDays" label={t('f.leadDays')}>
              <InputNumber controls={false} min={0} max={999} precision={0} style={{ width: '100%' }} />
            </Form.Item>
          </Col>
          <Col xs={12} md={6}>
            <DateItem name="validUntil" label="f.validUntil" />
          </Col>
          <Col xs={24} md={12}>
            <Form.Item name="charges" label={t('rfq.charges')}>
              <InputNumber stringMode controls={false} min="0" style={{ width: '100%' }} suffix={<span className="muted">{currency}</span>} />
            </Form.Item>
          </Col>
          <Col span={24}>
            <Form.Item name="remark" label={t('f.remark')}>
              <Input maxLength={1000} placeholder={t('rfq.quoteRemarkHint')} />
            </Form.Item>
          </Col>
        </GridRow>
      </Form>
    </Modal>
  );
}

/** 已经被新报价代替的,或作废的 */
function OldQuotes({ row }: { row: Row }) {
  const { t, locale } = useI18n();
  return (
    <div className="panel">
      <Table<Row>
        size="small"
        rowKey="id"
        pagination={false}
        dataSource={row.old}
        scroll={{ x: 'max-content' }}
        columns={[
          { title: t('f.date'), width: 120, render: (_, q) => <span className="num nowrap">{q.date}</span> },
          { title: t('f.supplier'), render: (_, q) => <TitleCell title={q.supplierName} sub={q.remark} /> },
          {
            title: t('f.unitPrice'),
            render: (_, q) => q.prices.map((p: Row) => <div key={p.lineId} className="num">{`${localName(locale, row.lines.find((l: Row) => l.id === p.lineId)!)} ${grouped(p.unitPrice)} ${q.currencyCode}`}</div>),
          },
          { title: t('f.user'), width: 120, dataIndex: 'createdByName' },
        ]}
      />
    </div>
  );
}

function History({ id }: { id: string }) {
  const history = useQuery({ queryKey: ['purchase', 'request', id, 'history'], queryFn: () => api<AuditEntry[]>('GET', `/purchase/requests/${id}/history`) });
  return (
    <div className="panel">
      <AuditTable entries={history.data} loading={history.isPending} single />
    </div>
  );
}
