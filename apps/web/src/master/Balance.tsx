import { useQuery } from '@tanstack/react-query';
import { api, useCan, type Row } from '../api';
import { useI18n } from '../i18n';
import { grouped } from '../ui';

/** 客户还没付的钱、已经过期的和信用额度占用。brief 放在报价单和订单的客户下面 */
export function Balance({ id, brief }: { id: string; brief?: boolean }) {
  const { t } = useI18n();
  const allowed = useCan()('order.view');
  const { data } = useQuery({ queryKey: ['balance', id], queryFn: () => api('GET', `/sales-receipts/balance/${id}`), enabled: allowed });
  if (!data || (!data.credit && data.totals.length === 0 && !data.hold && data.habit.times === 0)) return null;
  const { totals, credit, habit, hold } = data;
  const sum = (field: string, rows: Row[]) => rows.map((x) => `${grouped(x[field])} ${x.currencyCode}`).join(' + ');
  const late = totals.filter((x: Row) => x.overdue !== '0');
  const values = credit && { limit: grouped(credit.limit), used: grouped(credit.used ?? ''), currency: credit.currencyCode };
  const lines = (
    <>
      {hold && <b className="late">{t('hold.now', { reason: hold })}</b>}
      {totals.length > 0 && <b>{t('balance.outstanding', { amount: sum('outstanding', totals) })}</b>}
      {late.length > 0 && <span className="late">{t('sales.overdueShort', { amount: sum('overdue', late) })}</span>}
      {credit && <span className={credit.over ? 'late' : 'muted'}>{t(credit.used === null ? 'sales.creditNoRate' : credit.over ? 'balance.over' : 'balance.credit', values)}</span>}
      {habit.times > 0 && (
        <span className={habit.late * 2 > habit.times ? 'late' : 'muted'}>
          {t(habit.late ? 'balance.habit' : 'balance.onTime', { n: habit.times, late: habit.late, average: habit.average ?? '', longest: habit.longest ?? '' })}
        </span>
      )}
    </>
  );
  return brief ? <div className="balance-brief num">{lines}</div> : <section className="form-card balance num">{lines}</section>;
}
