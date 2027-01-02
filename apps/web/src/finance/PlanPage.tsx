import { Select, Table } from 'antd';
import { Link } from 'react-router';
import type { Row } from '../api';
import { isKey, useI18n, type Key } from '../i18n';
import { ListPage, type ListTools } from '../ListPage';
import { signed } from '../stock/common';
import { TitleCell } from '../ui';
import { Money } from './common';
import { whole } from './OverviewPage';

interface Slot {
  key: string;
  from: string | null;
  to: string | null;
  income: { currencyCode: string; amount: string }[];
  spend: { currencyCode: string; amount: string }[];
  incomeExpected: string;
  spendExpected: string;
  incomeBase: string;
  spendBase: string;
  net: string;
  running: string;
}

/** 采购单、费用和订单分别打开哪一页 */
const target = (r: Row) => (r.side === 'IN' ? `/orders?open=${r.id}&tab=receipts` : `/${r.code.startsWith('PO') ? 'purchase-orders' : 'expenses'}?open=${r.id}`);

/** 收付款计划:接下来每个星期要收多少、要付多少,钱够不够 */
export function PlanPage() {
  const { t } = useI18n();
  return (
    <ListPage
      title={t('money-plan')}
      name={t('plan.name')}
      emptyText={t('plan.empty')}
      url="/finance/plan"
      search={t('plan.search')}
      rowId={(r) => r.key}
      tools={({ data }) => data && <span className="muted hide-small">{t('plan.note', { base: data.baseCurrencyCode })}</span>}
      top={(tools) => tools.data && <Weeks {...tools} data={tools.data} />}
      status={{ label: t('plan.all'), options: [{ value: 'IN', label: t('plan.IN') }, { value: 'OUT', label: t('plan.OUT') }] }}
      filters={({ data, params, change }) => (
        <Select
          aria-label={t('plan.when')}
          style={{ width: 200 }}
          value={params.get('slot') ?? ''}
          onChange={(slot) => change({ slot })}
          options={[{ value: '', label: t('plan.allWeeks') }, ...((data?.slots ?? []) as Slot[]).map((s) => ({ value: s.key, label: slotName(t, s) }))]}
        />
      )}
      columns={() => [
        { title: t('f.date'), width: 120, render: (_, r) => <span className={`num nowrap${r.slot === 'LATE' ? ' negative' : ''}`}>{r.date}</span> },
        { title: t('f.partner'), render: (_, r) => <TitleCell mark title={r.party} sub={r.customerRef} /> },
        { title: t('f.documentCode'), width: 150, render: (_, r) => <Link to={target(r)}>{r.code}</Link> },
        { title: t('f.type'), width: 130, render: (_, r) => <span className="code-chip">{t(`plan.kind.${r.kind}` as Key)}</span> },
        { title: t('plan.income'), align: 'right', width: 180, render: (_, r) => r.side === 'IN' && <Money strong value={r.amount} currency={r.currencyCode} /> },
        { title: t('plan.spend'), align: 'right', width: 180, render: (_, r) => r.side === 'OUT' && <Money strong value={r.amount} currency={r.currencyCode} /> },
      ]}
    />
  );
}

const slotName = (t: ReturnType<typeof useI18n>['t'], s: Slot) => {
  const key = `plan.slot.${s.key}`;
  const range = s.from && t('plan.week', { from: s.from.slice(5), to: s.to!.slice(5) });
  return isKey(key) ? [t(key), range].filter(Boolean).join(' · ') : range!;
};

/** 每个星期一行。Number() 只用来画长短 */
function Weeks({ data, params, change }: ListTools & { data: Row }) {
  const { t } = useI18n();
  const base = data.baseCurrencyCode as string;
  const slots = data.slots as Slot[];
  const most = Math.max(1, ...slots.flatMap((s) => [Number(s.incomeBase), Number(s.spendBase)]));
  const amounts = (list: Slot['income'], expected: string) =>
    list.length === 0 ? (
      <span className="muted">–</span>
    ) : (
      <span className="num nowrap">
        {list.map((x, i) => (
          <span key={x.currencyCode}>
            {i > 0 && ' + '}
            {whole(x.amount)} <small className="muted">{x.currencyCode}</small>
          </span>
        ))}
        {!/^0\.?0*$/.test(expected) && <small className="muted block">{t('plan.estimate', { amount: whole(expected), base })}</small>}
      </span>
    );
  const sum = (v: string) => <span className={`num nowrap${v.startsWith('-') ? ' negative' : ''}`}>{signed(v.split('.')[0]!.replace(/^-0$/, '0'))}</span>;
  return (
    <div className="panel plan-weeks">
      <Table<Slot>
        className="clickable"
        size="small"
        rowKey="key"
        pagination={false}
        scroll={{ x: 'max-content' }}
        dataSource={slots}
        title={
          data.cash === null
            ? undefined
            : () => (
                <span>
                  {t('plan.cash')} <b className="num">{whole(data.cash)}</b> <span className="muted">{base}</span>
                </span>
              )
        }
        rowClassName={(s) => (params.get('slot') === s.key ? 'chosen' : '')}
        onRow={(s) => ({ onClick: () => change({ slot: params.get('slot') === s.key ? null : s.key }) })}
        columns={[
          {
            title: t('plan.when'),
            render: (_, s) => {
              const key = `plan.slot.${s.key}`;
              const range = s.from && t('plan.week', { from: s.from.slice(5), to: s.to!.slice(5) });
              return (
                <span className="nowrap">
                  {isKey(key) ? <b className={s.key === 'LATE' && s.income.length + s.spend.length > 0 ? 'negative' : undefined}>{t(key)}</b> : <span className="num">{range}</span>}
                  {isKey(key) && range && <small className="muted num"> {range}</small>}
                </span>
              );
            },
          },
          { title: t('plan.income'), align: 'right', render: (_, s) => amounts(s.income, s.incomeExpected) },
          { title: t('plan.spend'), align: 'right', render: (_, s) => amounts(s.spend, s.spendExpected) },
          {
            title: (
              <span className="two-legend">
                <i className="in" /> {t('plan.income')} <i className="out" /> {t('plan.spend')}
              </span>
            ),
            width: '24%',
            render: (_, s) => (
              <span className="two-bars" aria-hidden>
                <i className="in" style={{ width: `${(Number(s.incomeBase) / most) * 100}%` }} title={`${t('plan.income')} ${whole(s.incomeBase)} ${base}`} />
                <i className="out" style={{ width: `${(Number(s.spendBase) / most) * 100}%` }} title={`${t('plan.spend')} ${whole(s.spendBase)} ${base}`} />
              </span>
            ),
          },
          { title: t('plan.net', { base }), align: 'right', render: (_, s) => sum(s.net) },
          { title: t('plan.running', { base }), align: 'right', render: (_, s) => <b>{sum(s.running)}</b> },
        ]}
      />
      <p className="muted plan-hint">
        {t('plan.hint')} {data.cash === null && t('plan.noCash')}
        {data.noRate.length > 0 && <b className="negative"> {t('plan.noRate', { codes: data.noRate.join(', ') })}</b>}
      </p>
    </div>
  );
}
