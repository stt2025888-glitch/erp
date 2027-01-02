import { useMemo, useState } from 'react';
import { UploadOutlined } from '@ant-design/icons';
import { Alert, App, Button, Drawer, Input, Table, Upload } from 'antd';
import { keepPreviousData, useQuery, useQueryClient } from '@tanstack/react-query';
import { taxInvoiceSchema } from '@erp/shared';
import { api, ApiFailure, newId, type Row } from '../api';
import { Money } from '../finance/common';
import { readText } from '../finance/statement';
import { errorText, useI18n } from '../i18n';
import { Quantity } from '../stock/common';
import { TitleCell } from '../ui';
import { SupplierSelect } from './common';
import { readInvoiceFile, readInvoices, type ImportedInvoice, type SkippedInvoice } from './invoiceImport';
import { ProductPick, PurchaseLineSelect } from './TaxInvoicesPage';

interface Picked {
  purchaseLineId: string | null;
  productId: string | null;
}
type State = 'recorded' | 'noSupplier' | 'noProduct' | 'noQuantity' | 'check' | 'ready' | 'done' | 'failed';
const TONE: Record<State, string> = { recorded: 'off', noSupplier: 'wait', noProduct: 'wait', noQuantity: 'off', check: 'draft', ready: 'done', done: 'on', failed: 'wait' };

/** 选税务平台导出的文件 → 自动对上供应商和采购单 → 看一眼 → 一次录入 */
export function ImportInvoices({ onClose }: { onClose: () => void }) {
  const { t } = useI18n();
  const { message } = App.useApp();
  const queryClient = useQueryClient();
  const [source, setSource] = useState<{ name: string; invoices: (ImportedInvoice & { id: string })[]; skipped: SkippedInvoice[] } | null>(null);
  const [failure, setFailure] = useState<string | null>(null);
  const [suppliers, setSuppliers] = useState<Record<string, string>>({});
  // 人选的采购明细或产品,优先于自动对上的
  const [picks, setPicks] = useState<Record<string, Picked>>({});
  const [results, setResults] = useState<Record<string, string>>({});
  const [chosen, setChosen] = useState<string[] | null>(null);
  const [busy, setBusy] = useState(false);

  const load = (name: string, read: ReturnType<typeof readInvoices>) => {
    setPicks({});
    setSuppliers({});
    setResults({});
    setChosen(null);
    setFailure(null);
    if (!read || read.invoices.length + read.skipped.length === 0) {
      setSource(null);
      setFailure(t('taxImport.unknown'));
    } else if (read.invoices.length > 500) {
      setSource(null);
      setFailure(t('taxImport.tooMany'));
    } else setSource({ name, skipped: read.skipped, invoices: read.invoices.map((i) => ({ ...i, id: newId() })) });
  };
  const match = useQuery({
    queryKey: ['tax-invoices', 'match', source?.invoices.map((i) => i.id), suppliers],
    queryFn: () =>
      api<Row[]>('POST', '/tax-invoices/match', {
        invoices: source!.invoices.map((i) => ({ invoiceNo: i.invoiceNo, kind: i.kind, date: i.date, sellerName: i.sellerName, sellerTaxNo: i.sellerTaxNo, supplierId: suppliers[i.invoiceNo] ?? null, lines: i.lines.map(({ nameZh, spec, quantity, amount, tax }) => ({ nameZh, spec, quantity, amount, tax })) })),
      }),
    enabled: Boolean(source?.invoices.length),
    placeholderData: keepPreviousData,
    refetchOnWindowFocus: false,
    staleTime: Infinity,
  });
  const rows = useMemo(
    () =>
      (source?.invoices ?? []).map((i) => {
        const m = match.data?.find((x) => x.invoiceNo === i.invoiceNo);
        const lines = i.lines.map((l, at) => {
          const auto = m?.lines[at] as Row | null | undefined;
          const own = picks[`${i.invoiceNo}|${at}`];
          return { ...l, key: `${i.invoiceNo}|${at}`, auto: own ? null : auto, purchaseLineId: own ? own.purchaseLineId : (auto?.purchaseLineId ?? null), productId: own ? own.productId : (auto?.productId ?? null) };
        });
        const result = results[i.invoiceNo];
        const state: State =
          result === 'done'
            ? 'done'
            : result
              ? 'failed'
              : m?.recordedId
                ? 'recorded'
                : lines.some((l) => !l.quantity)
                  ? 'noQuantity'
                  : !m?.supplier
                    ? 'noSupplier'
                    : lines.some((l) => !l.productId)
                      ? 'noProduct'
                      : lines.some((l) => l.auto && !l.auto.sure)
                        ? 'check'
                        : 'ready';
        return { ...i, lines, state, supplier: m?.supplier as { id: string; code: string; name: string } | null | undefined, failure: result };
      }),
    [source, match.data, picks, results],
  );
  type Imported = (typeof rows)[number];
  const can = (r: Imported) => ['ready', 'check', 'failed'].includes(r.state) && r.supplier && r.lines.every((l) => l.productId);
  // 没动过勾选时,对得上的都勾着
  const selected = (chosen ?? rows.map((r) => r.invoiceNo)).filter((no) => rows.some((r) => r.invoiceNo === no && can(r)));

  const save = async () => {
    setBusy(true);
    let n = 0;
    try {
      for (const r of rows.filter((x) => selected.includes(x.invoiceNo))) {
        const input = {
          id: r.id,
          invoiceNo: r.invoiceNo,
          kind: r.kind,
          date: r.date,
          supplierId: r.supplier!.id,
          remark: r.remark,
          lines: r.lines.map((l) => ({ id: newId(), purchaseLineId: l.purchaseLineId, productId: l.productId, nameZh: l.nameZh.replace(/^\s*[*＊][^*＊]*[*＊]/, '').slice(0, 200), quantity: l.quantity, amount: l.amount, taxRate: l.taxRate, tax: l.tax })),
        };
        const checked = taxInvoiceSchema.safeParse(input);
        let result = 'done';
        if (!checked.success) result = errorText(t, checked.error.issues[0]!.message);
        else {
          try {
            await api('POST', '/tax-invoices', input);
            n++;
          } catch (e) {
            if (!(e instanceof ApiFailure)) throw e;
            result = errorText(t, e.error.fields?.[0]?.code ?? e.error.code);
          }
        }
        setResults((was) => ({ ...was, [r.invoiceNo]: result }));
      }
    } finally {
      setBusy(false);
      setChosen([]);
      await queryClient.invalidateQueries({ queryKey: ['tax-invoices'], predicate: (q) => q.queryKey[1] !== 'match' });
      await queryClient.invalidateQueries({ queryKey: ['list'] });
    }
    if (n) void message.success(t('taxImport.saved', { n }));
  };
  const count = (s: State) => rows.filter((r) => r.state === s).length;

  return (
    <Drawer
      open
      size={1120}
      className="record-drawer"
      onClose={onClose}
      mask={{ closable: !source }}
      title={t('taxImport.title')}
      footer={
        <div className="drawer-foot">
          <div className="first muted">{t('taxInvoice.lockHint')}</div>
          <Button onClick={onClose}>{t('act.close')}</Button>
          <Button type="primary" loading={busy} disabled={selected.length === 0 || match.isFetching} onClick={() => void save()}>
            {t('taxImport.save', { n: selected.length })}
          </Button>
        </div>
      }
    >
      <section className="form-card bank-source">
        <p className="muted">{t('taxImport.hint')}</p>
        <Upload
          accept=".xlsx,.csv,.txt,.xls"
          showUploadList={false}
          beforeUpload={(file) => {
            void readInvoiceFile(file).then((read) => load(file.name, read));
            return false;
          }}
        >
          <Button icon={<UploadOutlined />}>{t('taxImport.pick')}</Button>
        </Upload>{' '}
        {source?.name && <b>{source.name}</b>}
        {!source && (
          <Input.TextArea aria-label={t('taxImport.paste')} placeholder={t('taxImport.paste')} style={{ margin: '14px 0 18px' }} autoSize={{ minRows: 3, maxRows: 8 }} onChange={(e) => e.target.value.trim() && load('', readInvoices(readText(e.target.value)))} />
        )}
        {(failure || match.error) && <Alert type="error" showIcon style={{ margin: '14px 0' }} title={failure ?? errorText(t, match.error!.message)} />}
      </section>
      {source && source.skipped.length > 0 && (
        <Alert type="info" showIcon style={{ marginBottom: 16 }} title={t('taxImport.skipped', { n: source.skipped.length })} description={source.skipped.slice(0, 20).map((s) => <div key={s.invoiceNo}>{`${s.invoiceNo} ${s.sellerName}：${t(`taxImport.skip.${s.reason}`)}`}</div>)} />
      )}
      {source && source.invoices.length > 0 && (
        <>
          <div className="tab-tools">
            <span className="tags">
              {(['ready', 'check', 'noSupplier', 'noProduct', 'noQuantity', 'recorded', 'done', 'failed'] as const).filter((s) => count(s) > 0).map((s) => (
                <span key={s} className={`status ${TONE[s]}`}>{`${t(`taxImport.${s}`)} ${count(s)}`}</span>
              ))}
            </span>
          </div>
          <div className="panel">
            <Table<Imported>
              size="small"
              rowKey="invoiceNo"
              loading={match.isPending}
              dataSource={rows}
              pagination={rows.length > 50 ? { pageSize: 50, showSizeChanger: false } : false}
              scroll={{ x: 'max-content' }}
              rowSelection={{ selectedRowKeys: selected, onChange: (keys) => setChosen(keys as string[]), getCheckboxProps: (r) => ({ disabled: !can(r) || busy, 'aria-label': r.invoiceNo }) }}
              expandable={{
                defaultExpandAllRows: rows.length <= 10,
                expandedRowRender: (r) => (
                  <Table<Imported['lines'][number]>
                    size="small"
                    rowKey="key"
                    pagination={false}
                    dataSource={r.lines}
                    columns={[
                      { title: t('f.invoiceName'), render: (_, l) => <TitleCell title={l.nameZh} sub={l.spec} /> },
                      { title: t('f.salesQuantity'), align: 'right', render: (_, l) => l.quantity && <Quantity value={l.quantity} unit={l.unit} /> },
                      { title: t('taxInvoice.amount'), align: 'right', render: (_, l) => <Money value={l.amount} /> },
                      { title: t('taxInvoice.tax'), align: 'right', render: (_, l) => <Money value={l.tax} /> },
                      {
                        title: t('f.purchaseLine'),
                        width: 400,
                        render: (_, l) =>
                          ['recorded', 'done', 'noQuantity', 'noSupplier'].includes(r.state) ? null : (
                            <div className="tax-match">
                              <PurchaseLineSelect
                                aria-label={t('f.purchaseLine')}
                                allowClear
                                supplierId={r.supplier?.id}
                                value={l.purchaseLineId}
                                onChange={(v) => !v && setPicks((was) => ({ ...was, [l.key]: { purchaseLineId: null, productId: null } }))}
                                onPick={(p) => setPicks((was) => ({ ...was, [l.key]: { purchaseLineId: p.id, productId: p.productId } }))}
                              />
                              {!l.purchaseLineId && <ProductPick aria-label={t('f.product')} placeholder={t('taxImport.product')} value={l.productId} onPick={(p) => setPicks((was) => ({ ...was, [l.key]: { purchaseLineId: null, productId: p.id } }))} />}
                              {l.auto && !l.auto.sure && <small className="muted">{t(l.auto.samePrice === false ? 'taxImport.price' : 'taxImport.name', { name: l.auto.nameZh })}</small>}
                            </div>
                          ),
                      },
                    ]}
                  />
                ),
              }}
              columns={[
                {
                  title: t('f.supplier'),
                  render: (_, r) =>
                    r.supplier ? (
                      <TitleCell title={r.supplier.name} sub={r.invoiceNo} />
                    ) : (
                      <div className="tax-match">
                        <TitleCell title={r.sellerName} sub={r.invoiceNo} />
                        {r.state === 'noSupplier' && <SupplierSelect url="/tax-invoices/options/suppliers" aria-label={t('f.supplier')} placeholder={t('taxImport.supplier')} onPick={(s) => setSuppliers((was) => ({ ...was, [r.invoiceNo]: s.id }))} />}
                      </div>
                    ),
                },
                { title: t('f.invoiceDate'), width: 120, render: (_, r) => <span className="num nowrap">{r.date}</span> },
                { title: t('f.invoiceKind'), render: (_, r) => t(`taxInvoice.kind.${r.kind}`) },
                {
                  title: t('ui.status'),
                  width: 220,
                  render: (_, r) => (
                    <>
                      <span className={`status ${TONE[r.state]}`}>{t(`taxImport.${r.state}`)}</span>
                      {r.state === 'failed' && <small className="block negative">{r.failure}</small>}
                    </>
                  ),
                },
              ]}
            />
          </div>
        </>
      )}
    </Drawer>
  );
}
