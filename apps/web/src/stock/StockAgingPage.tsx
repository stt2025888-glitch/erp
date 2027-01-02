import { Select } from 'antd';
import { Link } from 'react-router';
import { PRODUCT_TYPES } from '@erp/shared';
import { useCan, useMe, type Row } from '../api';
import { whole } from '../finance/OverviewPage';
import { localName, useI18n, type Key } from '../i18n';
import { ListPage } from '../ListPage';
import { grouped, ProductMark, TitleCell } from '../ui';
import { Quantity } from './common';

const PARTS = [0, 1, 2, 3, 4] as const;

/** 库龄:每个产品的货放了多久,按最近的用量还够用几天 */
export function StockAgingPage() {
  const { t, locale } = useI18n();
  const base = useMe().data!.company.baseCurrencyCode;
  const showCost = useCan()('stock.cost');
  return (
    <ListPage
      exportAs="stock-aging"
      title={t('stock-aging')}
      name={t('stock')}
      emptyText={t('age.empty')}
      url="/stock/aging"
      search={t('ui.searchProduct')}
      tools={() => <span className="muted hide-small">{t('age.note')}</span>}
      filters={({ params, change }) => (
        <>
          <Select allowClear aria-label={t('f.type')} placeholder={t('f.type')} style={{ minWidth: 130 }} value={params.get('type')} onChange={(type?: string) => change({ type: type ?? null })} options={PRODUCT_TYPES.map((p) => ({ value: p, label: t(`type.${p}`) }))} />
          <Select aria-label={t('stock-aging')} style={{ minWidth: 190 }} value={params.get('show') ?? 'all'} onChange={(show) => change({ show: show === 'all' ? null : show })} options={(['all', 'slow', 'old'] as const).map((s) => ({ value: s, label: t(`age.show.${s}`) }))} />
        </>
      )}
      summary={(data) =>
        showCost &&
        data.total > 0 && (
          <>
            <span>{t('age.values', { base })}</span>
            {PARTS.map((i) => (
              <span key={i} className={i > 2 && data.values[i] !== '0' ? 'bad' : undefined}>
                {t(`age.part.${i}`)} <b>{whole(data.values[i])}</b>
              </span>
            ))}
          </>
        )
      }
      columns={() => [
        {
          title: t('f.product'),
          render: (_, r) => (
            <Link to={`/stock?open=${r.id}`}>
              <TitleCell mark={<ProductMark type={r.type} />} title={localName(locale, r as { nameZh: string; nameEn: string })} sub={[r.code, r.spec].filter(Boolean).join(' · ')} />
            </Link>
          ),
        },
        { title: t('age.quantity'), align: 'right', render: (_, r) => <Quantity value={r.quantity} unit={r.unitCode} strong /> },
        ...PARTS.map((i) => ({
          title: t(`age.part.${i}` as Key),
          align: 'right' as const,
          render: (_: unknown, r: Row) => (r.parts[i] === '0' ? <span className="muted">–</span> : <span className={i > 2 ? 'negative' : undefined}><Quantity value={r.parts[i]} /></span>),
        })),
        {
          title: t('age.lastOut'),
          render: (_, r) => (
            <>
              <span className="num nowrap">{r.lastOut ?? <span className="muted">{t('age.never')}</span>}</span>
              {r.used !== '0' && (
                <small className="block muted nowrap">
                  {t('age.used')} <span className="num">{grouped(r.used)}</span>
                </small>
              )}
            </>
          ),
        },
        { title: t('age.enough'), align: 'right', render: (_, r) => (r.enough === null ? <span className="muted">–</span> : <span className={`num nowrap${r.enough > 365 ? ' negative' : ''}`}>{t('age.days', { n: grouped(String(r.enough)) })}</span>) },
        ...(showCost ? [{ title: `${t('stock.value')} (${base})`, align: 'right' as const, render: (_: unknown, r: Row) => <span className="num">{whole(r.value)}</span> }] : []),
      ]}
    />
  );
}
