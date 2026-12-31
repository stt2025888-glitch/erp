import dayjs from 'dayjs';
import { Link } from 'react-router';

// 汇总页共用的图:大数字、圆环、每月柱形。只用一种颜色,数字直接写在旁边。

/** 一个大数字,能点进列表看明细 */
export function Stat({ value, name, to, late }: { value: React.ReactNode; name: string; to?: string; late?: boolean }) {
  const content = (
    <>
      <b>{value}</b>
      {name}
    </>
  );
  const className = `stat${late ? ' late' : ''}`;
  return to ? <Link className={className} to={to}>{content}</Link> : <div className={className}>{content}</div>;
}

/** 比例圆环 */
export function Ring({ share, text, name }: { share: number; text: string; name: string }) {
  const length = 2 * Math.PI * 46;
  return (
    <div className="ring">
      <svg viewBox="0 0 108 108" aria-hidden>
        <circle cx="54" cy="54" r="46" />
        {share > 0 && <circle className="value" cx="54" cy="54" r="46" strokeDasharray={`${length * share} ${length}`} transform="rotate(-90 54 54)" />}
      </svg>
      <span>
        <b className="num">{text}</b>
        {name}
      </span>
    </div>
  );
}

/** 没有资料的月份也要占一格。至少显示 12 个月,最多 24 个月 */
export function everyMonth<M extends { month: string }>(list: M[], today: string, empty: (month: string) => M): M[] {
  const found = new Map(list.map((m) => [m.month, m]));
  const last = [today.slice(0, 7), list.at(-1)?.month ?? ''].sort().at(-1)!;
  const result: M[] = [];
  for (let d = dayjs(`${last}-01`); result.length < 24; d = d.subtract(1, 'month')) {
    const month = d.format('YYYY-MM');
    if (result.length >= 12 && month < (list[0]?.month ?? last)) break;
    result.unshift(found.get(month) ?? empty(month));
  }
  return result;
}

export interface MonthBar {
  month: string;
  value: number;
  label: React.ReactNode;
  hint: string;
  to: string;
}
export function MonthChart({ title, months }: { title: string; months: MonthBar[] }) {
  const most = Math.max(1, ...months.map((m) => m.value));
  return (
    <section className="panel panel-pad chart-months">
      <h2>{title}</h2>
      <div className="columns">
        {months.map((m) => (
          <Link key={m.month} to={m.to} title={m.hint}>
            {m.label}
            <i style={{ height: `${(m.value / most) * 84}%` }} />
          </Link>
        ))}
      </div>
      <div className="column-names" aria-hidden>
        {months.map((m) => (
          <span className="num" key={m.month}>
            <i>{m.month.slice(2, 5)}</i>
            {m.month.slice(5)}
          </span>
        ))}
      </div>
    </section>
  );
}
