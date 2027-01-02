import { useEffect } from 'react';
import { PrinterOutlined } from '@ant-design/icons';
import { Button, DatePicker, Result, Spin } from 'antd';
import { keepPreviousData, useQuery } from '@tanstack/react-query';
import dayjs from 'dayjs';
import { useParams, useSearchParams } from 'react-router';
import { api, type Row } from '../api';
import { countryName } from '../countries';
import { errorText, useI18n } from '../i18n';
import { englishDate, fixed, localToday, SheetHead } from './common';

interface Account {
  currencyCode: string;
  decimals: number;
  opening: string;
  ordered: string;
  received: string;
  closing: string;
  rows: { date: string; code: string; customerRef: string; reference: string; debit: string | null; credit: string | null; balance: string }[];
}

/** 给客户的英文对账单,A4 纸。每种币种一张表 */
export function StatementPrint() {
  const { t } = useI18n();
  const { id } = useParams();
  const [params, setParams] = useSearchParams();
  const from = params.get('from') ?? dayjs().subtract(11, 'month').startOf('month').format('YYYY-MM-DD');
  const to = params.get('to') ?? localToday();
  const statement = useQuery({
    queryKey: ['sales', 'statement', id, from, to],
    queryFn: () => api<{ customer: Row; seller: Record<string, string>; accounts: Account[] }>('GET', `/sales-receipts/statement/${id}?from=${from}&to=${to}`),
    placeholderData: keepPreviousData,
  });
  const data = statement.data;
  useEffect(() => {
    if (data) document.title = `Statement ${data.customer.name} ${to}`; // 存成 PDF 时的文件名
  }, [data, to]);

  if (statement.error) return <Result status="warning" title={errorText(t, statement.error.message)} />;
  if (!data) return <Spin size="large" style={{ margin: '20vh auto', display: 'block' }} />;
  const { customer, seller, accounts } = data;
  const contact = customer.contacts[0];
  return (
    <div className="print-page">
      <div className="print-tools">
        <Button type="primary" icon={<PrinterOutlined />} onClick={() => window.print()}>
          {t('sales.print')}
        </Button>
        <DatePicker.RangePicker
          allowClear={false}
          value={[dayjs(from), dayjs(to)]}
          onChange={(v) => v?.[0] && v[1] && setParams({ from: v[0].format('YYYY-MM-DD'), to: v[1].format('YYYY-MM-DD') })}
        />
        <span className="muted">{t('statement.hint')}</span>
      </div>
      <article className="sheet" lang="en">
        <SheetHead seller={seller} />
        <h2>STATEMENT OF ACCOUNT</h2>
        <div className="sheet-two">
          <div>
            <h3>To</h3>
            <b>{customer.name}</b>
            <p>{countryName('en', customer.country)}</p>
            {contact && <p>Attn: {contact.name}</p>}
          </div>
          <dl>
            <dt>Customer No.</dt>
            <dd>{customer.code}</dd>
            <dt>Period</dt>
            <dd>
              {englishDate(from)} – {englishDate(to)}
            </dd>
          </dl>
        </div>
        {accounts.length === 0 && <p style={{ marginTop: 24 }}>No orders or payments in this period.</p>}
        {accounts.map((a) => {
          const money = (v: string) => fixed(v, a.decimals);
          return (
            <table key={a.currencyCode}>
              <thead>
                <tr>
                  <th>Date</th>
                  <th>Description</th>
                  <th className="r">Order value ({a.currencyCode})</th>
                  <th className="r">Payment ({a.currencyCode})</th>
                  <th className="r">Balance ({a.currencyCode})</th>
                </tr>
              </thead>
              <tbody>
                <tr>
                  <td>{englishDate(from)}</td>
                  <td colSpan={3}>Opening balance</td>
                  <td className="r">{money(a.opening)}</td>
                </tr>
                {a.rows.map((r, i) => (
                  <tr key={i}>
                    <td>{englishDate(r.date)}</td>
                    <td>
                      <b>{r.debit === null ? `Payment for ${r.code}` : `Order ${r.code}`}</b>
                      <small>{[r.customerRef && `Your PO: ${r.customerRef}`, r.reference && `Ref: ${r.reference}`].filter(Boolean).join(' · ')}</small>
                    </td>
                    <td className="r">{r.debit !== null && money(r.debit)}</td>
                    <td className="r">{r.credit !== null && money(r.credit)}</td>
                    <td className="r">{money(r.balance)}</td>
                  </tr>
                ))}
              </tbody>
              <tbody className="sums">
                <tr>
                  <td colSpan={2}>Total for the period</td>
                  <td>{money(a.ordered)}</td>
                  <td>{money(a.received)}</td>
                  <td />
                </tr>
                <tr className="grand">
                  <td colSpan={4}>{a.closing.startsWith('-') ? 'CREDIT IN YOUR FAVOUR' : 'BALANCE'}</td>
                  <td>
                    {a.currencyCode} {money(a.closing.replace('-', ''))}
                  </td>
                </tr>
              </tbody>
            </table>
          );
        })}
        <p className="keep" style={{ marginTop: 16 }}>
          The balance covers all confirmed orders, including goods not yet shipped. Please let us know if your records differ.
        </p>
      </article>
    </div>
  );
}
