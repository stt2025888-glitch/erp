import { useEffect } from 'react';
import { PrinterOutlined } from '@ant-design/icons';
import { Button, DatePicker, Result, Spin } from 'antd';
import { keepPreviousData, useQuery } from '@tanstack/react-query';
import dayjs from 'dayjs';
import { useParams, useSearchParams } from 'react-router';
import { api } from '../api';
import { errorText, useI18n } from '../i18n';
import { englishDate, fixed } from '../print';
import { localToday } from '../sales/common';

interface Statement {
  supplier: { code: string; name: string; nameEn: string; address: string; contact: string };
  buyer: Record<string, string>;
  withExpenses: boolean;
  accounts: {
    currencyCode: string;
    decimals: number;
    opening: string;
    payable: string;
    paid: string;
    closing: string;
    rows: { kind: keyof typeof KINDS; date: string; code: string; reference: string; amount: string; balance: string }[];
  }[];
}

const KINDS = {
  GOODS: '收货 Goods received',
  RETURN: '退货 Goods returned',
  CORRECTION: '更正 Correction',
  EXPENSE: '费用 Charge',
  PAYMENT: '付款 Payment',
};

/** 给供应商的对账单,A4 纸,中英对照。每种币种一张表 */
export function SupplierStatementPrint() {
  const { t } = useI18n();
  const { id } = useParams();
  const [params, setParams] = useSearchParams();
  const from = params.get('from') ?? `${localToday().slice(0, 4)}-01-01`;
  const to = params.get('to') ?? localToday();
  const statement = useQuery({
    queryKey: ['finance', 'statement', id, from, to],
    queryFn: () => api<Statement>('GET', `/finance/statement/${id}?from=${from}&to=${to}`),
    placeholderData: keepPreviousData,
  });
  const data = statement.data;
  useEffect(() => {
    if (data) document.title = `对账单 ${data.supplier.name} ${to}`; // 存成 PDF 时的文件名
  }, [data, to]);

  if (statement.error) return <Result status="warning" title={errorText(t, statement.error.message)} />;
  if (!data) return <Spin size="large" style={{ margin: '20vh auto', display: 'block' }} />;
  const { supplier, buyer, accounts } = data;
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
        <span className="muted">{t('statement.supplier')}</span>
        {!data.withExpenses && <span className="negative">{t('statement.noExpenses')}</span>}
      </div>
      <article className="sheet">
        <header>
          {buyer.logoId && <img src={`/api/company-images/${buyer.logoId}`} alt="" />}
          <h1>{buyer.nameZh}</h1>
          {buyer.nameEn && <p>{buyer.nameEn}</p>}
          <p>{buyer.addressZh || buyer.addressEn}</p>
          <p>{[buyer.phone, buyer.email].filter(Boolean).join('   ')}</p>
        </header>
        <h2>对账单 STATEMENT OF ACCOUNT</h2>
        <div className="sheet-two">
          <div>
            <h3>供应商 Supplier</h3>
            <b>{supplier.name}</b>
            {supplier.nameEn && <p>{supplier.nameEn}</p>}
            <p>{supplier.address}</p>
            {supplier.contact && <p>联系人 Attn: {supplier.contact}</p>}
          </div>
          <dl>
            <dt>编号 No.</dt>
            <dd>{supplier.code}</dd>
            <dt>期间 Period</dt>
            <dd>
              {englishDate(from)} – {englishDate(to)}
            </dd>
          </dl>
        </div>
        {accounts.length === 0 && <p style={{ marginTop: 24 }}>这段时间没有收货和付款。No goods or payments in this period.</p>}
        {accounts.map((a) => {
          const money = (v: string) => fixed(v.replace('-', ''), a.decimals);
          const signed = (v: string) => `${v.startsWith('-') ? '-' : ''}${money(v)}`;
          return (
            <table key={a.currencyCode}>
              <thead>
                <tr>
                  <th>日期 Date</th>
                  <th>内容 Description</th>
                  <th className="r">应付 Payable ({a.currencyCode})</th>
                  <th className="r">已付 Paid ({a.currencyCode})</th>
                  <th className="r">余额 Balance ({a.currencyCode})</th>
                </tr>
              </thead>
              <tbody>
                <tr>
                  <td>{englishDate(from)}</td>
                  <td colSpan={3}>期初余额 Opening balance</td>
                  <td className="r">{signed(a.opening)}</td>
                </tr>
                {a.rows.map((r) => (
                  <tr key={r.code + r.reference}>
                    <td className="nowrap">{englishDate(r.date)}</td>
                    <td>
                      <b>{KINDS[r.kind]}</b>
                      <small>{[r.code, r.reference].filter(Boolean).join(' · ')}</small>
                    </td>
                    <td className="r">{r.kind !== 'PAYMENT' && signed(r.amount)}</td>
                    <td className="r">{r.kind === 'PAYMENT' && money(r.amount)}</td>
                    <td className="r">{signed(r.balance)}</td>
                  </tr>
                ))}
              </tbody>
              <tbody className="sums">
                <tr>
                  <td colSpan={2}>本期合计 Total</td>
                  <td>{signed(a.payable)}</td>
                  <td>{money(a.paid)}</td>
                  <td />
                </tr>
                <tr className="grand">
                  <td colSpan={4}>{a.closing.startsWith('-') ? '我方预付 PREPAID BY US' : '我方应付 BALANCE DUE'}</td>
                  <td className="nowrap">
                    {a.currencyCode} {money(a.closing)}
                  </td>
                </tr>
              </tbody>
            </table>
          );
        })}
        <p className="keep" style={{ marginTop: 16 }}>
          余额只算已经收到的货，不包括还没交的。如有不符，请告诉我们。The balance covers goods received only. Please let us know if your records differ.
        </p>
        <footer className="sheet-two keep">
          <div>需方确认 Buyer</div>
          <div>供方确认 Supplier</div>
        </footer>
      </article>
    </div>
  );
}
