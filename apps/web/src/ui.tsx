import { useI18n } from './i18n';

// 各页面共用的小组件。新模块直接用这些,不要另写样式。

/** 页面标题行:左边标题和说明,右边主要操作 */
export function PageHead({
  title,
  note,
  children,
}: {
  title: string;
  note?: React.ReactNode;
  children?: React.ReactNode;
}) {
  return (
    <div className="page-head">
      <div>
        <h1>{title}</h1>
        {note !== undefined && <span className="muted">{note}</span>}
      </div>
      {children}
    </div>
  );
}

/** 同一个名称永远得到同一种颜色 */
const tone = (text: string) => [...text].reduce((sum, c) => sum + c.charCodeAt(0), 0) % 6;

export function Monogram({ text, round }: { text: string; round?: boolean }) {
  return (
    <span className={`monogram tone-${tone(text)}${round ? ' round' : ''}`} aria-hidden>
      {(text.trim()[0] ?? '?').toUpperCase()}
    </span>
  );
}

/** 列表第一栏:名称在上,编号在下 */
export function TitleCell({ title, sub, mark }: { title: string; sub?: string; mark?: boolean }) {
  return (
    <span className="title-cell">
      {mark && <Monogram text={title} />}
      <span>
        <b>{title}</b>
        {sub && <small className="num">{sub}</small>}
      </span>
    </span>
  );
}

export function Person({ name }: { name?: string }) {
  if (!name) return null;
  return (
    <span className="person">
      <Monogram text={name} round />
      {name}
    </span>
  );
}

export function StatusTag({ active, voidable }: { active: boolean; voidable?: boolean }) {
  const { t } = useI18n();
  const label = active ? (voidable ? 'ui.valid' : 'ui.active') : voidable ? 'ui.voided' : 'ui.inactive';
  return <span className={`status ${active ? 'on' : 'off'}`}>{t(label)}</span>;
}

/** 首页横幅和登录页共用的背景:港口之间的航线 */
export function RouteLines() {
  const ports = [
    [60, 210],
    [190, 120],
    [330, 190],
    [470, 90],
    [610, 170],
    [740, 60],
  ] as const;
  return (
    <svg className="route-lines" viewBox="0 0 800 260" preserveAspectRatio="xMaxYMid slice" aria-hidden>
      {Array.from({ length: 13 }, (_, row) =>
        Array.from({ length: 40 }, (_, col) => (
          <circle key={`${row}-${col}`} cx={col * 20 + 10} cy={row * 20 + 10} r="1" fill="#fff" opacity="0.13" />
        )),
      )}
      {ports.slice(1).map(([x, y], i) => {
        const [px, py] = ports[i]!;
        const lift = Math.min(y, py) - 55;
        return (
          <path
            key={x}
            d={`M${px} ${py} Q${(x + px) / 2} ${lift} ${x} ${y}`}
            fill="none"
            stroke={i === 3 ? '#e2b25a' : '#7fb0e6'}
            strokeWidth="1.5"
            strokeDasharray={i === 3 ? undefined : '4 5'}
            opacity={i === 3 ? 0.95 : 0.6}
          />
        );
      })}
      {ports.map(([x, y], i) => (
        <g key={x}>
          <circle cx={x} cy={y} r="8" fill={i === 3 || i === 4 ? '#e2b25a' : '#7fb0e6'} opacity="0.22" />
          <circle cx={x} cy={y} r="3" fill={i === 3 || i === 4 ? '#e2b25a' : '#cfe3f8'} />
        </g>
      ))}
    </svg>
  );
}
