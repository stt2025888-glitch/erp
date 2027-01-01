import { useEffect, useMemo, useState } from 'react';
import { createPortal } from 'react-dom';
import { DeleteOutlined, PlusOutlined, PrinterOutlined } from '@ant-design/icons';
import { Alert, Button, Input, InputNumber, QRCode, Segmented, Select } from 'antd';
import { useQuery } from '@tanstack/react-query';
import { useSearchParams } from 'react-router';
import { cartonQuantities, locationCode, parseSerials, productCode, shortSerials } from '@erp/shared';
import { api, useCan, type Row } from '../api';
import { localName, useI18n } from '../i18n';
import { grouped, PageHead } from '../ui';
import { StockProductSelect, useLocations, type StockProduct } from './common';

interface Label {
  key: string;
  /** 二维码的内容,扫得回来 */
  code: string;
  big?: string;
  title?: string;
  /** 唛头这样原样分行的文字 */
  marks?: string;
  lines: string[];
}
const KINDS = ['PRODUCT', 'LOCATION', 'CARTON'] as const;
type LabelKind = (typeof KINDS)[number];
/** 宽 × 高,毫米。A4 是一张纸排三列八行的不干胶 */
const SIZES = { '60x40': [60, 40], '80x50': [80, 50], '100x70': [100, 70], '100x150': [100, 150], A4: [70, 37] } as const;
type Size = keyof typeof SIZES;
const MOST = 2000;
const PREVIEW = 12;

/** 打印产品、仓位和外箱标签。二维码能用扫码枪扫回系统 */
export function LabelsPage() {
  const { t } = useI18n();
  const can = useCan();
  const [params, setParams] = useSearchParams();
  const kind = (KINDS.find((k) => k === params.get('kind')) ?? 'PRODUCT') as LabelKind;
  const [chosenSize, setSize] = useState<Size | null>(null);
  const size = chosenSize ?? (kind === 'CARTON' ? '100x150' : '60x40');
  const [labels, setLabels] = useState<Label[]>([]);
  const [printing, setPrinting] = useState(false);
  useEffect(() => {
    if (!printing) return;
    // 二维码先画好再打开打印窗口
    const timer = setTimeout(() => {
      window.print();
      setPrinting(false);
    }, 100);
    return () => clearTimeout(timer);
  }, [printing]);
  const Source = { PRODUCT: ProductLabels, LOCATION: PlaceLabels, CARTON: CartonLabels }[kind];
  return (
    <>
      <PageHead title={t('labels')} note={labels.length > 0 && t('label.count', { n: labels.length })}>
        <Select aria-label={t('label.size')} style={{ width: 230 }} value={size} onChange={setSize} options={(Object.keys(SIZES) as Size[]).map((s) => ({ value: s, label: s === 'A4' ? t('label.a4') : t('label.mm', { size: s.replace('x', ' × ') }) }))} />
        <Button type="primary" icon={<PrinterOutlined />} loading={printing} disabled={labels.length === 0 || labels.length > MOST} onClick={() => setPrinting(true)}>
          {t('label.print')}
        </Button>
      </PageHead>
      <div className="label-page">
        <section className="panel panel-pad">
          <Segmented
            style={{ marginBottom: 16 }}
            value={kind}
            onChange={(k) => {
              setLabels([]);
              setParams({ kind: String(k) }, { replace: true });
            }}
            options={KINDS.filter((k) => k !== 'CARTON' || can('shipment.ship')).map((k) => ({ value: k, label: t(`label.kind.${k}`) }))}
          />
          <Source key={kind} from={params} onChange={setLabels} />
        </section>
        <section>
          {labels.length > MOST && <Alert type="warning" showIcon style={{ marginBottom: 14 }} title={t('label.tooMany', { n: MOST })} />}
          {labels.length === 0 ? <p className="muted">{t('label.empty')}</p> : <p className="muted">{t('label.preview', { n: Math.min(PREVIEW, labels.length) })}</p>}
          <div className="label-preview">
            {labels.slice(0, PREVIEW).map((l) => (
              <LabelView key={l.key} label={l} size={size} />
            ))}
          </div>
        </section>
      </div>
      {printing &&
        createPortal(
          <div className={`label-print${size === 'A4' ? ' sheet' : ''}`}>
            <style>{size === 'A4' ? '@page { size: A4; margin: 0; }' : `@page { size: ${SIZES[size][0]}mm ${SIZES[size][1]}mm; margin: 0; }`}</style>
            {labels.map((l) => (
              <LabelView key={l.key} label={l} size={size} />
            ))}
          </div>,
          document.body,
        )}
    </>
  );
}

function LabelView({ label, size }: { label: Label; size: Size }) {
  const [width, height] = SIZES[size];
  return (
    <div className={`label${label.marks !== undefined ? ' carton' : ''}`} style={{ width: `${width}mm`, height: `${height}mm`, fontSize: `${Math.min(width / 21, height / 13)}mm` }}>
      <QRCode type="svg" value={label.code} bordered={false} marginSize={0} size={200} color="#000" />
      <div className="label-text">
        {label.marks && <pre>{label.marks}</pre>}
        {label.big && <b className="label-big">{label.big}</b>}
        {label.title && <b className="label-title">{label.title}</b>}
        {label.lines.filter(Boolean).map((l, i) => (
          <span key={i}>{l}</span>
        ))}
      </div>
    </div>
  );
}

interface Pick {
  key: number;
  product?: StockProduct;
  batchNo: string;
  /** 每个序列号一张 */
  serials: string[];
  copies: number;
}
let next = 1;
const blank = (rest: Partial<Pick> = {}): Pick => ({ key: next++, batchNo: '', serials: [], copies: 1, ...rest });

/** 产品标签:自己选产品和张数,或者从一张出入库单带过来 */
function ProductLabels({ from, onChange }: { from: URLSearchParams; onChange: (l: Label[]) => void }) {
  const { t, locale } = useI18n();
  const [rows, setRows] = useState<Pick[]>(() => [blank()]);
  const document = from.get('document');
  const productId = from.get('productId');
  const source = useQuery({ queryKey: ['stock', 'document', document], queryFn: () => api('GET', `/stock/documents/${document}`), enabled: Boolean(document) });
  const ids: string[] = document ? [...new Set<string>((source.data?.lines ?? []).map((l: Row) => l.productId))] : productId ? [productId] : [];
  const found = useQuery({
    queryKey: ['options', 'label-products', ids],
    queryFn: async () => (await Promise.all(ids.map((id) => api<StockProduct[]>('GET', `/stock/options/products?id=${id}`)))).flat(),
    enabled: ids.length > 0,
  });
  useEffect(() => {
    if (!found.data) return;
    const products = found.data;
    const lines: Row[] = document ? source.data!.lines : [{ productId, batchNo: from.get('batchNo') ?? '' }];
    const seen = new Map<string, Pick>();
    for (const l of lines) {
      // 单据上的序列号缩写成一段一段的,这里展开
      const parsed = parseSerials((l.serials ?? []).join('\n'));
      const serials = 'serials' in parsed ? parsed.serials : [];
      const key = `${l.productId}|${l.batchNo}`;
      const pick = seen.get(key) ?? blank({ product: products.find((p) => p.id === l.productId), batchNo: l.batchNo ?? '' });
      seen.set(key, { ...pick, serials: [...new Set([...pick.serials, ...serials])] });
    }
    setRows([...seen.values()].filter((r) => r.product));
  }, [found.data]);
  useEffect(() => {
    onChange(
      rows.flatMap((r) => {
        const { product } = r;
        if (!product) return [];
        const batchNo = r.batchNo.trim();
        return (r.serials.length ? r.serials : ['']).flatMap((serialNo) =>
          Array.from({ length: Math.min(r.copies, MOST) }, (_, i) => ({
            key: `${r.key}-${serialNo}-${i}`,
            code: productCode(product.code, batchNo, serialNo),
            title: localName(locale, product),
            lines: [product.spec, product.code, batchNo && `${t('f.batchNo')} ${batchNo}`, serialNo && `SN ${serialNo}`],
          })),
        );
      }),
    );
  }, [rows, locale]);
  const edit = (key: number, change: Partial<Pick>) => setRows((old) => old.map((r) => (r.key === key ? { ...r, ...change } : r)));
  const known = Object.fromEntries(rows.flatMap((r) => (r.product ? [[r.product.id, r.product]] : [])));
  return (
    <>
      {rows.map((r) => (
        <div className="label-row" key={r.key}>
          <StockProductSelect aria-label={t('f.product')} known={known} value={r.product?.id} onPick={(product) => edit(r.key, { product, batchNo: '', serials: [] })} />
          {r.serials.length > 0 ? (
            <span className="num label-serials" title={shortSerials(r.serials).join(', ')}>
              {shortSerials(r.serials).join(', ')}
            </span>
          ) : (
            r.product?.trackBatch && <Input aria-label={t('f.batchNo')} placeholder={t('f.batchNo')} value={r.batchNo} maxLength={60} onChange={(e) => edit(r.key, { batchNo: e.target.value })} />
          )}
          <InputNumber aria-label={t('label.copies')} min={1} max={MOST} precision={0} value={r.copies} suffix={t('label.sheets')} style={{ width: 96 }} onChange={(copies) => edit(r.key, { copies: copies ?? 1 })} />
          <Button type="text" icon={<DeleteOutlined />} aria-label={t('act.remove')} onClick={() => setRows((old) => old.filter((x) => x.key !== r.key))} />
        </div>
      ))}
      <Button icon={<PlusOutlined />} onClick={() => setRows((old) => [...old, blank()])}>
        {t('stock.addLine')}
      </Button>
      <p className="muted" style={{ margin: '14px 0 0' }}>{t('label.productHint')}</p>
    </>
  );
}

function PlaceLabels({ onChange }: { from: URLSearchParams; onChange: (l: Label[]) => void }) {
  const { t, locale } = useI18n();
  const places = (useLocations().data ?? []).filter((l) => l.active);
  const warehouses = [...new Map(places.map((l) => [l.warehouse.id, l.warehouse])).values()];
  const [warehouseId, setWarehouse] = useState<string | null>(null);
  const [chosen, setChosen] = useState<string[]>([]);
  const warehouse = warehouses.find((w) => w.id === warehouseId) ?? warehouses[0];
  const here = useMemo(() => places.filter((l) => l.warehouse.id === warehouse?.id), [places.length, warehouse?.id]);
  useEffect(() => {
    onChange(
      here
        .filter((l) => chosen.length === 0 || chosen.includes(l.id))
        .map((l) => ({ key: l.id, code: locationCode(l.warehouse.code, l.code), big: l.code, lines: [`${l.warehouse.code} ${localName(locale, l.warehouse)}`, l.zone] })),
    );
  }, [here, chosen, locale]);
  return (
    <>
      <div className="label-field">
        <label>{t('f.warehouseId')}</label>
        <Select
          aria-label={t('f.warehouseId')}
          value={warehouse?.id}
          onChange={(id) => {
            setWarehouse(id);
            setChosen([]);
          }}
          options={warehouses.map((w) => ({ value: w.id, label: `${w.code} ${localName(locale, w)}` }))}
        />
      </div>
      <div className="label-field">
        <label>{t('f.locationId')}</label>
        <Select mode="multiple" aria-label={t('f.locationId')} placeholder={t('label.allPlaces', { n: here.length })} value={chosen} onChange={setChosen} options={here.map((l) => ({ value: l.id, label: l.code }))} showSearch={{ optionFilterProp: 'label' }} />
      </div>
    </>
  );
}

/** 外箱标签:按发货单的箱数编号,唛头里的箱号换成这一箱的 */
function CartonLabels({ from, onChange }: { from: URLSearchParams; onChange: (l: Label[]) => void }) {
  const { t, locale } = useI18n();
  const [id, setId] = useState<string | null>(from.get('shipment'));
  const list = useQuery({ queryKey: ['deliveries', 'labels'], queryFn: () => api<{ items: Row[] }>('GET', '/deliveries?status=all&pageSize=50') });
  const shipment = useQuery({ queryKey: ['deliveries', id], queryFn: () => api('GET', `/deliveries/${id}`), enabled: Boolean(id) });
  const row = shipment.data;
  // 发货单上没写箱数的,在这里临时填
  const [filled, setFilled] = useState<Record<string, number | null>>({});
  const cartonsOf = (l: Row): number => l.cartons || filled[l.id] || 0;
  const total = (row?.lines ?? []).reduce((s: number, l: Row) => s + cartonsOf(l), 0);
  const missing: Row[] = (row?.lines ?? []).filter((l: Row) => !l.cartons);
  useEffect(() => {
    if (!row) return onChange([]);
    let no = 0;
    onChange(
      row.lines.flatMap((l: Row) =>
        cartonQuantities(l.quantity, Math.min(cartonsOf(l), MOST + 1), l.cartons ? l.product.qtyPerCarton : null).map((quantity) => {
          no += 1;
          return {
            key: `${l.id}-${no}`,
            code: productCode(l.productCode),
            marks: withCartonNo(row.marks, no, total),
            title: l.nameEn || l.nameZh,
            lines: [[l.productCode, l.customerRef && `PO ${l.customerRef}`].filter(Boolean).join(' · '), quantity ? `QTY ${grouped(quantity)} ${l.unitCode}` : ''],
          };
        }),
      ),
    );
  }, [row, filled, locale]);
  const options = [...(list.data?.items ?? [])];
  if (row && !options.some((o) => o.id === row.id)) options.unshift(row);
  return (
    <>
      <div className="label-field">
        <label>{t('label.shipment')}</label>
        <Select aria-label={t('label.shipment')} placeholder={t('ui.select')} value={id ?? undefined} onChange={setId} showSearch={{ optionFilterProp: 'label' }} options={options.map((o) => ({ value: o.id, label: `${o.code} ${o.customerName}` }))} />
      </div>
      {missing.length > 0 && <p>{t('label.noCartons')}</p>}
      {missing.map((l) => (
        <div className="label-row" key={l.id}>
          <span className="label-name">{`${localName(locale, l as { nameZh: string; nameEn: string })} · ${grouped(l.quantity)} ${l.unitCode}`}</span>
          <InputNumber aria-label={`${l.productCode} ${t('f.cartons')}`} min={0} max={MOST} precision={0} value={filled[l.id]} suffix={t('f.cartons')} style={{ width: 110 }} onChange={(n) => setFilled((old) => ({ ...old, [l.id]: n }))} />
        </div>
      ))}
      <p className="muted">{t('label.cartonHint')}</p>
    </>
  );
}
/** 唛头里写着箱号(C/NO.)的那一行换成这一箱的,没有就加在最后 */
export function withCartonNo(marks: string, no: number, total: number) {
  const mine = `C/NO. ${no}/${total}`;
  const lines = marks.split('\n').map((l) => l.trim()).filter(Boolean);
  const at = lines.findIndex((l) => /^(C\s*\/\s*N|CTN|CARTON)\s*(O|NO)?\b/i.test(l));
  return (at >= 0 ? lines.map((l, i) => (i === at ? mine : l)) : [...lines, mine]).join('\n');
}
