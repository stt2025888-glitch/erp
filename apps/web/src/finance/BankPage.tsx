import { useState } from 'react';
import { PlusOutlined, SwapOutlined } from '@ant-design/icons';
import { Alert, Button, Drawer, Result, Select, Skeleton } from 'antd';
import { useQuery } from '@tanstack/react-query';
import { Link } from 'react-router';
import type { AuditEntry } from '@erp/shared';
import { api, useCan, type Row } from '../api';
import { AuditTable } from '../AuditTable';
import { errorText, useI18n, type Key } from '../i18n';
import { ListPage, OpenLink } from '../ListPage';
import { ReasonModal } from '../stock/common';
import { Info, PageHead, TitleCell } from '../ui';
import { DateRange, Money, MoneyStatusTag } from './common';
import { EntryForm, moneyText, type EntryStart } from './EntryForm';
import { whole } from './OverviewPage';

export const useAccounts = () => useQuery({ queryKey: ['finance', 'bank', 'accounts'], queryFn: () => api('GET', '/finance/bank/accounts'), staleTime: 0 });
const TRANSFER: EntryStart = { kinds: ['TRANSFER'], kind: 'TRANSFER' };
const OTHER: EntryStart = { kinds: ['IN', 'OUT'], kind: 'IN' };

function NewEntry({ accounts }: { accounts: Row[] }) {
  const { t } = useI18n();
  const [start, setStart] = useState<EntryStart | null>(null);
  return (
    <>
      <Button icon={<SwapOutlined />} disabled={accounts.length < 2} onClick={() => setStart(TRANSFER)}>
        {t('bank.newTransfer')}
      </Button>
      <Button type="primary" icon={<PlusOutlined />} disabled={accounts.length === 0} onClick={() => setStart(OTHER)}>
        {t('bank.newEntry')}
      </Button>
      {start && <EntryForm start={start} accounts={accounts} onClose={() => setStart(null)} />}
    </>
  );
}

/** 每个账户现在有多少钱,和银行对上了没有 */
export function BankPage() {
  const { t } = useI18n();
  const editable = useCan()('payment.edit');
  const found = useAccounts();
  const [opening, setOpening] = useState<Row | null>(null);
  const data = found.data;
  if (found.error) return <Result status="warning" title={errorText(t, found.error.message)} />;
  if (!data) return <Skeleton active />;
  const accounts = data.accounts as Row[];
  const base = data.baseCurrencyCode as string;
  return (
    <>
      <PageHead title={t('bank')} note={data.opened && t('bank.total', { amount: `${whole(data.total)} ${base}` })}>
        <Link to="/bank-entries">
          <Button>{t('bank.entries')}</Button>
        </Link>
        {editable && <NewEntry accounts={accounts} />}
      </PageHead>
      {accounts.length === 0 && <div className="panel panel-pad muted">{t('bank.noAccounts')}</div>}
      <div className="bank-cards">
        {accounts.map((a) => (
          <section className={`panel bank-card${a.active ? '' : ' muted'}`} key={a.id}>
            <div className="bank-head">
              <TitleCell title={a.bankName} sub={[a.code, a.accountNo].filter(Boolean).join(' · ')} />
              <span className="code-chip">{a.currencyCode}</span>
            </div>
            <small className="muted">{t('bank.balance')}</small>
            {a.balance === null ? (
              <p className="bank-balance">
                <span className="muted">–</span>
                <small className="muted">{t('bank.noOpening')}</small>
                {editable && (
                  <Button size="small" onClick={() => setOpening(a)}>
                    {t('bank.setOpening')}
                  </Button>
                )}
              </p>
            ) : (
              <p className="bank-balance" title={t('bank.openingOn', { date: a.openedOn, amount: moneyText(a.opening) })}>
                <b className={`num${a.balance.startsWith('-') ? ' negative' : ''}`}>{moneyText(a.balance)}</b>
                {a.currencyCode !== base && a.baseBalance && <small className="muted num">{`≈ ${whole(a.baseBalance)} ${base}`}</small>}
              </p>
            )}
            <dl className="bank-month">
              <dt>{t('bank.monthIn')}</dt>
              <dd className="num">{moneyText(a.income)}</dd>
              <dt>{t('bank.monthOut')}</dt>
              <dd className="num">{moneyText(a.spent)}</dd>
              <dt>{t('bank.statementBalance')}</dt>
              <dd className="num">{a.statement?.balance ? <>{moneyText(a.statement.balance)}</> : <span className="muted">–</span>}</dd>
            </dl>
            <div className="bank-foot">
              <span className="tags">
                {!a.statement ? (
                  <span className="muted">{t('bank.noStatement')}</span>
                ) : (
                  <>
                    {a.statement.openLines > 0 && <span className="code-chip kind-out">{t('bank.openLines', { n: a.statement.openLines })}</span>}
                    {a.statement.openMoves > 0 && <span className="code-chip">{t('bank.openMoves', { n: a.statement.openMoves })}</span>}
                    {a.statement.openLines + a.statement.openMoves === 0 && <span className="code-chip kind-in">{t('bank.allMatched')}</span>}
                    <span className="muted num">{t('bank.statementOn', { date: a.statement.lastOn })}</span>
                  </>
                )}
              </span>
              <Link to={`/bank-reconcile?accountId=${a.id}`}>{t('bank.reconcile')}</Link>
            </div>
            {a.foreign > 0 && <p className="negative">{t('bank.foreign', { n: a.foreign })}</p>}
          </section>
        ))}
      </div>
      {opening && <EntryForm start={{ kinds: ['OPENING'], kind: 'OPENING', accountId: opening.id }} accounts={accounts} onClose={() => setOpening(null)} />}
    </>
  );
}

/** 期初、转账和其他收支的全部记录 */
export function BankEntriesPage() {
  const { t } = useI18n();
  const editable = useCan()('payment.edit');
  const accounts = (useAccounts().data?.accounts ?? []) as Row[];
  return (
    <ListPage
      title={t('bank-entries')}
      name={t('bank.name')}
      emptyText={t('bank.empty')}
      url="/finance/bank/entries"
      search={t('bank.search')}
      status={{ label: t('bank.allKinds'), options: [...(['OPENING', 'TRANSFER', 'IN', 'OUT'] as const).map((k) => ({ value: k as string, label: t(`bank.kind.${k}`) })), { value: 'VOID', label: t('finance.status.VOID') }] }}
      tools={() => editable && <NewEntry accounts={accounts} />}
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
            options={accounts.map((a) => ({ value: a.id, label: `${a.code} ${a.bankName}` }))}
          />
          <DateRange {...tools} />
        </>
      )}
      columns={() => [
        {
          title: t('f.bankType'),
          render: (_, r) => (
            <OpenLink id={r.id}>
              <TitleCell title={t((r.type ? `bank.type.${r.type}` : `bank.kind.${r.kind}`) as Key)} sub={r.code} />
            </OpenLink>
          ),
        },
        { title: t('f.date'), width: 120, render: (_, r) => <span className="num nowrap">{r.date}</span> },
        { title: t('f.accountId'), render: (_, r) => (r.toBank ? `${r.bank} → ${r.toBank}` : r.bank) },
        { title: t('f.party'), render: (_, r) => <TitleCell title={r.party} sub={[r.reference, r.remark].filter(Boolean).join(' · ')} /> },
        {
          title: t('f.amount'),
          align: 'right',
          render: (_, r) => (
            <>
              <Money strong value={r.kind === 'OUT' ? `-${r.amount}` : r.amount} currency={r.currencyCode} />
              {r.toAmount && r.toCurrencyCode !== r.currencyCode && (
                <small className="block">
                  → <Money value={r.toAmount} currency={r.toCurrencyCode} />
                </small>
              )}
            </>
          ),
        },
        { title: t('ui.status'), width: 100, render: (_, r) => <MoneyStatusTag status={r.status} /> },
      ]}
    >
      {(id, { close }) => <EntryDrawer key={id} id={id} onClose={close} />}
    </ListPage>
  );
}

function EntryDrawer({ id, onClose }: { id: string; onClose: () => void }) {
  const { t } = useI18n();
  const editable = useCan()('payment.edit');
  const [voiding, setVoiding] = useState(false);
  const record = useQuery({ queryKey: ['finance', 'bank', 'entry', id], queryFn: () => api('GET', `/finance/bank/entries/${id}`) });
  const history = useQuery({ queryKey: ['finance', 'bank', 'entry', id, 'history'], queryFn: () => api<AuditEntry[]>('GET', `/finance/bank/entries/${id}/history`) });
  const row = record.data;
  return (
    <Drawer
      open
      size={760}
      className="record-drawer"
      onClose={onClose}
      title={row && `${row.code} ${t((row.type ? `bank.type.${row.type}` : `bank.kind.${row.kind}`) as Key)}`}
      extra={row && <MoneyStatusTag status={row.status} />}
      footer={
        <div className="drawer-foot">
          <div className="first">
            {row?.status === 'VALID' && editable && (
              <Button danger onClick={() => setVoiding(true)}>
                {t('act.void')}
              </Button>
            )}
          </div>
          <Button onClick={onClose}>{t('act.close')}</Button>
        </div>
      }
    >
      {record.error ? (
        <Result status="warning" title={errorText(t, record.error.message)} />
      ) : !row ? (
        <Skeleton active />
      ) : (
        <>
          {row.status === 'VOID' && <Alert type="info" showIcon style={{ marginBottom: 16 }} title={t('finance.voidNote', { reason: row.voidReason, name: row.voidedByName })} />}
          <section className="form-card">
            <dl className="infos">
              <Info label={t('f.date')}>{row.date}</Info>
              <Info label={t('f.accountId')}>{row.bank}</Info>
              <Info label={t('f.amount')}>
                <Money strong value={row.amount} currency={row.currencyCode} />
              </Info>
              <Info label={t('f.toAccountId')}>{row.toBank}</Info>
              <Info label={t('f.toAmount')}>{row.toAmount && <Money value={row.toAmount} currency={row.toCurrencyCode} />}</Info>
              <Info label={t('f.bankFee')}>{row.bankFee === '0' ? '' : <Money value={row.bankFee} currency={row.currencyCode} />}</Info>
              {row.type && row.currencyCode !== row.baseCurrencyCode && (
                <>
                  <Info label={t('f.rate')}>{row.rate}</Info>
                  <Info label={t('sales.inBase')}>
                    <Money value={row.baseAmount} currency={row.baseCurrencyCode} />
                  </Info>
                </>
              )}
              <Info label={t('f.party')}>{row.party}</Info>
              <Info label={t('f.reference')}>{row.reference}</Info>
              <Info label={t('f.remark')}>{row.remark}</Info>
            </dl>
          </section>
          <div className="panel">
            <AuditTable entries={history.data} loading={history.isPending} single />
          </div>
        </>
      )}
      {voiding && (
        <ReasonModal
          title={t('sales.voidTitle', { name: row!.code })}
          text={t('bank.voidText')}
          okText={t('act.void')}
          onClose={() => setVoiding(false)}
          send={(v) => api('POST', `/finance/bank/entries/${id}/void`, { version: row!.version, reason: v.reason })}
        />
      )}
    </Drawer>
  );
}
