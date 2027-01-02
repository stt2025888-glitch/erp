import { useEffect, useState } from 'react';
import { DeleteOutlined, PlusOutlined, PrinterOutlined } from '@ant-design/icons';
import { Alert, Button, Checkbox, Col, DatePicker, Form, Input, InputNumber, Row as GridRow, Select, Skeleton, Table } from 'antd';
import { useQuery } from '@tanstack/react-query';
import dayjs from 'dayjs';
import { Link, useSearchParams } from 'react-router';
import { CASH_PERMISSIONS, CLAIM_FROM, CLAIM_STATUSES, claimSchema, compareDecimal, DOC_TYPE_KEYS, DOC_TYPES, FILING_DAYS, fromInteger, toInteger, type ClaimAction } from '@erp/shared';
import { api, useCan, useMe, type Row } from '../api';
import { ExportButton } from '../ExportButton';
import { Money } from '../finance/common';
import { useI18n, type Key } from '../i18n';
import { ListPage, OpenLink } from '../ListPage';
import { localToday } from '../sales/common';
import { TotalsBox } from '../sales/SalesView';
import { Quantity } from '../stock/common';
import { grouped, Info, TitleCell } from '../ui';
import { ActionModal, isNumber, RecordDrawer, StateTag, type ActionField } from './common';
import { docName } from './Documents';

export function RefundClaimsPage() {
  const { t } = useI18n();
  const can = useCan();
  const base = useMe().data!.company.baseCurrencyCode;
  return (
    <ListPage
      exportAs="refund-claims"
      title={t('refund-claims')}
      name={t('claim.name')}
      url="/refund-claims"
      search={t('claim.search')}
      emptyText={t('claim.empty')}
      newLabel={can('refund.edit') ? t('claim.new') : undefined}
      status={{ label: t('sales.notVoid'), options: [...CLAIM_STATUSES.map((s) => ({ value: s, label: t(`claim.status.${s}`) })), { value: 'all', label: t('ui.all') }] }}
      filters={(tools) => (
        <DatePicker
          picker="month"
          aria-label={t('f.period')}
          placeholder={t('f.period')}
          value={tools.params.get('period') ? dayjs(`${tools.params.get('period')}-01`) : null}
          onChange={(v) => tools.change({ period: v?.format('YYYY-MM') ?? null })}
        />
      )}
      summary={(d) => (
        <>
          <span>
            {t('claim.waiting')} <b>{`${grouped(d.summary.waiting)} ${base}`}</b>
          </span>
          <span>
            {t('claim.refundedYear', { year: d.summary.year })} <b>{`${grouped(d.summary.refunded)} ${base}`}</b>
          </span>
        </>
      )}
      columns={() => [
        {
          title: t('f.claim'),
          render: (_, r) => (
            <OpenLink id={r.id}>
              <TitleCell title={r.code} sub={r.remark} />
            </OpenLink>
          ),
        },
        { title: t('f.period'), render: (_, r) => <TitleCell title={r.period} sub={t('claim.batch', { no: r.batchNo })} /> },
        { title: t('claim.declarations'), align: 'right', render: (_, r) => <span className="num">{r.declarations}</span> },
        { title: t('f.taxBase'), align: 'right', render: (_, r) => <Money value={r.base} /> },
        { title: t('f.refund'), align: 'right', render: (_, r) => <Money strong value={r.refund} currency={r.baseCurrencyCode} /> },
        { title: t('claim.dates'), render: (_, r) => <TitleCell title={r.refundedOn ?? r.approvedOn ?? r.submittedOn ?? ''} sub={r.statusNote} /> },
        { title: t('ui.status'), width: 120, render: (_, r) => <StateTag of="claim" value={r.status} /> },
      ]}
    >
      {(id, { open, close }) => <ClaimDrawer key={id} id={id === 'new' ? null : id} onOpen={open} onClose={close} />}
    </ListPage>
  );
}

function ClaimDrawer({ id, onOpen, onClose }: { id: string | null; onOpen: (id: string) => void; onClose: () => void }) {
  const { t } = useI18n();
  const can = useCan();
  const canEdit = can('refund.edit');
  // 到账的钱可以同时记进银行账户
  const canBank = can('payment.edit') && CASH_PERMISSIONS.every((p) => can(p));
  const banks = useQuery({ queryKey: ['options', 'payment-banks'], queryFn: () => api<Row[]>('GET', '/finance/options/banks'), enabled: canBank });
  const [action, setAction] = useState<{ row: Row; name: ClaimAction } | null>(null);
  const allowed = (row: Row, name: ClaimAction) => canEdit && CLAIM_FROM[name].includes(row.status as never);
  const button = (row: Row, name: ClaimAction, primary = false) =>
    allowed(row, name) && (
      <Button type={primary ? 'primary' : undefined} danger={name === 'VOID'} onClick={() => setAction({ row, name })}>
        {t(name === 'VOID' ? 'act.void' : `claim.${name}`)}
      </Button>
    );
  const row = action?.row;
  const fields = (r: Row, name: ClaimAction): ActionField[] => {
    const on = (label: Key): ActionField => ({ name: 'on', label, kind: 'date', required: true });
    if (name === 'SUBMIT') return [on('f.submittedOn')];
    if (name === 'APPROVE') return [on('f.approvedOn')];
    if (name === 'REFUND')
      return [
        on('f.refundedOn'),
        { name: 'amount', label: 'f.refundedAmount', kind: 'decimal', required: true, initial: r.refund },
        ...(canBank
          ? [{ name: 'accountId', label: 'f.accountId' as Key, kind: 'select' as const, hint: t('claim.bankHint'), options: (banks.data ?? []).filter((b) => b.active && b.currencyCode === r.baseCurrencyCode).map((b) => ({ value: b.id, label: `${b.code} ${b.bankName}` })) }]
          : []),
        { name: 'note', label: 'f.remark', kind: 'area' },
      ];
    if (name === 'FILE') return [{ ...on('f.filedOn'), initial: r.filedOn }, { name: 'place', label: 'f.filedPlace', kind: 'text', required: true, initial: r.filedPlace }];
    return [{ name: 'note', label: name === 'NOTE' ? 'f.statusNote' : 'f.reason', kind: 'area', required: true }];
  };
  return (
    <>
      <RecordDrawer
        id={id}
        url="/refund-claims"
        newTitle={t('claim.new')}
        titleOf={(r) => `${r.code} ${r.period}`}
        tag={(r) => <StateTag of="claim" value={r.status} />}
        schema={claimSchema}
        // 所属期默认是上个月:一般是下个月申报上个月的
        initial={{ period: dayjs(localToday()).subtract(1, 'month').format('YYYY-MM'), batchNo: '001', creditBalance: '0', lines: [] }}
        editable={(r) => canEdit && r.status === 'DRAFT'}
        formOf={(r, touch) => <ClaimForm claimId={r?.id} touch={touch} />}
        viewOf={(r) => <ClaimView row={r} />}
        first={(r) => button(r, 'VOID')}
        actions={(r) => (
          <>
            {r.status !== 'VOID' && (
              <Button icon={<PrinterOutlined />} href={`/print/refund-claims/${id}`} target="_blank">
                {t('claim.print')}
              </Button>
            )}
            {r.status !== 'VOID' && <ExportButton name="claim-lines" query={`claimId=${id}`} label={t('claimLines.export')} />}
            {button(r, 'REOPEN')}
            {button(r, 'UNREFUND')}
            {button(r, 'NOTE')}
            {button(r, 'FILE')}
            {button(r, 'SUBMIT', true)}
            {button(r, 'APPROVE', true)}
            {button(r, 'REFUND', true)}
          </>
        )}
        onOpen={onOpen}
        onClose={onClose}
      />
      {action && row && (
        <ActionModal
          title={action.name === 'VOID' ? t('sales.voidTitle', { name: row.code }) : t(`claim.${action.name}`)}
          text={action.name === 'VOID' ? undefined : t(`claim.${action.name}Text`)}
          okText={t(action.name === 'VOID' ? 'act.void' : 'act.save')}
          danger={action.name === 'VOID'}
          fields={fields(row, action.name)}
          onClose={() => setAction(null)}
          send={(v) => api('POST', `/refund-claims/${id}/action`, { ...v, version: row.version, action: action.name })}
        />
      )}
    </>
  );
}

/** 表单里的一行:报关单的一行配一张发票的一部分。生产企业不配发票 */
interface Line {
  declarationLineId: string;
  invoiceLineId: string | null;
  quantity: string;
}

/** 按分算预计退税额,跟后台的算法一样;最后保存时以后台的为准 */
function estimate(l: Line, candidate: Row | undefined, invoice: Row | undefined) {
  if (!candidate?.refundRate || !isNumber(l.quantity)) return { base: 0n, amount: 0n };
  const all = invoice ?? { quantity: candidate.quantity, amount: candidate.fobBase };
  const whole = toInteger(all.quantity, 8);
  if (whole === 0n) return { base: 0n, amount: 0n };
  const round = (a: bigint, b: bigint) => (a * 2n + b) / (b * 2n);
  const base = round(toInteger(all.amount, 2) * toInteger(l.quantity, 8), whole);
  const rate = invoice && compareDecimal(invoice.taxRate, candidate.refundRate) < 0 ? invoice.taxRate : candidate.refundRate;
  return { base, amount: round(base * toInteger(rate, 2), 10_000n) };
}

function ClaimForm({ claimId, touch }: { claimId?: string; touch: () => void }) {
  const { t } = useI18n();
  const form = Form.useFormInstance();
  const [params] = useSearchParams();
  const wanted = claimId ? null : params.get('declarationId');
  const base = useMe().data!.company.baseCurrencyCode;
  const found = useQuery({
    queryKey: ['refund-claims', 'candidates', claimId],
    queryFn: () => api<Row>('GET', `/refund-claims/candidates${claimId ? `?claimId=${claimId}` : ''}`),
    refetchOnWindowFocus: false,
    staleTime: 0,
    gcTime: 0,
  }).data;
  const lines: Line[] = Form.useWatch('lines', { form, preserve: true }) ?? [];
  const set = (next: Line[]) => {
    form.setFieldValue('lines', next);
    touch();
  };
  const trader = found?.method === 'TRADER';
  const start = (c: Row): Line[] => (trader ? c.matches.map((m: Row) => ({ declarationLineId: c.declarationLineId, invoiceLineId: m.invoiceLineId, quantity: m.quantity })) : [{ declarationLineId: c.declarationLineId, invoiceLineId: null, quantity: c.left }]);
  const claimable = (c: Row) => c.refundRate !== null && (!trader || c.matches.length > 0);
  useEffect(() => {
    if (!found || !wanted) return;
    const own = (found.lines as Row[]).filter((c) => c.declarationId === wanted);
    form.setFieldValue('lines', own.filter(claimable).flatMap(start));
    // 所属期不会早于出口的月份
    const month = own[0]?.exportedOn.slice(0, 7);
    if (month > form.getFieldValue('period')) form.setFieldValue('period', month);
    // 只在候选第一次到的时候带出来
  }, [found, wanted, form]);
  if (!found) return <Skeleton active />;
  const candidates: Row[] = found.lines;
  const invoices: Row[] = found.invoices;
  const mine = (c: Row) => lines.filter((l) => l.declarationLineId === c.declarationLineId);
  const invoiceOf = (l: Line) => invoices.find((i) => i.invoiceLineId === l.invoiceLineId);
  const amounts = lines.map((l) => estimate(l, candidates.find((c) => c.declarationLineId === l.declarationLineId), invoiceOf(l)));
  const money = (v: bigint) => <span className="num">{`${grouped(fromInteger(v, 2))} ${base}`}</span>;
  const unmarked = [...new Set(lines.map(invoiceOf).filter((i) => i && i.usage !== 'REFUND').map((i) => i!.invoiceNo))];
  const patch = (line: Line, values: Partial<Line>) => set(lines.map((l) => (l === line ? { ...l, ...values } : l)));
  return (
    <>
      <section className="form-card">
        <h2>{t('sec.basic')}</h2>
        <GridRow gutter={16}>
          <Col xs={12} md={6}>
            <Form.Item
              name="period"
              label={t('f.period')}
              required
              getValueProps={(v?: string) => ({ value: v ? dayjs(`${v}-01`) : undefined })}
              normalize={(v: dayjs.Dayjs | null) => v?.format('YYYY-MM') ?? null}
            >
              <DatePicker picker="month" allowClear={false} style={{ width: '100%' }} />
            </Form.Item>
          </Col>
          <Col xs={12} md={6}>
            <Form.Item name="batchNo" label={t('claim.batchNo')} required>
              <Input maxLength={3} />
            </Form.Item>
          </Col>
          {!trader && (
            <Col xs={12} md={6}>
              <Form.Item name="creditBalance" label={t('f.creditBalance')} required extra={t('claim.creditHint')}>
                <InputNumber stringMode controls={false} style={{ width: '100%' }} suffix={<span className="muted">{base}</span>} />
              </Form.Item>
            </Col>
          )}
          <Col xs={24} md={trader ? 12 : 6}>
            <Form.Item name="remark" label={t('f.remark')}>
              <Input maxLength={500} />
            </Form.Item>
          </Col>
        </GridRow>
      </section>
      <section className="form-card">
        <div className="tab-tools">
          <h2>{t('claim.lines')}</h2>
          <Button size="small" disabled={!candidates.some((c) => claimable(c) && mine(c).length === 0)} onClick={() => set([...lines, ...candidates.filter((c) => claimable(c) && mine(c).length === 0).flatMap(start)])}>
            {t('claim.all')}
          </Button>
        </div>
        <p className="muted">{t(trader ? 'claim.linesHint' : 'claim.linesHintFob')}</p>
        {found.more && <Alert type="info" showIcon style={{ marginBottom: 12 }} title={t('claim.more')} />}
        {candidates.length === 0 && <p>{t('claim.noCandidates')}</p>}
        {candidates.map((c) => {
          const own = mine(c);
          const open = invoices.filter((i) => i.productId === c.productId);
          const picked = own.reduce((s, l) => s + (isNumber(l.quantity) ? toInteger(l.quantity, 8) : 0n), 0n);
          const short = toInteger(c.left, 8) - picked;
          return (
            <div className={`claim-pick${own.length ? ' on' : ''}`} key={c.declarationLineId}>
              <div className="claim-head">
                <Checkbox
                  checked={own.length > 0}
                  disabled={own.length === 0 && !claimable(c)}
                  aria-label={`${c.declarationNo} ${c.nameZh}`}
                  onChange={(e) => set(e.target.checked ? [...lines, ...start(c)] : lines.filter((l) => l.declarationLineId !== c.declarationLineId))}
                />
                <TitleCell title={c.nameZh} sub={`${c.declarationNo} · ${c.exportedOn} · ${c.customerName}`} />
                <span className="push" />
                <span className="num">{c.hsCode}</span>
                {c.refundRate === null ? <span className="code-chip warn">{t('refund.status.NO_RATE')}</span> : <span className="code-chip">{t('declaration.rate', { rate: c.refundRate })}</span>}
                <Quantity strong value={c.left} unit={c.unitCode} />
              </div>
              {own.map((l, i) => {
                const at = lines.indexOf(l);
                const invoice = invoiceOf(l);
                return (
                  <div className="claim-invoice" key={i}>
                    {trader && (
                      <Form.Item name={['lines', at, 'invoiceLineId']}>
                        <Select
                          aria-label={t('f.taxInvoiceNo')}
                          popupMatchSelectWidth={false}
                          onChange={(v: string) => patch(l, { invoiceLineId: v })}
                          options={open.map((o) => ({ value: o.invoiceLineId, disabled: own.some((x) => x !== l && x.invoiceLineId === o.invoiceLineId), label: `${o.invoiceNo} ${o.supplierName} (${grouped(o.left)} ${o.unitCode}, ${o.taxRate}%)` }))}
                        />
                      </Form.Item>
                    )}
                    <Form.Item name={['lines', at, 'quantity']}>
                      <InputNumber aria-label={t('f.salesQuantity')} stringMode controls={false} suffix={<span className="muted">{c.unitCode}</span>} />
                    </Form.Item>
                    <span className="muted num">{t('claim.sum', { base: grouped(fromInteger(amounts[at]!.base, 2)), amount: grouped(fromInteger(amounts[at]!.amount, 2)) })}</span>
                    {invoice && invoice.nameZh !== c.nameZh && <span className="code-chip warn">{t('claim.nameDiffers', { name: invoice.nameZh })}</span>}
                    <span className="push" />
                    {own.length > 1 && <Button type="text" size="small" icon={<DeleteOutlined />} aria-label={t('act.remove')} title={t('act.remove')} onClick={() => set(lines.filter((x) => x !== l))} />}
                  </div>
                );
              })}
              {trader && (own.length > 0 || c.missing !== '0') && (
                <p className="claim-note">
                  {(own.length ? short > 0n : true) && <span className="qty-out">{t('claim.missing', { quantity: grouped(own.length ? fromInteger(short, 8) : c.missing), unit: c.unitCode })}</span>}
                  {own.length > 0 && short > 0n && open.some((o) => !own.some((l) => l.invoiceLineId === o.invoiceLineId)) && (
                    <Button
                      type="link"
                      size="small"
                      icon={<PlusOutlined />}
                      onClick={() => {
                        const next = open.find((o) => !own.some((l) => l.invoiceLineId === o.invoiceLineId))!;
                        const left = toInteger(next.left, 8);
                        set([...lines, { declarationLineId: c.declarationLineId, invoiceLineId: next.invoiceLineId, quantity: fromInteger(short < left ? short : left, 8) }]);
                      }}
                    >
                      {t('claim.addInvoice')}
                    </Button>
                  )}
                </p>
              )}
            </div>
          );
        })}
        {unmarked.length > 0 && <Alert type="warning" showIcon style={{ margin: '12px 0' }} title={t('claim.unmarked', { codes: unmarked.join(t('ui.comma')) })} />}
        {lines.length > 0 && (
          <TotalsBox
            rows={[[t('f.taxBase'), money(amounts.reduce((s, a) => s + a.base, 0n))]]}
            total={money(amounts.reduce((s, a) => s + a.amount, 0n))}
          />
        )}
      </section>
    </>
  );
}

/** 备案单证:合同、运输单据、委托报关的单据 */
const FILING = DOC_TYPE_KEYS.filter((k) => DOC_TYPES[k].filing);

function ClaimView({ row: r }: { row: Row }) {
  const { t } = useI18n();
  const can = useCan();
  const trader = r.method === 'TRADER';
  const unmarked = [...new Set(r.lines.filter((l: Row) => l.invoiceLineId && l.invoiceUsage !== 'REFUND').map((l: Row) => l.invoiceNo))];
  const fileBy = r.submittedOn && dayjs(r.submittedOn).add(FILING_DAYS, 'day').format('YYYY-MM-DD');
  const link = (permission: Parameters<typeof can>[0], to: string, text: string) => (can(permission) ? <Link to={to}>{text}</Link> : text);
  return (
    <>
      {r.status === 'DRAFT' && unmarked.length > 0 && <Alert type="warning" showIcon style={{ marginBottom: 16 }} title={t('claim.unmarked', { codes: unmarked.join(t('ui.comma')) })} />}
      {['SUBMITTED', 'APPROVED', 'REFUNDED'].includes(r.status) && !r.filedOn && <Alert type={localToday() > fileBy ? 'warning' : 'info'} showIcon style={{ marginBottom: 16 }} title={t('claim.fileBy', { date: fileBy })} />}
      <section className="form-card">
        <dl className="infos">
          <Info label={t('f.period')}>{r.period}</Info>
          <Info label={t('claim.batchNo')}>{r.batchNo}</Info>
          <Info label={t('refund.method')}>{t(`refund.method.${r.method}` as Key)}</Info>
          <Info label={t('f.taxBase')}>
            <Money value={r.base} currency={r.baseCurrencyCode} />
          </Info>
          {!trader && (
            <>
              <Info label={t('claim.amount')}>
                <Money value={r.amount} currency={r.baseCurrencyCode} />
              </Info>
              <Info label={t('f.creditBalance')}>
                <Money value={r.creditBalance} currency={r.baseCurrencyCode} />
              </Info>
            </>
          )}
          <Info label={t('f.refund')}>
            <Money strong value={r.refund} currency={r.baseCurrencyCode} />
          </Info>
          <Info label={t('claim.lost')}>
            <Money value={r.lost} currency={r.baseCurrencyCode} />
          </Info>
          <Info label={t('f.submittedOn')}>{r.submittedOn}</Info>
          <Info label={t('f.approvedOn')}>{r.approvedOn}</Info>
          <Info label={t('f.refundedOn')}>{r.refundedOn}</Info>
          <Info label={t('f.refundedAmount')}>{r.refundedAmount && <Money strong value={r.refundedAmount} currency={r.baseCurrencyCode} />}</Info>
          <Info label={t('f.accountId')}>
            {r.bankEntry && (
              <>
                {r.bankEntry.bank} {CASH_PERMISSIONS.every((p) => can(p)) ? <Link to={`/bank-entries?q=${r.bankEntry.code}${r.bankEntry.status === 'VOID' ? '&status=VOID' : ''}`}>{r.bankEntry.code}</Link> : r.bankEntry.code} {r.bankEntry.status === 'VOID' && t('claim.bankVoided')}
              </>
            )}
          </Info>
          <Info label={t('f.filedOn')}>{r.filedOn}</Info>
          <Info label={t('f.filedPlace')}>{r.filedPlace}</Info>
          <Info label={t('f.remark')} wide>
            {r.remark}
          </Info>
        </dl>
      </section>
      <div className="panel">
        <Table<Row>
          size="small"
          rowKey={(l) => `${l.declarationLineId}|${l.invoiceLineId}`}
          pagination={false}
          dataSource={r.lines}
          scroll={{ x: 'max-content' }}
          columns={[
            { title: t('f.declarationNo'), render: (_, l) => <TitleCell title={link('customs.view', `/declarations?open=${l.declarationId}`, l.declarationNo)} sub={`${l.exportedOn} · ${l.shipmentCode}`} /> },
            { title: t('f.declaredName'), render: (_, l) => <TitleCell title={l.nameZh} sub={l.hsCode} /> },
            ...(trader ? [{ title: t('f.taxInvoiceNo'), render: (_: unknown, l: Row) => <TitleCell title={l.invoiceId ? link('taxInvoice.view', `/tax-invoices?open=${l.invoiceId}`, l.invoiceNo) : l.invoiceNo} sub={l.supplierName} /> }] : []),
            { title: t('f.salesQuantity'), align: 'right', render: (_, l) => <Quantity value={l.quantity} unit={l.unitCode} /> },
            { title: t('f.taxBase'), align: 'right', render: (_, l) => <Money value={l.base} /> },
            { title: t('f.refundRate'), align: 'right', render: (_, l) => <span className="num">{`${l.refundRate}%`}</span> },
            { title: t('claim.amount'), align: 'right', render: (_, l) => <Money strong value={l.amount} /> },
          ]}
        />
      </div>
      <section className="form-card" style={{ marginTop: 16 }}>
        <h2>{t('claim.filing')}</h2>
        <p className="muted">{t('claim.filingHint')}</p>
        <Table<Row>
          size="small"
          className="read-table"
          rowKey="id"
          pagination={false}
          dataSource={r.filing}
          scroll={{ x: 'max-content' }}
          columns={[
            { title: t('f.declarationNo'), render: (_, d) => <TitleCell title={d.declarationNo} sub={link('customs.view', `/trade-documents?q=${d.shipmentCode}&status=all&open=${encodeURIComponent(`${d.shipmentId}|`)}`, d.shipmentCode)} /> },
            { title: t('claim.contracts'), render: (_, d) => <TitleCell title={d.orders.join(', ')} sub={d.purchases.join(', ')} /> },
            { title: t('claim.transport'), render: (_, d) => <TitleCell title={d.blNo || '–'} sub={d.vessel} /> },
            { title: t('f.broker'), dataIndex: 'broker' },
            {
              title: t('claim.documents'),
              render: (_, d) => (
                <span className="tags" style={{ width: 300 }}>
                  {FILING.map((type) => {
                    const doc = d.documents.find((x: Row) => x.type === type);
                    const got = doc && ['GOT', 'SENT'].includes(doc.status);
                    return (
                      <span key={type} className={`code-chip${got ? '' : ' warn'}`}>
                        {`${docName(t, { type })} ${t(got ? 'claim.has' : 'claim.hasNot')}`}
                      </span>
                    );
                  })}
                </span>
              ),
            },
          ]}
        />
      </section>
    </>
  );
}
