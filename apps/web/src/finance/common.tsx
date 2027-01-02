import { DatePicker, Table } from 'antd';
import { useQuery } from '@tanstack/react-query';
import dayjs from 'dayjs';
import { Link } from 'react-router';
import { api, type Row } from '../api';
import { isKey, useI18n, type Key, type T } from '../i18n';
import type { ListTools } from '../ListPage';
import { grouped } from '../ui';

export function MoneyStatusTag({ status }: { status: 'VALID' | 'VOID' }) {
  const { t } = useI18n();
  return <span className={`status ${status === 'VALID' ? 'on' : 'off'}`}>{t(`finance.status.${status}`)}</span>;
}

/** 列表上的日期范围,记在网址的 from 和 to 里 */
export function DateRange({ params, change }: ListTools) {
  const { t } = useI18n();
  const [from, to] = [params.get('from'), params.get('to')];
  return (
    <DatePicker.RangePicker
      className="range"
      style={{ width: 250 }}
      aria-label={t('f.date')}
      allowEmpty={[true, true]}
      value={[from ? dayjs(from) : null, to ? dayjs(to) : null]}
      onChange={(v) => change({ from: v?.[0]?.format('YYYY-MM-DD') ?? null, to: v?.[1]?.format('YYYY-MM-DD') ?? null })}
      presets={[
        { label: t('finance.thisMonth'), value: [dayjs().startOf('month'), dayjs()] },
        { label: t('finance.lastMonth'), value: [dayjs().subtract(1, 'month').startOf('month'), dayjs().subtract(1, 'month').endOf('month')] },
        { label: t('finance.thisYear'), value: [dayjs().startOf('year'), dayjs()] },
      ]}
    />
  );
}

export const Money = ({ value, currency, strong }: { value: string; currency?: string; strong?: boolean }) => {
  const text = value.startsWith('-') ? `−${grouped(value.slice(1))}` : grouped(value);
  if (value === '0') return <span className="muted num">0</span>;
  return (
    <span className={`num nowrap${value.startsWith('-') ? ' neg' : ''}`}>
      {strong ? <b>{text}</b> : text}
      {currency && <span className="muted"> {currency}</span>}
    </span>
  );
};

/** 一张采购单或一笔费用的付款记录 */
export function PaymentRecords({ query, target }: { query: string; target: string }) {
  const { t } = useI18n();
  const list = useQuery({
    queryKey: ['finance', 'payments', query],
    queryFn: () => api<{ items: Row[] }>('GET', `/finance/payments?${query}&pageSize=100`),
  });
  return (
    <div className="panel">
      <Table<Row>
        size="small"
        rowKey="id"
        pagination={false}
        loading={list.isPending}
        dataSource={list.data?.items}
        locale={{ emptyText: t('payment.none') }}
        columns={[
          { title: t('f.documentCode'), width: 150, render: (_, p) => <Link to={`/payments?open=${p.id}`}>{p.code}</Link> },
          { title: t('f.date'), width: 110, render: (_, p) => <span className="num nowrap">{p.date}</span> },
          {
            title: t('f.amount'),
            align: 'right',
            render: (_, p) => <Money strong value={p.lines.find((l: Row) => (l.purchaseOrderId ?? l.expenseId) === target).amount} currency={p.currencyCode} />,
          },
          { title: t('f.bankAccount'), dataIndex: 'bank' },
          { title: t('f.reference'), dataIndex: 'reference' },
          { title: t('f.user'), width: 100, dataIndex: 'createdByName' },
        ]}
      />
    </div>
  );
}

/** “FREIGHT · SH202612-001 · 发票号” 里的类型换成文字 */
export const expenseNote = (t: (key: Key) => string, note: string) => {
  const [type = '', ...rest] = note.split(' · ');
  const key = `expense.type.${type}`;
  return [isKey(key) ? t(key) : type, ...rest].join(' · ');
};

/** 资金流水里的一笔:是什么,点开看哪张单 */
/** 利润表一行的名称:大项,或者大项下面的一类 */
export const incomeName = (t: T, r: { part: string; item?: string | null }) =>
  t((!r.item ? `income.part.${r.part}` : ['direct', 'general'].includes(r.part) ? (r.item === 'BANK_FEE' ? 'bank.type.BANK_FEE' : `expense.type.${r.item}`) : r.part === 'other' ? `bank.type.${r.item}` : `income.${r.part}.${r.item}`) as Key);

export const moveName = (t: T, m: Row) => t((m.type ? `bank.type.${m.type}` : `cash.kind.${m.kind}`) as Key);
export const moveLink = (m: Row) =>
  m.kind === 'PAYMENT' ? `/payments?open=${m.targetId}` : m.kind === 'ENTRY' || m.kind === 'TRANSFER_IN' ? `/bank-entries?open=${m.targetId}` : `/orders?open=${m.targetId}&tab=receipts`;
