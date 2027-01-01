import { useState } from 'react';
import { ArrowLeftOutlined, FileTextOutlined, MailOutlined } from '@ant-design/icons';
import { Button, Result, Table } from 'antd';
import { useQuery } from '@tanstack/react-query';
import { Link } from 'react-router';
import { api, useMe, type Row } from '../api';
import { errorText, useI18n, type Key } from '../i18n';
import { reminderEmail } from '../sales/email';
import { MailModal } from '../sales/EmailModal';
import { PageHead, TitleCell } from '../ui';
import { Money } from './common';
import { whole } from './OverviewPage';

/** 账龄:谁欠的钱过期最久。IN 是客户欠我们的,OUT 是我们欠供应商的 */
export function AgingPage({ side }: { side: 'IN' | 'OUT' }) {
  const { t } = useI18n();
  const me = useMe().data!;
  const incoming = side === 'IN';
  const url = incoming ? '/sales-receipts/aging' : '/finance/aging';
  const aging = useQuery({ queryKey: ['aging', url], queryFn: () => api<Row>('GET', url) });
  const [mail, setMail] = useState<{ subject: string; body: string }>();
  const [writing, setWriting] = useState<string>();
  const write = async (id: string) => {
    setWriting(id);
    try {
      setMail(reminderEmail(await api<Row>('GET', `/sales-receipts/overdue/${id}`), me.name));
    } finally {
      setWriting(undefined);
    }
  };
  if (aging.error) return <Result status="warning" title={t('ui.loadFailed')} subTitle={errorText(t, aging.error.message)} />;
  const data = aging.data;
  const base = data?.baseCurrencyCode ?? '';
  const page = incoming ? '/receivables' : '/payables';
  return (
    <>
      <PageHead title={t(incoming ? 'receivable-aging' : 'payable-aging')} note={data && <span className="hide-small">{t(incoming ? 'aging.note' : 'aging.noteOut', { base })}</span>}>
        <Link to={page}>
          <Button icon={<ArrowLeftOutlined />}>{t(incoming ? 'receivables' : 'payables')}</Button>
        </Link>
      </PageHead>
      {data?.noRate.length > 0 && <p className="negative">{t('plan.noRate', { codes: data!.noRate.join(', ') })}</p>}
      <div className="panel">
        <Table<Row>
          rowKey={(r) => `${r.partyId ?? r.party}|${r.currencyCode}`}
          loading={aging.isPending}
          dataSource={data?.items}
          scroll={{ x: 'max-content' }}
          sticky={{ offsetHeader: 60 }}
          locale={{ emptyText: <p className="muted">{t(incoming ? 'aging.none' : 'aging.noneOut')}</p> }}
          pagination={{ pageSize: 50, showSizeChanger: false, hideOnSinglePage: true }}
          columns={[
            {
              title: t(incoming ? 'f.customer' : 'f.payee'),
              render: (_, r) => {
                const title = <TitleCell mark title={r.party} sub={r.oldest ? `${t('aging.oldest')} ${r.oldest}` : undefined} />;
                return r.partyId ? <Link to={`${page}?${incoming ? 'customerId' : 'supplierId'}=${r.partyId}`}>{title}</Link> : title;
              },
            },
            ...[0, 1, 2, 3, 4].map((i) => ({
              title: t(`aging.part.${i}` as Key),
              align: 'right' as const,
              render: (_: unknown, r: Row) => (r.parts[i] === '0' ? <span className="muted">–</span> : <span className={i > 2 ? 'negative' : undefined}><Money value={r.parts[i]} /></span>),
            })),
            { title: t('f.total'), align: 'right', render: (_, r) => <Money strong value={r.total} currency={r.currencyCode} /> },
            {
              width: 1,
              render: (_, r) => (
                <span className="tags" style={{ flexWrap: 'nowrap' }}>
                  {r.partyId && (
                    <Button size="small" icon={<FileTextOutlined />} href={`/print/${incoming ? 'statement' : 'supplier-statement'}/${r.partyId}`} target="_blank">
                      {t('statement')}
                    </Button>
                  )}
                  {incoming && r.overdue !== '0' && (
                    <Button size="small" icon={<MailOutlined />} loading={writing === r.partyId} onClick={() => void write(r.partyId)}>
                      {t('aging.email')}
                    </Button>
                  )}
                </span>
              ),
            },
          ]}
          summary={() =>
            data && data.items.length > 0 && (
              <Table.Summary.Row className="sum-row">
                <Table.Summary.Cell index={0}>{t('aging.inBase', { base })}</Table.Summary.Cell>
                {(data.totals as string[]).map((v, i) => (
                  <Table.Summary.Cell index={i + 1} key={i} align="right">
                    <b className="num">{whole(v)}</b>
                  </Table.Summary.Cell>
                ))}
                <Table.Summary.Cell index={6} align="right">
                  <b className="num">{whole(data.total)}</b>
                </Table.Summary.Cell>
                <Table.Summary.Cell index={7} />
              </Table.Summary.Row>
            )
          }
        />
      </div>
      {mail && <MailModal start={mail} hint={t('aging.emailHint')} onClose={() => setMail(undefined)} />}
    </>
  );
}
