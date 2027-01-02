import { Link } from 'react-router';
import { useMe } from '../api';
import { useI18n } from '../i18n';
import { ListPage } from '../ListPage';
import { CustomerSelect } from '../sales/common';
import { TitleCell } from '../ui';
import { signed } from '../stock/common';
import { DateRange, Money } from './common';

/** 订单利润:只算已经出货的部分,全部折成本位币 */
export function ProfitPage() {
  const { t } = useI18n();
  const base = useMe().data!.company.baseCurrencyCode;
  return (
    <ListPage
      exportAs="order-profit"
      title={t('order-profit')}
      name={t('profit.name')}
      emptyText={t('profit.empty')}
      url="/finance/order-profit"
      search={t('profit.search')}
      tools={() => <span className="muted">{t('profit.hint', { base })}</span>}
      status={{ label: t('ui.all'), options: [{ value: 'LOSS', label: t('profit.loss') }] }}
      filters={(tools) => (
        <>
          <CustomerSelect
            kind="orders"
            allowClear
            aria-label={t('f.customer')}
            placeholder={t('f.customer')}
            style={{ width: 220 }}
            value={tools.params.get('customerId')}
            onChange={(customerId) => tools.change({ customerId })}
          />
          <DateRange {...tools} />
        </>
      )}
      summary={({ totals: x }) => (
        <>
          <span>{t('profit.revenue')} <b><Money value={x.revenue} /></b></span>
          <span>{t('profit.cost')} <b><Money value={x.cost} /></b></span>
          <span>{t('profit.expense')} <b><Money value={x.expense} /></b></span>
          {x.exchange !== '0' && <span>{t('profit.exchange')} <b className="num">{signed(x.exchange)}</b></span>}
          <span>
            {t('profit.profit')} <b><Money value={x.profit} /></b>
            {x.percent !== null && ` (${x.percent}%)`}
          </span>
        </>
      )}
      columns={() => [
        {
          title: t('f.customer'),
          render: (_, r) => (
            <Link to={`/orders?open=${r.id}`}>
              <TitleCell mark title={r.customerName} sub={`${r.code} · ${r.date}`} />
            </Link>
          ),
        },
        { title: t('f.owner'), dataIndex: 'ownerName', width: 110 },
        { title: t('profit.orderTotal'), align: 'right', render: (_, r) => <Money value={r.total} currency={r.currencyCode} /> },
        { title: t('profit.revenue'), align: 'right', render: (_, r) => <Money value={r.revenue} /> },
        { title: t('profit.cost'), align: 'right', render: (_, r) => <Money value={r.cost} /> },
        { title: t('profit.expense'), align: 'right', render: (_, r) => <Money value={r.expense} /> },
        { title: t('profit.exchange'), align: 'right', render: (_, r) => (r.exchange === '0' ? <span className="muted">–</span> : <span className="num nowrap">{signed(r.exchange)}</span>) },
        { title: t('profit.profit'), align: 'right', render: (_, r) => <Money strong value={r.profit} /> },
        { title: t('profit.percent'), width: 100, align: 'right', render: (_, r) => r.percent !== null && <span className="num">{r.percent}%</span> },
      ]}
    />
  );
}
