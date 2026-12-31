import { Fragment } from 'react';
import { Select } from 'antd';
import { Link } from 'react-router';
import type { Row } from '../api';
import { useI18n, type Key } from '../i18n';
import { ListPage } from '../ListPage';
import { grouped, TitleCell } from '../ui';
import { DateRange, Money } from './common';

/** 资金流水:收款、退款和付款按日期排在一起,和银行对账用 */
export function CashPage() {
  const { t } = useI18n();
  return (
    <ListPage
      exportAs="cash-flow"
      title={t('cash-flow')}
      name={t('cash.name')}
      emptyText={t('cash.empty')}
      url="/finance/cash"
      search={t('cash.search')}
      status={{ label: t('cash.all'), options: [{ value: 'IN', label: t('cash.IN') }, { value: 'OUT', label: t('cash.OUT') }] }}
      filters={(tools) => (
        <>
          <Select
            allowClear
            aria-label={t('f.bankAccount')}
            placeholder={t('f.bankAccount')}
            style={{ width: 220 }}
            popupMatchSelectWidth={false}
            value={tools.params.get('accountId')}
            onChange={(accountId?: string) => tools.change({ accountId: accountId ?? null })}
            options={[
              ...(tools.data?.accounts ?? []).map((a: Row) => ({ value: a.id, label: `${a.code} ${a.bankName}` })),
              { value: 'NONE', label: t('cash.noAccount') },
            ]}
          />
          <DateRange {...tools} />
        </>
      )}
      summary={(d) =>
        d.totals.map((x: Row) => (
          <span key={x.currencyCode}>
            {(['income', 'spent', 'net'] as const)
              // 只有收入或只有支出时,净额是同一个数,不重复写
              .filter((k) => x[k] !== '0' && (k !== 'net' || (x.income !== '0' && x.spent !== '0')))
              .map((k, i) => (
                <Fragment key={k}>
                  {i > 0 && ' · '}
                  {t(`cash.${k}`)} <b>{`${x[k].startsWith('-') ? '−' : ''}${grouped(x[k].replace('-', ''))}`}</b>{' '}
                </Fragment>
              ))}
            <b>{x.currencyCode}</b>
          </span>
        ))
      }
      columns={() => [
        { title: t('f.date'), width: 120, render: (_, r) => <span className="num nowrap">{r.date}</span> },
        { title: t('f.partner'), render: (_, r) => <TitleCell mark title={r.party} sub={t(`cash.kind.${r.kind}` as Key)} /> },
        {
          title: t('f.documentCode'),
          width: 150,
          render: (_, r) => <Link to={r.kind === 'PAYMENT' ? `/payments?open=${r.targetId}` : `/orders?open=${r.targetId}&tab=receipts`}>{r.code}</Link>,
        },
        { title: t('f.bankAccount'), render: (_, r) => (r.bank || r.reference) && <TitleCell title={r.bank || t('cash.noAccount')} sub={r.reference} /> },
        { title: t('cash.fee'), align: 'right', width: 120, render: (_, r) => <Money value={r.bankFee} /> },
        { title: t('cash.amount'), align: 'right', width: 170, render: (_, r) => <Money strong value={r.amount} currency={r.currencyCode} /> },
      ]}
    />
  );
}
