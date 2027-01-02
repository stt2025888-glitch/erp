import { useRef, useState } from 'react';
import { CheckCircleFilled, CloseCircleFilled, ScanOutlined } from '@ant-design/icons';
import { Input } from 'antd';
import { useQueryClient } from '@tanstack/react-query';
import { api, type Row } from '../api';
import { errorText, localName, useI18n } from '../i18n';
import { groupBalances, type Balance, type LocationOption, type StockProduct } from './common';

export interface ProductHit {
  kind: 'PRODUCT';
  product: StockProduct;
  batchNo: string;
  serialNo: string;
}
export interface PlaceHit {
  kind: 'LOCATION';
  location: LocationOption;
}
export type Hit = ProductHit | PlaceHit;

/** 扫错时响一声:仓库的人看着货,不一定看着屏幕 */
function beep() {
  try {
    const audio = new AudioContext();
    const tone = audio.createOscillator();
    tone.frequency.value = 220;
    tone.connect(audio.destination);
    tone.start();
    tone.stop(audio.currentTime + 0.25);
    tone.onended = () => void audio.close();
  } catch {
    // 没有声音也能用
  }
}

/**
 * 扫码框。扫码枪就像键盘:打出内容再按回车,手工输入编号也一样。
 * 连着扫的一个一个处理。onScan 返回错误代码,或者空的表示好了。
 */
export function ScanBar({ onScan, hint }: { onScan: (hit: Hit) => Promise<string | null> | string | null; hint?: string }) {
  const { t, locale } = useI18n();
  const [text, setText] = useState('');
  const [last, setLast] = useState<{ ok: boolean; text: string } | null>(null);
  const handler = useRef(onScan);
  handler.current = onScan;
  const queue = useRef(Promise.resolve());
  const describe = (hit: Hit) =>
    hit.kind === 'LOCATION' ? `${hit.location.warehouse.code} / ${hit.location.code}` : [localName(locale, hit.product), hit.product.code, hit.batchNo, hit.serialNo].filter(Boolean).join(' · ');
  const run = (code: string) => {
    queue.current = queue.current.then(async () => {
      let name = code;
      let error: string | null;
      try {
        const hit = await api<Hit>('GET', `/stock/scan?${new URLSearchParams({ code })}`);
        name = describe(hit);
        error = await handler.current(hit);
        // 让表单先更新,下一个码才看得到这一次的结果
        await new Promise((done) => setTimeout(done, 0));
      } catch (e) {
        error = (e as Error).message;
      }
      if (error) beep();
      setLast({ ok: !error, text: error ? t('scan.failed', { name, reason: errorText(t, error) }) : name });
    });
  };
  return (
    <div className="scan-bar">
      <Input
        aria-label={t('scan.label')}
        prefix={<ScanOutlined />}
        placeholder={t('scan.placeholder')}
        value={text}
        autoComplete="off"
        autoFocus
        onChange={(e) => setText(e.target.value)}
        onKeyDown={(e) => {
          if (e.key !== 'Enter') return;
          // 不要把整张表单交出去
          e.preventDefault();
          if (text.trim()) run(text.trim());
          setText('');
        }}
      />
      <span role="status" className={last ? (last.ok ? 'scan-ok' : 'scan-bad') : 'muted'}>
        {last ? (
          <>
            {last.ok ? <CheckCircleFilled /> : <CloseCircleFilled />} {last.text}
          </>
        ) : (
          hint
        )}
      </span>
    </div>
  );
}

/** 行号。扫码核对过的打勾 */
export function ScannedIndex({ n, scanned }: { n: number; scanned?: boolean }) {
  const { t } = useI18n();
  return <span className={`num index ${scanned ? 'scan-ok' : 'muted'}`}>{scanned ? <CheckCircleFilled aria-label={t('scan.done')} /> : n}</span>;
}

/** 某种产品现在放在哪些仓位、哪些批次 */
export function useStockOf() {
  const client = useQueryClient();
  return async (productId: string, usableOnly?: boolean) => {
    const query = { productId, place: 'own' };
    const rows = await client.fetchQuery({ queryKey: ['stock', 'balances', query], queryFn: () => api<Balance[]>('GET', `/stock/balances?${new URLSearchParams(query)}`) });
    return groupBalances(rows.filter((b) => !usableOnly || b.status === 'PASSED'));
  };
}
type Place = { locationId: string; batchNo: string; serials: string[] };
type Result = { rows: Row[]; at: number } | { error: string };
const replace = (rows: Row[], at: number, row: Row) => rows.map((r, i) => (i === at ? { ...row, scanned: true } : r));

/**
 * 按单拣货时扫一件:核对这行要不要这种产品,有批次或序列号的顺便选好仓位和批次。
 * mine 是这种产品的行;extra 是分开拿时新加的一行。
 */
export function pickInto(rows: Row[], mine: (r: Row) => boolean, hit: ProductHit, stock: Place[], extra: Row): Result {
  const own = rows.flatMap((r, i) => (mine(r) ? [i] : []));
  if (own.length === 0) return { error: 'scanNotHere' };
  if (!hit.batchNo && !hit.serialNo) {
    const at = own.find((i) => !rows[i]!.scanned) ?? own[0]!;
    return { rows: replace(rows, at, rows[at]!), at };
  }
  const found = stock.filter((g) => (!hit.batchNo || g.batchNo === hit.batchNo) && (!hit.serialNo || g.serials.includes(hit.serialNo)));
  if (found.length === 0) return { error: 'scanNoStock' };
  if (hit.serialNo && own.some((i) => rows[i]!.serials?.includes(hit.serialNo))) return { error: 'scanTwice' };
  const fits = (r: Row) => found.find((g) => g.locationId === r.locationId && g.batchNo === (r.batchNo ?? ''));
  const same = own.find((i) => rows[i]!.scanned && fits(rows[i]!)) ?? own.find((i) => !rows[i]!.scanned && !rows[i]!.serials?.length);
  const at = same ?? own.at(-1)! + 1;
  const list = same === undefined ? [...rows.slice(0, at), extra, ...rows.slice(at)] : rows;
  const row = list[at]!;
  const place = fits(row) ?? found.find((g) => g.locationId === row.locationId) ?? found[0]!;
  return {
    rows: replace(list, at, { ...row, locationId: place.locationId, batchNo: place.batchNo, ...(hit.serialNo && { serials: [...(row.serials ?? []), hit.serialNo] }) }),
    at,
  };
}

/** 改从另一个仓位拿。那里要有同一个批次和选好的序列号 */
export function moveTo(row: Row, stock: Place[], locationId: string): Row | null {
  const found = stock.find((g) => g.locationId === locationId && (!row.batchNo || g.batchNo === row.batchNo) && (row.serials ?? []).every((s: string) => g.serials.includes(s)));
  return found ? { ...row, locationId, batchNo: found.batchNo } : null;
}

/** 收货时扫一件:找到单上的那一行,填好供应商的批次号或序列号。第二个批次另起一行 */
export function receiveInto(rows: Row[], mine: (r: Row) => boolean, hit: ProductHit): Result {
  const own = rows.flatMap((r, i) => (mine(r) ? [i] : []));
  if (own.length === 0) return { error: 'scanNotHere' };
  if (hit.serialNo && own.some((i) => rows[i]!.serials?.includes(hit.serialNo))) return { error: 'scanTwice' };
  const fits = own.find((i) => !hit.batchNo || !rows[i]!.batchNo || rows[i]!.batchNo === hit.batchNo);
  const at = fits ?? own.at(-1)! + 1;
  const { lineId, locationId } = rows[own[0]!]!;
  const list = fits === undefined ? [...rows.slice(0, at), { lineId, locationId }, ...rows.slice(at)] : rows;
  const row = list[at]!;
  return { rows: replace(list, at, { ...row, ...(hit.batchNo && { batchNo: hit.batchNo }), ...(hit.serialNo && { serials: [...(row.serials ?? []), hit.serialNo] }) }), at };
}

/** 一件一件扫进来:同一种(同仓位同批次)的加 1,没有的新加一行。stock 只有出库和移仓才有 */
export function addInto(rows: Row[], hit: ProductHit, stock: Place[] | null): Result {
  const { product: p } = hit;
  if (hit.serialNo && rows.some((r) => r.productId === p.id && r.serials?.includes(hit.serialNo))) return { error: 'scanTwice' };
  const found = stock?.filter((g) => (!hit.batchNo || g.batchNo === hit.batchNo) && (!hit.serialNo || g.serials.includes(hit.serialNo)));
  if (found?.length === 0) return { error: 'scanNoStock' };
  const tracked = p.trackBatch || p.trackSerial;
  // 只扫到编号、但要选批次或序列号的,让人自己选
  const exact = !tracked || hit.serialNo !== '' || (hit.batchNo !== '' && !p.trackSerial);
  const same = rows.findIndex((r) => r.productId === p.id && (!tracked || (exact && (hit.batchNo === '' || r.batchNo === hit.batchNo) && (!found || !r.locationId || found.some((g) => g.locationId === r.locationId && g.batchNo === (r.batchNo ?? ''))))));
  const blank = rows.findIndex((r) => !r?.productId);
  const at = same >= 0 ? same : blank >= 0 ? blank : rows.length;
  const list = at === rows.length ? [...rows, {}] : rows;
  const row: Row = list[at] ?? {};
  const place = found && exact ? (found.find((g) => g.locationId === row.locationId) ?? found[0]!) : null;
  return {
    rows: replace(list, at, {
      ...row,
      productId: p.id,
      ...(place && { locationId: place.locationId }),
      ...((place || hit.batchNo) && { batchNo: hit.batchNo || place?.batchNo }),
      ...(p.trackSerial ? hit.serialNo && { serials: [...(row.serials ?? []), hit.serialNo] } : exact && { quantity: plusOne(row.quantity) }),
    }),
    at,
  };
}
/** 数量加 1,不经过浮点数 */
export const plusOne = (v?: string | null) => {
  const [whole, fraction] = (v || '0').split('.');
  return `${BigInt(whole || '0') + 1n}${fraction ? `.${fraction}` : ''}`;
};
