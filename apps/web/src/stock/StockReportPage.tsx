import { Select } from 'antd';
import dayjs from 'dayjs';
import { Link, Navigate, useSearchParams } from 'react-router';
import { PRODUCT_TYPES, STOCK_REPORT_PARTS } from '@erp/shared';
import { useCan, useLookups, useMe, type Row } from '../api';
import { DateRange } from '../finance/common';
import { whole } from '../finance/OverviewPage';
import { localName, useI18n } from '../i18n';
import { ListPage } from '../ListPage';
import { ProductMark, TitleCell } from '../ui';
import { Quantity } from './common';

const COLUMNS = ['opening', ...STOCK_REPORT_PARTS, 'closing'] as const;

/** 收发存:一段时间的期初、收进、发出和期末。看得到成本的人每一栏下面还有金额 */
export function StockReportPage() {
  const { t, locale } = useI18n();
  const [params] = useSearchParams();
  const base = useMe().data!.company.baseCurrencyCode;
  const canCost = useCan()('stock.cost');
  const warehouses = (useLookups().data?.warehouses ?? []).filter((w) => w.active);
  // 一定要有一段时间。没有就看这个月
  if (!params.get('from') || !params.get('to')) {
    const next = new URLSearchParams(params);
    if (!next.get('from')) next.set('from', dayjs(next.get('to') ?? undefined).startOf('month').format('YYYY-MM-DD'));
    if (!next.get('to')) next.set('to', dayjs(next.get('from')).endOf('month').format('YYYY-MM-DD'));
    return <Navigate replace to={`/stock-report?${next}`} />;
  }
  const showCost = canCost && !params.get('warehouseId');
  return (
    <ListPage
      exportAs="stock-report"
      title={t('stock-report')}
      name={t('stock')}
      emptyText={t('flow.empty')}
      url="/stock/report"
      search={t('ui.searchProduct')}
      tools={() => <span className="muted hide-small">{t(params.get('warehouseId') ? 'flow.byWarehouse' : 'flow.note')}</span>}
      filters={(tools) => (
        <>
          <DateRange {...tools} />
          <Select allowClear aria-label={t('f.warehouseId')} placeholder={t('f.warehouseId')} style={{ minWidth: 140 }} value={params.get('warehouseId')} onChange={(warehouseId?: string) => tools.change({ warehouseId: warehouseId ?? null })} options={warehouses.map((w) => ({ value: w.id, label: `${w.code} ${localName(locale, w)}` }))} />
          <Select allowClear aria-label={t('f.type')} placeholder={t('f.type')} style={{ minWidth: 120 }} value={params.get('type')} onChange={(type?: string) => tools.change({ type: type ?? null })} options={PRODUCT_TYPES.map((p) => ({ value: p, label: t(`type.${p}`) }))} />
          <Select aria-label={t('stock-report')} style={{ minWidth: 170 }} value={params.get('show') ?? 'all'} onChange={(show) => tools.change({ show: show === 'all' ? null : show })} options={(['all', 'moved'] as const).map((s) => ({ value: s, label: t(`flow.show.${s}`) }))} />
        </>
      )}
      summary={(data) =>
        data.amounts &&
        data.total > 0 && (
          <>
            <span>{t('age.values', { base })}</span>
            {COLUMNS.filter((c) => c === 'opening' || c === 'closing' || data.amounts[c] !== '0').map((c) => (
              <span key={c}>
                {t(`flow.${c}`)} <b>{whole(data.amounts[c])}</b>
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
        ...COLUMNS.map((c) => ({
          title: t(`flow.${c}`),
          align: 'right' as const,
          render: (_: unknown, r: Row) => {
            const [quantity, amount] = [r.quantities[c], r.amounts?.[c] ?? '0'];
            if (quantity === '0' && amount === '0') return <span className="muted">–</span>;
            return (
              <>
                <Quantity value={quantity} unit={c === 'closing' ? r.unitCode : undefined} strong={c === 'closing'} />
                {showCost && <small className="block muted num nowrap">{whole(amount)}</small>}
              </>
            );
          },
        })),
      ]}
    />
  );
}
