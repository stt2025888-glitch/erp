import { BlockOutlined, ContainerOutlined, ExperimentOutlined, GiftOutlined, PlusOutlined } from '@ant-design/icons';
import { Button } from 'antd';
import dayjs from 'dayjs';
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
export function TitleCell({ title, sub, mark }: { title: React.ReactNode; sub?: React.ReactNode; mark?: React.ReactNode }) {
  return (
    <span className="title-cell">
      {mark === true ? <Monogram text={String(title)} /> : mark}
      <span>
        <b>{title}</b>
        {sub && <small className="num">{sub}</small>}
      </span>
    </span>
  );
}

const PRODUCT_MARKS: Record<string, [number, React.ReactNode]> = {
  FINISHED: [0, <GiftOutlined />],
  SEMI: [5, <BlockOutlined />],
  MATERIAL: [2, <ExperimentOutlined />],
  PACKAGING: [3, <ContainerOutlined />],
};

/** 产品的小图标。有图片就用图片,没有时成品、半成品、原料、包装材料各一种颜色,到处都一样 */
export function ProductMark({ type, imageId }: { type: string; imageId?: string | null }) {
  if (imageId) return <img className="monogram" src={`/api/product-images/${imageId}`} alt="" loading="lazy" />;
  const [color, icon] = PRODUCT_MARKS[type] ?? PRODUCT_MARKS.MATERIAL!;
  return (
    <span className={`monogram tone-${color}`} aria-hidden>
      {icon}
    </span>
  );
}

/** 列表没有内容时:说明原因,并给出下一步 */
export function EmptyList({
  name,
  title,
  text,
  filtered,
  onNew,
  onClear,
}: {
  name: string;
  /** “还没有……”说不通时,例如“都办完了” */
  title?: string;
  text?: string;
  filtered: boolean;
  /** 没有新建权限时不传 */
  onNew?: () => void;
  onClear: () => void;
}) {
  const { t } = useI18n();
  return (
    <div className="empty">
      <svg width="132" height="84" viewBox="0 0 132 84" fill="none" aria-hidden>
        <path d="M8 66q10-7 20 0t20 0 20 0 20 0 20 0 16 0" stroke="#c9d8ea" strokeWidth="2" strokeLinecap="round" />
        <path d="M24 76q10-6 20 0t20 0 20 0 20 0" stroke="#e1e9f3" strokeWidth="2" strokeLinecap="round" />
        <path d="M26 46h80l-9 17H36z" fill="#dbe7f5" />
        <rect x="38" y="30" width="16" height="14" rx="2" fill="#8fb4de" />
        <rect x="57" y="30" width="16" height="14" rx="2" fill="#e2b25a" />
        <rect x="76" y="30" width="16" height="14" rx="2" fill="#b9cfe8" />
        <rect x="57" y="13" width="16" height="14" rx="2" fill="#b9cfe8" />
      </svg>
      <b>{filtered ? t('ui.noMatch') : (title ?? t('ui.emptyTitle', { name }))}</b>
      <span className="muted">{filtered ? t('ui.noMatchText') : (text ?? t(onNew ? 'ui.emptyText' : 'ui.emptyReadOnly'))}</span>
      {filtered ? (
        <Button onClick={onClear}>{t('ui.clearFilters')}</Button>
      ) : (
        onNew && (
          <Button icon={<PlusOutlined />} onClick={onNew}>
            {t('ui.addFirst')}
          </Button>
        )
      )}
    </div>
  );
}

/** 资料卡里的一格:上面是名称,下面是内容。没有内容就不显示 */
export function Info({ label, wide, children }: { label: string; wide?: boolean; children?: React.ReactNode }) {
  if (children === null || children === undefined || children === '') return null;
  return (
    <div className={wide ? 'wide' : undefined}>
      <dt>{label}</dt>
      <dd>{children}</dd>
    </div>
  );
}

/** 千分位。直接处理字符串,不经过浮点数 */
export const grouped = (value: string) => {
  const [whole = '', fraction] = value.split('.');
  return whole.replace(/\B(?=(\d{3})+$)/g, ',') + (fraction ? `.${fraction}` : '');
};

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

/** 离期限还有几天:快到期用金色,超期用红色 */
export function DaysLeft({ date }: { date: string }) {
  const { t } = useI18n();
  const left = dayjs(date).diff(dayjs().format('YYYY-MM-DD'), 'day');
  return (
    <span className={`due num nowrap${left < 0 ? ' late' : left <= 2 ? ' soon' : ''}`} title={date}>
      {left < 0 ? t('quality.overdue', { n: -left }) : left === 0 ? t('quality.dueToday') : t('quality.daysLeft', { n: left })}
    </span>
  );
}
