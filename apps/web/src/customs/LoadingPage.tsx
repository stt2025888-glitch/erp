import { useDeferredValue, useEffect, useMemo, useState } from 'react';
import { ArrowLeftOutlined, DeleteOutlined, PlusOutlined, PrinterOutlined } from '@ant-design/icons';
import { Alert, Button, Checkbox, Input, InputNumber, Result, Segmented, Skeleton, Table, Tooltip } from 'antd';
import { useQuery } from '@tanstack/react-query';
import { Link, useSearchParams } from 'react-router';
import { comparePlans, filled, type Block, type CartonKind, type ContainerSize, type Load } from '@erp/shared';
import { api, newId, useCan, type Row } from '../api';
import { errorText, localName, useI18n, type Key } from '../i18n';
import { PageHead, TitleCell } from '../ui';

interface Line {
  id: string;
  name: string;
  sub: string;
  productId?: string;
  /** 厘米、千克,按输入的文字存 */
  length: string | null;
  width: string | null;
  height: string | null;
  weight: string | null;
  cartons: number | null;
  layers: number | null;
  tip: boolean;
}
const empty = (): Line => ({ id: newId(), name: '', sub: '', length: null, width: null, height: null, weight: null, cartons: null, layers: null, tip: false });
/** 八种颜色够分清,再多的用灰色,靠表格里的编号认 */
const COLORS = 8;
const colorOf = (i: number) => (i < COLORS ? `var(--sku-${i + 1})` : 'var(--sku-more)');
// 尺寸和重量只用来估算怎么摆,可以用 Number
const millimetres = (v: string | null) => Math.round(Number(v) * 10);
const metres = (mm: number) => (mm / 1000).toFixed(1);
const cubic = (v: number) => (v / 1e9).toFixed(1);
const SOURCES = ['shipments', 'orders', 'quotations'] as const;

/** 装柜计算:几种箱子要几个柜,怎么摆。只算不存 */
export function LoadingPage() {
  const { t, locale } = useI18n();
  const can = useCan();
  const [params] = useSearchParams();
  const kind = SOURCES.find((k) => k === params.get('from'));
  const id = params.get('id');
  const source = useQuery({ queryKey: ['container-loading', kind, id], queryFn: () => api<Row>('GET', `/container-loading/${kind}/${id}`), enabled: Boolean(kind && id), refetchOnWindowFocus: false });
  const [lines, setLines] = useState<Line[]>(() => (kind && id ? [] : [empty()]));
  const [type, setType] = useState<string | null>(null);
  const doc = source.data;
  useEffect(() => {
    if (doc)
      setLines(
        doc.lines.map((l: Row) => ({
          id: l.id, productId: l.productId, name: localName(locale, l), sub: l.productCode, length: l.length, width: l.width, height: l.height, weight: l.weight, cartons: l.cartons, layers: null, tip: false,
        })),
      );
  }, [doc, locale]);

  const patch = (lineId: string, values: Partial<Line>) => setLines((was) => was.map((l) => (l.id === lineId ? { ...l, ...values } : l)));
  const ready = (l: Line) => [l.length, l.width, l.height].every((v) => Number(v) > 0) && Number(l.cartons) > 0;
  const settled = useDeferredValue(lines);
  const plans = useMemo(() => {
    const kinds: CartonKind[] = settled.filter(ready).map((l) => ({
      key: l.id, length: millimetres(l.length), width: millimetres(l.width), height: millimetres(l.height), weight: Math.round(Number(l.weight ?? 0) * 1000), count: l.cartons!, layers: l.layers ?? 0, tip: l.tip,
    }));
    return kinds.length ? comparePlans(kinds) : [];
  }, [settled]);
  const works = plans.filter((p) => p.loads.length > 0 && Object.keys(p.rest).length === 0);
  // 柜子最少的;一样多的用小的
  const advised = works.toSorted((a, b) => a.loads.length - b.loads.length || a.size.length * a.size.height - b.size.length * b.size.height)[0]?.size.key;
  const plan = plans.find((p) => p.size.key === (type ?? advised)) ?? plans[0];
  const missing = lines.filter((l) => !ready(l) && (l.name || l.cartons));
  const number = (l: Line, field: 'length' | 'width' | 'height' | 'weight', label: Key) => (
    <InputNumber
      aria-label={`${t(label)} ${l.name}`}
      stringMode
      min="0"
      controls={false}
      status={field !== 'weight' && !(Number(l[field]) > 0) && (l.name || l.cartons) ? 'warning' : undefined}
      value={l[field]}
      onChange={(v) => patch(l.id, { [field]: v })}
      style={{ width: 76 }}
    />
  );

  return (
    <>
      <PageHead title={t('container-loading')} note={doc ? `${doc.code} ${doc.customerName}` : t('loading.note')}>
        {plan && plan.loads.length > 0 && (
          <Button className="no-print" icon={<PrinterOutlined />} onClick={() => window.print()}>
            {t('loading.print')}
          </Button>
        )}
        {can('customs.view') && (
          <Link to="/bookings" className="no-print">
            <Button icon={<ArrowLeftOutlined />}>{t('bookings')}</Button>
          </Link>
        )}
      </PageHead>
      {source.error ? (
        <Result status="warning" title={errorText(t, source.error.message)} />
      ) : kind && id && !doc ? (
        <Skeleton active />
      ) : (
        <>
          <section className="panel panel-pad no-print">
            <Table<Line>
              className="loading-goods"
              size="small"
              rowKey="id"
              pagination={false}
              dataSource={lines}
              scroll={{ x: 'max-content' }}
              columns={[
                { width: 30, render: (_, __, i) => <i className="sku" style={{ background: colorOf(i) }}>{i >= COLORS ? i + 1 : ''}</i> },
                {
                  title: t('loading.goods'),
                  render: (_, l) =>
                    l.productId ? (
                      <TitleCell title={can('product.view') ? <Link to={`/products?open=${l.productId}`}>{l.name}</Link> : l.name} sub={l.sub} />
                    ) : (
                      <Input aria-label={t('loading.goods')} placeholder={t('loading.goodsHint')} value={l.name} onChange={(e) => patch(l.id, { name: e.target.value })} style={{ width: 180 }} />
                    ),
                },
                { title: t('f.cartons'), render: (_, l) => <InputNumber aria-label={`${t('f.cartons')} ${l.name}`} min={1} max={100_000} precision={0} controls={false} value={l.cartons} onChange={(v) => patch(l.id, { cartons: v })} style={{ width: 84 }} /> },
                { title: t('loading.length'), render: (_, l) => number(l, 'length', 'loading.length') },
                { title: t('loading.width'), render: (_, l) => number(l, 'width', 'loading.width') },
                { title: t('loading.height'), render: (_, l) => number(l, 'height', 'loading.height') },
                { title: t('loading.weight'), render: (_, l) => number(l, 'weight', 'loading.weight') },
                { title: t('loading.layers'), render: (_, l) => <InputNumber aria-label={`${t('loading.layers')} ${l.name}`} min={1} max={99} precision={0} controls={false} placeholder={t('loading.noLimit')} value={l.layers} onChange={(v) => patch(l.id, { layers: v })} style={{ width: 76 }} /> },
                { title: t('loading.tip'), render: (_, l) => <Checkbox aria-label={`${t('loading.tip')} ${l.name}`} checked={l.tip} onChange={(e) => patch(l.id, { tip: e.target.checked })} /> },
                { width: 48, render: (_, l) => <Button type="text" icon={<DeleteOutlined />} aria-label={t('act.remove')} title={t('act.remove')} onClick={() => setLines((was) => was.filter((x) => x.id !== l.id))} /> },
              ]}
            />
            <Button className="no-print" icon={<PlusOutlined />} onClick={() => setLines((was) => [...was, empty()])} style={{ marginTop: 12 }}>
              {t('loading.add')}
            </Button>
          </section>
          {missing.length > 0 && <Alert type="warning" showIcon style={{ marginTop: 16 }} title={t('loading.missing', { n: missing.length })} />}
          {plan && (
            <>
              <div className="containers no-print" role="radiogroup" aria-label={t('f.containers')}>
                {plans.map((p) => {
                  const bad = Object.keys(p.rest).length > 0;
                  const end = p.loads.at(-1);
                  return (
                    <button key={p.size.key} type="button" role="radio" aria-checked={p === plan} disabled={p.loads.length === 0} onClick={() => setType(p.size.key)}>
                      <b>{bad ? p.size.key : `${p.loads.length} × ${p.size.key}`}</b>
                      <span>{bad ? t('loading.cannot') : p.smaller && p.loads.length > 1 ? t('loading.swap', { n: p.loads.length - 1, type: p.size.key, last: p.smaller }) : end && t('loading.full', { n: Math.max(...Object.values(filled(p.size, end))) })}</span>
                      {p.size.key === advised && <em className="code-chip kind-in">{t('loading.advised')}</em>}
                    </button>
                  );
                })}
              </div>
              {Object.keys(plan.rest).length > 0 && <Alert type="error" showIcon style={{ marginTop: 16 }} title={t('loading.rest', { names: lines.filter((l) => plan.rest[l.id]).map((l) => `${l.name || t('loading.goods')} ${plan.rest[l.id]}`).join(t('ui.comma')) })} />}
              {plan.loads.length > 0 && <Loads key={plan.size.key} size={plan.size} loads={plan.loads} lines={settled} />}
              <p className="muted plan-hint">{t('loading.hint')}</p>
            </>
          )}
        </>
      )}
    </>
  );
}

interface Group {
  load: Load;
  from: number;
  to: number;
}
/** 每个柜怎么装。装法一样的几个柜合在一起。屏幕上一次看一个,打印时全部印出来 */
function Loads({ size, loads, lines }: { size: ContainerSize; loads: Load[]; lines: Line[] }) {
  const { t } = useI18n();
  const groups = useMemo(() => {
    const list: Group[] = [];
    loads.forEach((load, i) => {
      const last = list.at(-1);
      if (last && JSON.stringify(last.load.blocks) === JSON.stringify(load.blocks)) last.to = i + 1;
      else list.push({ load, from: i + 1, to: i + 1 });
    });
    return list;
  }, [loads]);
  const [at, setAt] = useState(0);
  const current = Math.min(at, groups.length - 1);
  const label = (g: Group) => (g.from === g.to ? t('loading.nth', { n: g.from }) : t('loading.range', { from: g.from, to: g.to }));
  return (
    <section className="panel panel-pad loads-view">
      {groups.length > 1 && <Segmented className="no-print" value={current} onChange={(v) => setAt(Number(v))} options={groups.map((g, i) => ({ value: i, label: label(g) }))} />}
      {groups.map((g, i) => (
        <div key={g.from} className={i === current ? 'load-sheet' : 'load-sheet off'}>
          <h2 className="print-only">{`${size.key} ${label(g)}`}</h2>
          <LoadSheet size={size} load={g.load} lines={lines} />
        </div>
      ))}
    </section>
  );
}

function LoadSheet({ size, load, lines }: { size: ContainerSize; load: Load; lines: Line[] }) {
  const { t } = useI18n();
  const name = (key: string) => lines.find((l) => l.id === key)?.name || t('loading.goods');
  const color = (key: string) => colorOf(lines.findIndex((l) => l.id === key));
  const share = filled(size, load);
  return (
    <>
      <p className="num load-facts">
        <span>
          {t('f.cartons')} <b>{load.cartons}</b>
        </span>
        <span>
          {t('loading.volume')} <b>{`${cubic(load.volume)} m³`}</b> {`${share.volume}%`}
        </span>
        <span>
          {t('loading.gross')} <b>{`${Math.round(load.weight / 1000)} kg`}</b> {`${share.weight}%`}
        </span>
        <span>
          {t('loading.used')} <b>{t('loading.metres', { n: metres(load.length) })}</b> {t('loading.of', { n: metres(size.length) })}
        </span>
      </p>
      <Picture size={size} load={load} color={color} name={name} />
      <h2>{t('loading.steps')}</h2>
      <Table<Block>
        size="small"
        rowKey={(b) => `${b.x}|${b.y}|${b.z}`}
        pagination={false}
        dataSource={load.blocks}
        scroll={{ x: 'max-content' }}
        columns={[
          { title: '', width: 40, render: (_, __, i) => <span className="num muted">{i + 1}</span> },
          { title: t('loading.goods'), render: (_, b) => <span className="tags"><i className="sku" style={{ background: color(b.key) }} />{name(b.key)}</span> },
          { title: t('f.cartons'), align: 'right', render: (_, b) => <b className="num">{b.nx * b.ny * b.nz}</b> },
          { title: t('loading.how'), render: (_, b) => t('loading.block', { across: b.ny, up: b.nz, rows: b.nx }) },
          { title: t('loading.facing'), render: (_, b) => <span className="num">{`${b.box[0] / 10} × ${b.box[1] / 10} × ${b.box[2] / 10}`}</span> },
          { title: t('loading.where'), render: (_, b) => <span className="num">{[t('loading.span', { from: metres(b.x), to: metres(b.x + b.nx * b.box[0]) }), b.z > 0 ? t('loading.above', { n: metres(b.z) }) : t('loading.floor')].join(t('ui.comma'))}</span> },
        ]}
      />
    </>
  );
}

type Solid = [number, number, number, number, number, number];
/** 斜着看过去:往右是柜门,往左下是宽,往上是高 */
const place = (x: number, y: number, z: number) => `${(x * 0.94 - y * 0.44).toFixed(1)},${(x * 0.17 + y * 0.3 - z).toFixed(1)}`;
const polygon = (...points: [number, number, number][]) => points.map((p) => place(...p)).join(' ');
const faces = ([x, y, z, X, Y, Z]: Solid) => ({
  top: polygon([x, y, Z], [X, y, Z], [X, Y, Z], [x, Y, Z]),
  side: polygon([x, Y, z], [X, Y, z], [X, Y, Z], [x, Y, Z]),
  end: polygon([X, y, z], [X, Y, z], [X, Y, Z], [X, y, Z]),
});
const line = (a: [number, number, number], b: [number, number, number]) => `M${place(...a)}L${place(...b)}`;
/** 一块里面每个箱子的边线 */
function seams(b: Block, [x, y, z, X, Y, Z]: Solid) {
  const [l, w, h] = b.box;
  const steps = (n: number) => Array.from({ length: n - 1 }, (_, i) => i + 1);
  return [
    ...steps(b.nx).flatMap((i) => [line([x + i * l, y, Z], [x + i * l, Y, Z]), line([x + i * l, Y, z], [x + i * l, Y, Z])]),
    ...steps(b.ny).flatMap((i) => [line([x, y + i * w, Z], [X, y + i * w, Z]), line([X, y + i * w, z], [X, y + i * w, Z])]),
    ...steps(b.nz).flatMap((i) => [line([x, Y, z + i * h], [X, Y, z + i * h]), line([X, y, z + i * h], [X, Y, z + i * h])]),
  ].join('');
}
/** 先画后面的:里面的、远的、下面的 */
function backToFront(list: { b: Block; s: Solid }[]) {
  const done = new Set<number>();
  const order: number[] = [];
  const behind = (a: Solid, b: Solid) => a[3] <= b[0] || a[4] <= b[1] || a[5] <= b[2];
  const visit = (i: number) => {
    if (done.has(i)) return;
    done.add(i);
    list.forEach((o, j) => {
      if (j !== i && behind(o.s, list[i]!.s) && !behind(list[i]!.s, o.s)) visit(j);
    });
    order.push(i);
  };
  list.forEach((_, i) => visit(i));
  return order.map((i) => list[i]!);
}

function Picture({ size, load, color, name }: { size: ContainerSize; load: Load; color: (key: string) => string; name: (key: string) => string }) {
  const { t } = useI18n();
  const { length: L, width: W, height: H } = size;
  const blocks = useMemo(() => backToFront(load.blocks.map((b) => ({ b, s: [b.x, b.y, b.z, b.x + b.nx * b.box[0], b.y + b.ny * b.box[1], b.z + b.nz * b.box[2]] }))), [load]);
  const pad = 90;
  const [left, top] = [-W * 0.44 - pad, -H - pad];
  return (
    <svg className="load-picture" viewBox={`${left} ${top} ${L * 0.94 + W * 0.44 + pad * 2} ${L * 0.17 + W * 0.3 + H + pad * 2}`} role="img" aria-label={t('loading.picture', { type: size.key, n: load.cartons })}>
      <polygon className="wall" points={polygon([0, 0, 0], [L, 0, 0], [L, W, 0], [0, W, 0])} />
      <polygon className="wall" points={polygon([0, 0, 0], [L, 0, 0], [L, 0, H], [0, 0, H])} />
      <polygon className="wall" points={polygon([0, 0, 0], [0, W, 0], [0, W, H], [0, 0, H])} />
      {blocks.map(({ b, s }) => {
        const f = faces(s);
        return (
          <Tooltip key={`${b.x}|${b.y}|${b.z}`} title={`${name(b.key)} ${t('loading.block', { across: b.ny, up: b.nz, rows: b.nx })}`}>
            <g className="load-block" style={{ fill: color(b.key) }}>
              <polygon points={f.side} />
              <polygon points={f.end} />
              <polygon points={f.top} />
              <polygon className="dim" points={f.side} />
              <polygon className="dark" points={f.end} />
              <path d={seams(b, s)} />
            </g>
          </Tooltip>
        );
      })}
      <path className="frame" d={[line([0, W, H], [L, W, H]), line([L, 0, H], [L, W, H]), line([L, W, 0], [L, W, H]), line([L, 0, 0], [L, 0, H]), line([0, W, 0], [0, W, H]), line([0, W, 0], [L, W, 0]), line([L, 0, 0], [L, W, 0]), line([0, 0, H], [L, 0, H]), line([0, 0, H], [0, W, H])].join('')} />
      <text x={L * 0.94 - W * 0.2} y={L * 0.17 + W * 0.15 + 330} textAnchor="middle" fontSize={L / 45}>
        {t('loading.door')}
      </text>
    </svg>
  );
}
