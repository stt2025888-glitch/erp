import { useState } from 'react';
import { DeleteOutlined, PlusOutlined } from '@ant-design/icons';
import { Button, InputNumber, Select, Skeleton } from 'antd';
import { useQuery } from '@tanstack/react-query';
import { isZero, marginPercentOf, priceForMargin, priceSchema, type PriceTier } from '@erp/shared';
import { api, useCan, useLookups, type Row } from '../api';
import { FailureAlert, useAction } from '../forms';
import { useI18n } from '../i18n';
import { grouped } from '../ui';

interface Price {
  currencyCode: string;
  tiers: PriceTier[];
  version: number;
  updatedByName?: string;
  updatedAt?: string;
}

interface Cost {
  baseCurrencyCode: string;
  cost: string | null;
  rates: Record<string, string>;
}

/** 产品的标准售价:每种币种一张卡,可以按数量分几档 */
export function PriceList({ product }: { product: Row }) {
  const { t } = useI18n();
  const can = useCan();
  const canEdit = can('sales.price');
  const cost = useQuery({
    queryKey: ['product-prices', product.id, 'cost'],
    queryFn: () => api<Cost>('GET', `/product-prices/${product.id}/cost`),
    enabled: can('sales.margin'),
  }).data;
  const currencies = useLookups().data?.currencies ?? [];
  const [added, setAdded] = useState<string[]>([]);
  const list = useQuery({ queryKey: ['product-prices', product.id], queryFn: () => api<Price[]>('GET', `/product-prices/${product.id}`) });
  if (!list.data) return <Skeleton active />;
  const shown: Price[] = [
    ...list.data.filter((p) => p.tiers.length > 0 || added.includes(p.currencyCode)),
    ...added.filter((c) => !list.data.some((p) => p.currencyCode === c)).map((currencyCode) => ({ currencyCode, tiers: [], version: 0 })),
  ];
  const left = currencies.filter((c) => c.active && !shown.some((p) => p.currencyCode === c.code));
  return (
    <>
      <p className="muted">{t('price.intro')}</p>
      {shown.length === 0 && !canEdit && <p>{t('price.none')}</p>}
      {shown.map((p) => (
        <PriceCard key={`${p.currencyCode}-${p.version}`} price={p} product={product} canEdit={canEdit} cost={cost} />
      ))}
      {canEdit && left.length > 0 && (
        <Select
          style={{ width: 220 }}
          value={null}
          placeholder={t('price.addCurrency')}
          aria-label={t('price.addCurrency')}
          showSearch
          options={left.map((c) => ({ value: c.code, label: c.code }))}
          onChange={(code: string | null) => code && setAdded([...added, code])}
        />
      )}
    </>
  );
}

function PriceCard({ price, product, canEdit, cost }: { price: Price; product: Row; canEdit: boolean; cost?: Cost }) {
  const { t } = useI18n();
  const act = useAction();
  const [margin, setMargin] = useState<string | null>('30');
  const rate = cost?.rates[price.currencyCode];
  const known = cost?.cost && !isZero(cost.cost) && rate ? { cost: cost.cost, rate } : null;
  const marginOf = (unitPrice: string | null) => {
    if (!known || !unitPrice || !/^\d+(\.\d{1,6})?$/.test(unitPrice) || isZero(unitPrice)) return null;
    const percent = marginPercentOf({ ...known, unitPrice });
    return <small className={`num ${percent.startsWith('-') ? 'loss' : 'muted'}`}>{t('price.margin', { percent })}</small>;
  };
  const suggested = known && margin && /^\d{1,2}(\.\d{1,2})?$/.test(margin) ? priceForMargin({ ...known, marginPercent: margin }) : null;
  const [rows, setRows] = useState<{ minQuantity: string | null; unitPrice: string | null }[]>(
    price.tiers.length ? price.tiers : [{ minQuantity: '1', unitPrice: null }],
  );
  const filled = rows.filter((r) => r.minQuantity || r.unitPrice);
  const checked = priceSchema.safeParse({ tiers: filled });
  const changed = JSON.stringify(filled) !== JSON.stringify(price.tiers) && !(price.tiers.length === 0 && rows.every((r) => !r.unitPrice));
  const set = (i: number, value: object) => setRows(rows.map((r, n) => (n === i ? { ...r, ...value } : r)));
  const code = changed && !checked.success ? (checked.error.issues[0]?.message === 'duplicate' ? 'priceTiers' : null) : null;
  return (
    <section className="form-card price-card">
      <h2>{price.currencyCode}</h2>
      <FailureAlert code={code} />
      {canEdit ? (
        rows.map((r, i) => (
          <div className="price-row" key={i}>
            <InputNumber
              stringMode
              controls={false}
              prefix="≥"
              suffix={product.unitCode}
              aria-label={t('price.minQuantity')}
              placeholder={t('price.minQuantity')}
              value={r.minQuantity}
              onChange={(minQuantity) => set(i, { minQuantity })}
            />
            <InputNumber
              stringMode
              controls={false}
              suffix={price.currencyCode}
              aria-label={t('f.unitPrice')}
              placeholder={t('f.unitPrice')}
              value={r.unitPrice}
              onChange={(unitPrice) => set(i, { unitPrice })}
            />
            {marginOf(r.unitPrice)}
            <Button type="text" icon={<DeleteOutlined />} aria-label={t('act.remove')} title={t('act.remove')} onClick={() => setRows(rows.filter((_, n) => n !== i))} />
          </div>
        ))
      ) : (
        price.tiers.map((p) => (
          <div className="price-row num" key={p.minQuantity}>
            <span className="muted">{`≥ ${grouped(p.minQuantity)} ${product.unitCode}`}</span>
            <b>{`${grouped(p.unitPrice)} ${price.currencyCode}`}</b>
            {marginOf(p.unitPrice)}
          </div>
        ))
      )}
      {known && canEdit && (
        <div className="price-row">
          <span className="muted num">{t('price.cost', { cost: grouped(cost!.cost!), base: cost!.baseCurrencyCode })}</span>
          <InputNumber stringMode controls={false} prefix={t('price.want')} suffix="%" aria-label={t('price.want')} value={margin} onChange={setMargin} />
          {suggested && (
            <Button
              type="link"
              onClick={() => {
                const empty = rows.findIndex((r) => !r.unitPrice);
                if (empty >= 0) set(empty, { unitPrice: suggested });
                else setRows([...rows, { minQuantity: null, unitPrice: suggested }]);
              }}
            >
              {t('price.use', { price: grouped(suggested), currency: price.currencyCode })}
            </Button>
          )}
        </div>
      )}
      {cost && !known && canEdit && <p className="muted">{t(cost.cost && !isZero(cost.cost) ? 'price.noRate' : 'price.noCost')}</p>}
      <div className="price-foot">
        {canEdit && rows.length < 10 && (
          <Button icon={<PlusOutlined />} onClick={() => setRows([...rows, { minQuantity: null, unitPrice: null }])}>
            {t('price.addTier')}
          </Button>
        )}
        {price.updatedAt && <small className="muted">{t('price.updated', { name: price.updatedByName!, date: price.updatedAt.slice(0, 10) })}</small>}
        {canEdit && changed && (
          <Button
            type="primary"
            className="push"
            disabled={!checked.success}
            onClick={() => checked.success && act(() => api('PATCH', `/product-prices/${product.id}`, { currencyCode: price.currencyCode, version: price.version, tiers: checked.data.tiers }))}
          >
            {t('act.save')}
          </Button>
        )}
      </div>
    </section>
  );
}
