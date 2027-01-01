import { useState } from 'react';
import { HistoryOutlined, ImportOutlined, SearchOutlined, ThunderboltOutlined } from '@ant-design/icons';
import { Alert, App, Button, Checkbox, Input, Modal, Result, Segmented, Select, Skeleton, Table } from 'antd';
import { keepPreviousData, useQuery } from '@tanstack/react-query';
import { Link, useSearchParams } from 'react-router';
import { fromInteger, toInteger } from '@erp/shared';
import { api, newId, useCan, type Row } from '../api';
import { useAction } from '../forms';
import { errorText, useI18n } from '../i18n';
import { ReasonModal } from '../stock/common';
import { PageHead, TitleCell } from '../ui';
import { useAccounts } from './BankPage';
import { Money, moveLink, moveName } from './common';
import { EntryForm, moneyText } from './EntryForm';
import { ImportStatement } from './ImportStatement';

const PAGE_SIZE = 20;
const STATES = ['OPEN', 'MATCHED', 'IGNORED'] as const;
const units = (v: string) => (v.startsWith('-') ? -toInteger(v.slice(1), 4) : toInteger(v, 4));
const amountOf = (n: bigint) => (n < 0n ? `-${fromInteger(-n, 4)}` : fromInteger(n, 4));

/** 银行对账:左边是银行流水,右边是账里的哪一笔 */
export function ReconcilePage() {
  const { t } = useI18n();
  const { message } = App.useApp();
  const editable = useCan()('payment.edit');
  const act = useAction();
  const [params, setParams] = useSearchParams();
  const accounts = useAccounts();
  const list = (accounts.data?.accounts ?? []) as Row[];
  const account = list.find((a) => a.id === params.get('accountId')) ?? list[0];
  const state = params.get('status') ?? 'OPEN';
  const page = Number(params.get('page') ?? 1);
  const q = params.get('q') ?? '';
  const [importing, setImporting] = useState(false);
  const [showImports, setShowImports] = useState(false);
  const [finding, setFinding] = useState<Row | null>(null);
  const [recording, setRecording] = useState<Row | null>(null);
  const [ignoring, setIgnoring] = useState<Row | null>(null);
  const change = (values: Record<string, string | null>) =>
    setParams(
      (old) => {
        const next = new URLSearchParams(old);
        next.delete('page');
        for (const [k, v] of Object.entries(values)) v ? next.set(k, v) : next.delete(k);
        return next;
      },
      { replace: true },
    );
  const lines = useQuery({
    queryKey: ['finance', 'bank', 'lines', account?.id, state, page, q],
    queryFn: () => api('GET', `/finance/bank/lines?${new URLSearchParams({ accountId: account!.id, status: state, page: String(page), pageSize: String(PAGE_SIZE), q })}`),
    enabled: Boolean(account),
    placeholderData: keepPreviousData,
    staleTime: 0,
  });
  if (accounts.error) return <Result status="warning" title={errorText(t, accounts.error.message)} />;
  if (!accounts.data) return <Skeleton active />;
  if (!account) return <div className="panel panel-pad muted">{t('bank.noAccounts')}</div>;
  const s = account.statement as Row | null;
  const post = (path: string, body: Row = {}) => api('POST', `/finance/bank/${path}`, body);
  const auto = async () => {
    await act(async () => {
      const { matched } = await post(`accounts/${account.id}/auto`);
      void message.info(matched ? t('bank.autoDone', { n: matched }) : t('bank.autoNone'));
    });
  };
  const match = (line: Row, moves: Row[]) => act(() => post(`lines/${line.id}/match`, { moves: moves.map((m) => ({ kind: m.kind, id: m.id })) }));
  const moveCell = (m: Row) => (
    <span className="tags" key={`${m.kind} ${m.id}`}>
      <Link to={moveLink(m)}>{m.code}</Link>
      <span>{m.party || moveName(t, m)}</span>
      <span className="muted num">{m.date}</span>
    </span>
  );

  return (
    <>
      <PageHead title={t('bank-reconcile')}>
        <Select
          aria-label={t('f.accountId')}
          style={{ width: 280 }}
          value={account.id}
          onChange={(accountId: string) => change({ accountId, q: null })}
          options={list.map((a) => ({ value: a.id, label: `${a.code} ${a.bankName} (${a.currencyCode})` }))}
        />
        {s && (
          <Button icon={<HistoryOutlined />} onClick={() => setShowImports(true)}>
            {t('bank.imports')}
          </Button>
        )}
        {editable && s && s.openLines > 0 && (
          <Button icon={<ThunderboltOutlined />} onClick={() => void auto()}>
            {t('bank.auto')}
          </Button>
        )}
        {editable && (
          <Button type="primary" icon={<ImportOutlined />} onClick={() => setImporting(true)}>
            {t('bank.import')}
          </Button>
        )}
      </PageHead>
      {s?.gap && s.gap !== '0' && <Alert type="warning" showIcon style={{ marginBottom: 16 }} title={t('bank.gap', { amount: `${moneyText(s.gap)} ${account.currencyCode}` })} />}
      <div className="panel">
        <div className="panel-tools">
          <Segmented value={state} onChange={(v) => change({ status: v === 'OPEN' ? null : String(v) })} options={STATES.map((x) => ({ value: x, label: x === 'OPEN' && s?.openLines ? `${t('bank.state.OPEN')} ${s.openLines}` : t(`bank.state.${x}`) }))} />
          <Input
            key={account.id}
            allowClear
            style={{ width: 300 }}
            prefix={<SearchOutlined className="muted" />}
            placeholder={t('bank.lineSearch')}
            defaultValue={q}
            onPressEnter={(e) => change({ q: e.currentTarget.value.trim() })}
            onChange={(e) => e.target.value === '' && change({ q: null })}
          />
        </div>
        {s && (
          <div className="list-summary">
            <span>
              {t('bank.balance')} <b>{account.balance === null ? '–' : moneyText(account.balance)}</b>
            </span>
            <span>
              {t('bank.statementBalance')} <b>{s.balance === null ? '–' : moneyText(s.balance)}</b> {s.balanceOn && t('bank.statementOn', { date: s.balanceOn })}
            </span>
            {s.openLines > 0 && (
              <span>
                {t('bank.openLines', { n: s.openLines })} <b>{moneyText(s.openAmount)}</b>
              </span>
            )}
            {s.openMoves > 0 && (
              <span>
                {t('bank.openMoves', { n: s.openMoves })} <b>{moneyText(s.movesAmount)}</b>
              </span>
            )}
          </div>
        )}
        <Table<Row>
          size="small"
          rowKey="id"
          loading={lines.isFetching && !lines.data}
          dataSource={lines.data?.items ?? []}
          locale={{ emptyText: <p className="muted">{t(!s ? 'bank.noLines' : state === 'OPEN' && !q ? 'bank.noOpenLines' : 'bank.noneHere')}</p> }}
          pagination={{ current: page, pageSize: PAGE_SIZE, total: lines.data?.total ?? 0, showSizeChanger: false, hideOnSinglePage: true, onChange: (p) => setParams((old) => (old.set('page', String(p)), new URLSearchParams(old)), { replace: true }) }}
          scroll={{ x: 'max-content' }}
          columns={[
            { title: t('f.date'), width: 110, render: (_, l) => <span className="num nowrap">{l.date}</span> },
            { title: t('bank.line'), render: (_, l) => <div className="bank-line">{l.party || l.remark ? <TitleCell title={l.party || l.remark} sub={[l.party && l.remark, l.reference].filter(Boolean).join(' · ')} /> : <span className="muted">{l.reference || '–'}</span>}</div> },
            { title: t('f.amount'), align: 'right', width: 150, render: (_, l) => <span className={l.amount.startsWith('-') ? undefined : 'qty-in'}><b className="num nowrap">{moneyText(l.amount)}</b></span> },
            {
              title: t('bank.inBook'),
              render: (_, l) =>
                l.state === 'IGNORED' ? (
                  <span className="muted">{`${l.ignoredReason} · ${l.ignoredByName}`}</span>
                ) : l.state === 'MATCHED' ? (
                  <div className="bank-moves">
                    {l.moves.map(moveCell)}
                    <small className="muted">{l.moves[0]?.auto ? t('bank.byAuto') : t('bank.byUser', { name: l.moves[0]?.by })}</small>
                  </div>
                ) : l.hints.length === 1 && editable ? (
                  <div className="bank-moves">
                    <small className="muted">{t('bank.isIt')}</small>
                    {moveCell(l.hints[0])}
                  </div>
                ) : null,
            },
            ...(editable
              ? [
                  {
                    width: 250,
                    align: 'right' as const,
                    render: (_: unknown, l: Row) =>
                      l.state === 'IGNORED' ? (
                        <Button size="small" onClick={() => void act(() => post(`lines/${l.id}/restore`))}>
                          {t('bank.restore')}
                        </Button>
                      ) : l.state === 'MATCHED' ? (
                        <Button size="small" onClick={() => void act(() => post(`lines/${l.id}/unmatch`))}>
                          {t('bank.unmatch')}
                        </Button>
                      ) : (
                        <span className="bank-actions">
                          {l.hints.length === 1 && (
                            <Button size="small" type="primary" onClick={() => void match(l, l.hints)}>
                              {t('bank.yes')}
                            </Button>
                          )}
                          <Button size="small" onClick={() => setFinding(l)}>
                            {t('bank.find')}
                          </Button>
                          <Button size="small" onClick={() => setRecording(l)}>
                            {t('bank.register')}
                          </Button>
                          <Button size="small" onClick={() => setIgnoring(l)}>
                            {t('bank.ignore')}
                          </Button>
                        </span>
                      ),
                  },
                ]
              : []),
          ]}
        />
        {editable && state === 'OPEN' && (lines.data?.total ?? 0) > 0 && (
          <p className="muted plan-hint">
            {t('bank.registerIn')} {t('bank.registerOut')}
          </p>
        )}
      </div>
      {importing && <ImportStatement account={account} onClose={() => setImporting(false)} />}
      {showImports && <Imports account={account} editable={editable} onClose={() => setShowImports(false)} />}
      {finding && <FindMoves line={finding} account={account} onClose={() => setFinding(null)} />}
      {recording && (
        <EntryForm
          accounts={list}
          onClose={() => setRecording(null)}
          start={{
            kinds: recording.amount.startsWith('-') ? ['OUT', 'TRANSFER'] : ['IN'],
            kind: recording.amount.startsWith('-') ? 'OUT' : 'IN',
            accountId: account.id,
            date: recording.date,
            amount: recording.amount.replace('-', ''),
            party: recording.party.slice(0, 200),
            reference: recording.reference.slice(0, 100),
            remark: recording.remark,
            lineId: recording.id,
            locked: true,
          }}
        />
      )}
      {ignoring && (
        <ReasonModal title={t('bank.ignoreTitle')} text={t('bank.ignoreText')} okText={t('bank.ignore')} onClose={() => setIgnoring(null)} send={(v) => post(`lines/${ignoring.id}/ignore`, { reason: v.reason })} />
      )}
    </>
  );
}

/** 一行流水对账里的一笔或几笔,加起来要正好相等;差一点的可以记成手续费 */
function FindMoves({ line, account, onClose }: { line: Row; account: Row; onClose: () => void }) {
  const { t } = useI18n();
  const act = useAction();
  const [q, setQ] = useState('');
  const [chosen, setChosen] = useState<Row[]>(line.hints.length === 1 ? line.hints : []);
  const [fee, setFee] = useState(false);
  const [feeId] = useState(newId);
  const found = useQuery({ queryKey: ['finance', 'bank', 'moves', account.id, q], queryFn: () => api<Row[]>('GET', `/finance/bank/moves?${new URLSearchParams({ accountId: account.id, q })}`), placeholderData: keepPreviousData, staleTime: 0 });
  const total = chosen.reduce((s, m) => s + units(m.amount), 0n);
  const difference = units(line.amount) - total;
  const canFee = chosen.length > 0 && difference < 0n;
  const ready = chosen.length > 0 && (difference === 0n || (canFee && fee));
  const same = (a: Row, b: Row) => a.kind === b.kind && a.id === b.id;
  // 进账找进账,出账找出账;差得远的排后面
  const incoming = !line.amount.startsWith('-');
  const rows = (found.data ?? []).filter((m) => !m.amount.startsWith('-') === incoming || chosen.some((c) => same(c, m)));
  return (
    <Modal
      open
      width={860}
      title={`${t('bank.findTitle')} · ${line.date} · ${moneyText(line.amount)} ${account.currencyCode}`}
      okText={t('bank.yes')}
      okButtonProps={{ disabled: !ready }}
      onCancel={onClose}
      onOk={async () => {
        if (await act(() => api('POST', `/finance/bank/lines/${line.id}/match`, { moves: chosen.map((m) => ({ kind: m.kind, id: m.id })), feeId: canFee && fee ? feeId : null }))) onClose();
      }}
    >
      <p className="muted">{[line.party, line.remark, line.reference].filter(Boolean).join(' · ') || t('bank.mustEqual')}</p>
      <Input allowClear prefix={<SearchOutlined className="muted" />} placeholder={t('cash.search')} style={{ width: 300, marginBottom: 12 }} onChange={(e) => setQ(e.target.value.trim())} />
      <Table<Row>
        size="small"
        rowKey={(m) => `${m.kind} ${m.id}`}
        loading={found.isPending}
        dataSource={rows}
        locale={{ emptyText: t('bank.noMoves') }}
        pagination={{ pageSize: 8, showSizeChanger: false, hideOnSinglePage: true }}
        rowSelection={{
          selectedRowKeys: chosen.map((m) => `${m.kind} ${m.id}`),
          preserveSelectedRowKeys: true,
          onSelect: (m, on) => setChosen((old) => (on ? [...old, m] : old.filter((c) => !same(c, m)))),
          hideSelectAll: true,
        }}
        columns={[
          { title: t('f.date'), width: 110, render: (_, m) => <span className="num nowrap">{m.date}</span> },
          { title: t('f.partner'), render: (_, m) => <TitleCell title={m.party || moveName(t, m)} sub={[moveName(t, m), m.code, m.reference].filter(Boolean).join(' · ')} /> },
          { title: t('f.amount'), align: 'right', render: (_, m) => <Money strong value={m.amount} /> },
        ]}
      />
      <div className="list-summary" style={{ margin: '14px 0 0' }}>
        <span>
          {t('bank.chosen')} <b>{moneyText(amountOf(total))}</b>
        </span>
        <span className={difference === 0n ? undefined : 'bad'}>
          {t('bank.difference')} <b>{moneyText(amountOf(difference))}</b>
        </span>
        {canFee ? (
          <Checkbox checked={fee} onChange={(e) => setFee(e.target.checked)}>
            {t('bank.asFee', { amount: moneyText(amountOf(-difference)) })}
          </Checkbox>
        ) : (
          difference !== 0n && <span>{t('bank.mustEqual')}</span>
        )}
      </div>
    </Modal>
  );
}

function Imports({ account, editable, onClose }: { account: Row; editable: boolean; onClose: () => void }) {
  const { t } = useI18n();
  const { modal } = App.useApp();
  const act = useAction();
  const found = useQuery({ queryKey: ['finance', 'bank', 'imports', account.id], queryFn: () => api<Row[]>('GET', `/finance/bank/imports?accountId=${account.id}`), staleTime: 0 });
  return (
    <Modal open width={680} title={t('bank.imports')} footer={null} onCancel={onClose}>
      <Table<Row>
        size="small"
        rowKey="id"
        loading={found.isPending}
        pagination={false}
        dataSource={found.data}
        columns={[
          { title: t('f.at'), width: 150, render: (_, i) => <span className="num nowrap">{new Date(i.createdAt).toLocaleString('sv').slice(0, 16)}</span> },
          { title: t('f.fileName'), render: (_, i) => <TitleCell title={i.fileName || '–'} sub={t('bank.importedBy', { n: i.added, name: i.createdByName })} /> },
          {
            width: 130,
            align: 'right',
            render: (_, i) =>
              i.status === 'VOID' ? (
                <span className="muted">{t('finance.status.VOID')}</span>
              ) : (
                editable && (
                  <Button
                    size="small"
                    danger
                    onClick={() =>
                      modal.confirm({
                        title: t('bank.voidImportTitle'),
                        content: t('bank.voidImportText'),
                        okText: t('bank.voidImport'),
                        okButtonProps: { danger: true },
                        onOk: () => act(() => api('POST', `/finance/bank/imports/${i.id}/void`, {})),
                      })
                    }
                  >
                    {t('bank.voidImport')}
                  </Button>
                )
              ),
          },
        ]}
      />
    </Modal>
  );
}
