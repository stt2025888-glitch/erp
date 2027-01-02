import { useEffect, useState } from 'react';
import { PrinterOutlined } from '@ant-design/icons';
import { Alert, Button, Checkbox, Input, Result, Select, Spin } from 'antd';
import { keepPreviousData, useQuery } from '@tanstack/react-query';
import { useSearchParams } from 'react-router';
import type { PriceTier } from '@erp/shared';
import { api, useLookups, type Row } from '../api';
import { errorText, localName, useI18n } from '../i18n';
import { grouped } from '../ui';
import { englishDate, localToday, SheetHead } from './common';

/** 给客户看的英文产品目录,A4 纸,一行两个。可以选币种、去掉不想给的产品 */
export function CatalogPrint() {
  const { t, locale } = useI18n();
  const [params, setParams] = useSearchParams();
  const q = params.get('q') ?? '';
  const categoryId = params.get('categoryId') ?? '';
  const categories = (useLookups().data?.productCategories ?? []).filter((c) => c.active || c.id === categoryId);
  const currency = params.get('currency') ?? '';
  const customerId = params.get('customerId') ?? '';
  const only = params.get('only') ?? '';
  const [search, setSearch] = useState(q);
  const [hidden, setHidden] = useState<string[]>([]);
  const currencies = useLookups().data?.currencies ?? [];
  const catalog = useQuery({
    queryKey: ['product-prices', 'catalog', q, currency, categoryId, customerId, only],
    queryFn: () =>
      api<{ seller: Record<string, string>; customer: string | null; items: Row[]; total: number }>('GET', `/product-prices/catalog?${new URLSearchParams({ q, ...(currency && { currencyCode: currency }), ...(categoryId && { categoryId }), ...(customerId && { customerId, today: localToday() }), ...(only && { only }) })}`),
    placeholderData: keepPreviousData,
  });
  const data = catalog.data;
  useEffect(() => {
    document.title = data?.customer ? `Price list ${data.customer} ${localToday()}` : `Product catalogue ${localToday()}`; // 存成 PDF 时的文件名
  }, [data?.customer]);
  const set = (values: Record<string, string>) =>
    setParams((previous) => {
      const next = new URLSearchParams(previous);
      for (const [k, v] of Object.entries(values)) v ? next.set(k, v) : next.delete(k);
      return next;
    });

  if (catalog.error) return <Result status="warning" title={errorText(t, catalog.error.message)} />;
  if (!data) return <Spin size="large" style={{ margin: '20vh auto', display: 'block' }} />;
  const shown = data.items.filter((p) => !hidden.includes(p.id));
  const noName = shown.filter((p) => !p.nameEn).map((p) => p.code);
  const noPrice = currency ? shown.filter((p) => p.tiers.length === 0).map((p) => p.code) : [];
  return (
    <div className="print-page">
      <div className="print-tools">
        <Button type="primary" icon={<PrinterOutlined />} disabled={shown.length === 0} onClick={() => window.print()}>
          {t('sales.print')}
        </Button>
        <Input.Search
          allowClear
          style={{ width: 220 }}
          placeholder={t('ui.searchIn')}
          aria-label={t('ui.search')}
          value={search}
          onChange={(e) => setSearch(e.target.value)}
          onSearch={(v) => set({ q: v.trim() })}
        />
        {categories.length > 0 && (
          <Select
            style={{ width: 170 }}
            aria-label={t('f.categoryId')}
            value={categoryId}
            onChange={(v) => set({ categoryId: v })}
            options={[{ value: '', label: t('category.all') }, ...categories.map((c) => ({ value: c.id, label: localName(locale, c) }))]}
          />
        )}
        <Select
          style={{ width: 170 }}
          aria-label={t('catalog.price')}
          value={currency}
          onChange={(v) => set({ currency: v })}
          options={[{ value: '', label: t('catalog.noPrice') }, ...currencies.filter((c) => c.active).map((c) => ({ value: c.code, label: t('catalog.inCurrency', { currency: c.code }) }))]}
        />
        {data.customer && (
          <Checkbox checked={Boolean(only)} onChange={(e) => set({ only: e.target.checked ? 'agreed' : '' })}>
            {t('catalog.onlyAgreed')}
          </Checkbox>
        )}
        <span className="muted">{t('catalog.hint', { n: shown.length })}</span>
        {data.total > data.items.length && <Alert type="warning" showIcon title={t('catalog.more', { n: data.items.length, total: data.total })} />}
        {noName.length > 0 && <Alert type="warning" showIcon title={t('catalog.missingName', { names: noName.slice(0, 10).join('、') })} />}
        {noPrice.length > 0 && <Alert type="info" showIcon title={t('catalog.missingPrice', { names: noPrice.slice(0, 10).join('、') })} />}
      </div>
      <article className="sheet" lang="en">
        <SheetHead seller={data.seller} />
        <h2>{data.customer ? 'PRICE LIST' : 'PRODUCT CATALOGUE'}</h2>
        {data.customer && <p style={{ textAlign: 'center', marginBottom: 16 }}>{`Prepared for ${data.customer}`}</p>}
        <div className="catalog">
          {data.items.map((p) => (
            <section key={p.id} className={hidden.includes(p.id) ? 'keep off' : 'keep'}>
              <Checkbox
                className="catalog-pick"
                aria-label={t('catalog.pick', { name: p.code })}
                checked={!hidden.includes(p.id)}
                onChange={(e) => setHidden(e.target.checked ? hidden.filter((x) => x !== p.id) : [...hidden, p.id])}
              />
              <div className="catalog-photo">{p.imageId && <img src={`/api/product-images/${p.imageId}`} alt="" />}</div>
              <b>{p.nameEn || p.nameZh}</b>
              <p className="muted">{[p.code, p.specEn || p.spec].filter(Boolean).join(' · ')}</p>
              {p.minOrder && <p className="muted">{`MOQ ${grouped(p.minOrder)} ${p.unitCode}`}</p>}
              {p.qtyPerCarton && (
                <p className="muted">
                  {[`${grouped(p.qtyPerCarton)} ${p.unitCode}/carton`, p.cartonVolume && `${p.cartonVolume} CBM`, p.cartonGrossWeight && `G.W. ${p.cartonGrossWeight} kg`].filter(Boolean).join(' · ')}
                </p>
              )}
              {currency &&
                (p.tiers.length ? (
                  <dl>
                    {(p.tiers as PriceTier[]).map((x) => (
                      <div key={x.minQuantity}>
                        <dt>{`${grouped(x.minQuantity)}+ ${p.unitCode}`}</dt>
                        <dd>
                          <b>{`${currency} ${grouped(x.unitPrice)}`}</b>
                        </dd>
                      </div>
                    ))}
                    {p.validTo && <div className="muted">{`Valid until ${englishDate(p.validTo)}`}</div>}
                  </dl>
                ) : (
                  <p>Price on request</p>
                ))}
            </section>
          ))}
        </div>
        <p className="keep" style={{ marginTop: 16 }}>
          {englishDate(localToday())}
          {currency && shown.some((p) => !p.agreed) && '. Prices are for reference only and subject to our final confirmation.'}
        </p>
      </article>
    </div>
  );
}
