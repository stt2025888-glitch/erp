import { useState } from 'react';
import { HistoryOutlined } from '@ant-design/icons';
import { Button, Modal, Result, Skeleton, Table } from 'antd';
import { useQuery } from '@tanstack/react-query';
import { Link } from 'react-router';
import { api, type Row } from '../api';
import { errorText, localName, useI18n } from '../i18n';
import { Quantity } from '../stock/common';
import { grouped, TitleCell } from '../ui';

const WIDTH = 640;
const HEIGHT = 180;
const PAD = { left: 56, right: 24, top: 22, bottom: 26 };

/** 买价走势,折成本位币才能比。实心是买过的,空心是报过的。Number() 只用来画图 */
function PriceChart({ items, base }: { items: Row[]; base: string }) {
  const { t } = useI18n();
  const points = [...items].reverse().map((r) => ({ ...r, at: Date.parse(r.date), value: Number(r.price) })) as (Row & { at: number; value: number })[];
  if (new Set(points.map((p) => p.date)).size < 2) return null;
  const [from, to] = [points[0]!.at, points.at(-1)!.at];
  const values = points.map((p) => p.value);
  const [low, high] = [Math.min(...values), Math.max(...values)];
  // 上下留一点,价格没变时线画在中间
  const room = (high - low || high || 1) * 0.15;
  const [bottom, top] = [Math.max(0, low - room), high + room];
  const x = (at: number) => PAD.left + ((at - from) / (to - from)) * (WIDTH - PAD.left - PAD.right);
  const y = (v: number) => HEIGHT - PAD.bottom - ((v - bottom) / (top - bottom)) * (HEIGHT - PAD.top - PAD.bottom);
  const bought = points.filter((p) => p.kind === 'ORDER');
  const last = bought.at(-1);
  const ticks = low === high ? [low] : [low, high];
  return (
    <svg className="price-chart" viewBox={`0 0 ${WIDTH} ${HEIGHT}`} role="img" aria-label={t('prices.chart')}>
      {ticks.map((v) => (
        <g key={v}>
          <line className="grid" x1={PAD.left} x2={WIDTH - PAD.right} y1={y(v)} y2={y(v)} />
          <text x={PAD.left - 8} y={y(v) + 4} textAnchor="end">
            {grouped(points.find((p) => p.value === v)!.price)}
          </text>
        </g>
      ))}
      <text x={x(from)} y={HEIGHT - 6}>{points[0]!.date}</text>
      <text x={x(to)} y={HEIGHT - 6} textAnchor="end">{points.at(-1)!.date}</text>
      <polyline points={bought.map((p) => `${x(p.at)},${y(p.value)}`).join(' ')} />
      {points.map((p, i) => (
        <g key={i} className={p.kind === 'QUOTE' ? 'quote' : undefined}>
          <circle cx={x(p.at)} cy={y(p.value)} r={4.5} />
          <circle className="hit" cx={x(p.at)} cy={y(p.value)} r={14}>
            <title>{`${p.date} ${p.supplierName}\n${grouped(p.price)} ${base}（${t(`prices.${p.kind as 'ORDER' | 'QUOTE'}`)} ${p.code}）`}</title>
          </circle>
        </g>
      ))}
      {last && (
        <text className="strong" x={Math.min(x(last.at), WIDTH - PAD.right)} y={y(last.value) - 10} textAnchor="end">
          {grouped(last.price)}
        </text>
      )}
    </svg>
  );
}

/** 一个产品买过和报过的价格。放在产品资料和采购单里 */
export function PriceHistory({ productId, compact }: { productId: string; compact?: boolean }) {
  const { t } = useI18n();
  const found = useQuery({ queryKey: ['purchase', 'prices', productId], queryFn: () => api('GET', `/purchase/prices/${productId}`) });
  if (found.error) return <Result status="warning" title={errorText(t, found.error.message)} />;
  const data = found.data;
  if (!data) return <Skeleton active />;
  const items = data.items as Row[];
  const content = (
    <>
      <PriceChart items={items} base={data.baseCurrencyCode} />
      <Table<Row>
        className="read-table"
        size="small"
        rowKey={(r) => `${r.kind}${r.id}${r.supplierId}${r.unitPrice}${r.quantity}`}
        pagination={{ pageSize: 8, hideOnSinglePage: true, showSizeChanger: false }}
        dataSource={items}
        scroll={{ x: 'max-content' }}
        locale={{ emptyText: t('prices.empty') }}
        columns={[
          { title: t('f.date'), render: (_, r) => <span className="num nowrap">{r.date}</span> },
          {
            title: t('f.supplier'),
            render: (_, r) => (
              <Link to={r.kind === 'ORDER' ? `/purchase-orders?open=${r.id}` : `/price-requests?open=${r.id}`}>
                <TitleCell title={r.supplierName} sub={`${r.code} · ${t(`prices.${r.kind as 'ORDER' | 'QUOTE'}`)}`} />
              </Link>
            ),
          },
          { title: t('f.salesQuantity'), align: 'right', render: (_, r) => <Quantity value={r.quantity} unit={data.unitCode} /> },
          { title: t('f.unitPrice'), align: 'right', render: (_, r) => <span className="num nowrap">{`${grouped(r.unitPrice)} ${r.currencyCode}`}</span> },
          { title: `${t('prices.inBase')} (${data.baseCurrencyCode})`, align: 'right', render: (_, r) => <b className="num">{grouped(r.price)}</b> },
        ]}
      />
    </>
  );
  return compact ? content : <section className="form-card">{content}</section>;
}

/** 看历史价格的小按钮 */
export function PriceHistoryButton({ product }: { product: { id: string; code: string; nameZh: string; nameEn: string } }) {
  const { t, locale } = useI18n();
  const [open, setOpen] = useState(false);
  return (
    <>
      <Button type="text" size="small" icon={<HistoryOutlined />} aria-label={`${product.code} ${t('prices.title')}`} title={t('prices.title')} onClick={() => setOpen(true)} />
      {open && (
        <Modal open width={760} footer={null} title={`${t('prices.title')} ${product.code} ${localName(locale, product)}`} onCancel={() => setOpen(false)}>
          <PriceHistory productId={product.id} compact />
        </Modal>
      )}
    </>
  );
}
