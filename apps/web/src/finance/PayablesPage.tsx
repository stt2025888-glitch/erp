import { useState } from 'react';
import { ClockCircleOutlined, FileTextOutlined } from '@ant-design/icons';
import { Button, Checkbox } from 'antd';
import { Link, useNavigate } from 'react-router';
import { PAYABLE_FILTERS } from '@erp/shared';
import { useCan, type Row } from '../api';
import { useI18n } from '../i18n';
import { ListPage } from '../ListPage';
import { SupplierSelect } from '../purchase/common';
import { grouped, TitleCell } from '../ui';
import { expenseNote, Money } from './common';
import { PaymentForm } from './PaymentForm';

/** 应付:采购单按收到的货算,费用按全额算。勾选同一家的几张,一次登记付款 */
export function PayablesPage() {
  const { t } = useI18n();
  const can = useCan();
  const canPay = can('payment.edit');
  const canRequest = can('payment.request');
  const navigate = useNavigate();
  const [chosen, setChosen] = useState<Row[]>([]);
  const [paying, setPaying] = useState(false);
  const first = chosen[0];
  const fits = (r: Row) => !first || (r.supplierId === first.supplierId && r.payeeName === first.payeeName && r.currencyCode === first.currencyCode);
  return (
    <>
      <ListPage
        exportAs="payables"
        title={t('payables')}
        name={t('payables.name')}
        emptyText={t('payables.empty')}
        url="/finance/payables"
        search={t('payables.search')}
        status={{
          label: t('payables.OWED'),
          options: PAYABLE_FILTERS.filter((s) => s !== 'OWED').map((s) => ({ value: s, label: t(`payables.${s}`) })),
        }}
        filters={({ params, change }) => (
          <SupplierSelect
            allowClear
            aria-label={t('f.supplier')}
            placeholder={t('f.supplier')}
            style={{ width: 220 }}
            value={params.get('supplierId')}
            onChange={(supplierId) => change({ supplierId })}
          />
        )}
        tools={({ params }) => (
          <span className="tags">
            <Link to="/payable-aging">
              <Button icon={<ClockCircleOutlined />}>{t('aging.button')}</Button>
            </Link>
            {params.get('supplierId') && (
              <Button icon={<FileTextOutlined />} href={`/print/supplier-statement/${params.get('supplierId')}`} target="_blank">
                {t('statement')}
              </Button>
            )}
            {(canPay || canRequest) && (
              <>
                {chosen.length > 0 && (
                  <Button type="link" onClick={() => setChosen([])}>
                    {t('payables.clear')}
                  </Button>
                )}
                {canRequest && chosen.length > 0 && (
                  <Button onClick={() => void navigate('/payment-requests?open=new', { state: { targets: chosen.map((c) => c.id) } })}>{t('payreq.newN', { n: chosen.length })}</Button>
                )}
                {canPay && (
                  <Button type="primary" disabled={chosen.length === 0} onClick={() => setPaying(true)}>
                    {chosen.length ? t('payables.payN', { n: chosen.length }) : t('payables.pay')}
                  </Button>
                )}
              </>
            )}
          </span>
        )}
        summary={(d) =>
          d.totals.map((x: Row) => (
            <span key={x.currencyCode}>
              {t('payables.owed')} <b>{`${grouped(x.owed)} ${x.currencyCode}`}</b>
              {x.overdue !== '0' && <span className="bad">{` · ${t('payables.overdue')}`}<b>{grouped(x.overdue)}</b></span>}
              {x.prepaid !== '0' && <>{` · ${t('payables.prepaid')}`}<b>{grouped(x.prepaid)}</b></>}
            </span>
          ))
        }
        columns={() => [
          ...(canPay || canRequest
            ? [
                {
                  width: 44,
                  render: (_: unknown, r: Row) => (
                    <Checkbox
                      aria-label={`${t('ui.select')} ${r.code}`}
                      disabled={r.most === '0' || !fits(r)}
                      title={fits(r) ? undefined : t('payables.sameOnly')}
                      checked={chosen.some((c) => c.id === r.id)}
                      onChange={(e) => setChosen((list) => (e.target.checked ? [...list, r] : list.filter((c) => c.id !== r.id)))}
                    />
                  ),
                },
              ]
            : []),
          { title: t('f.payee'), render: (_, r) => <TitleCell mark title={r.payeeName} sub={r.kind === 'EXPENSE' ? expenseNote(t, r.note) : r.note} /> },
          {
            title: t('f.documentCode'),
            width: 140,
            render: (_, r) => <Link to={`/${r.kind === 'EXPENSE' ? 'expenses' : 'purchase-orders'}?open=${r.id}`}>{r.code}</Link>,
          },
          { title: t('f.total'), align: 'right', render: (_, r) => <Money value={r.total} /> },
          { title: t('payables.received'), align: 'right', render: (_, r) => <Money value={r.received} /> },
          { title: t('payables.paid'), align: 'right', render: (_, r) => <Money value={r.paid} /> },
          { title: t('payables.owed'), align: 'right', render: (_, r) => <Money strong value={r.owed} currency={r.currencyCode} /> },
          {
            title: t('f.payBy'),
            width: 180,
            render: (_, r) => (
              <span className="tags">
                <span className="num nowrap">{r.dueDate}</span>
                {r.overdue && <span className="code-chip warn">{t('purchase.late')}</span>}
                {r.requests.map((x: Row) => (
                  <Link key={x.id} to={`/payment-requests?open=${x.id}`} className={`code-chip${x.status === 'APPROVED' ? ' kind-in' : ''}`}>
                    {t(`payreq.chip.${x.status as 'PENDING' | 'APPROVED'}`, { amount: grouped(x.amount) })}
                  </Link>
                ))}
                {r.prepaid !== '0' && <span className="code-chip">{t('payables.prepaidChip', { amount: grouped(r.prepaid) })}</span>}
              </span>
            ),
          },
        ]}
      />
      {paying && (
        <PaymentForm
          rows={chosen}
          onClose={(done) => {
            setPaying(false);
            if (done) setChosen([]);
          }}
        />
      )}
    </>
  );
}
