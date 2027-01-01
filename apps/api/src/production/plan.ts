import { addDays, D } from '../decimal.js';

// 排程的算法,不碰数据库。规则见 docs/production.md。数量用 Decimal,时间折成整数分钟

export interface Center {
  id: string;
  /** 每天能做多少分钟 */
  minutes: number;
  rest: string;
}
export interface PlannedOperation {
  id: string;
  outsourced: boolean;
  /** 还要做多少(外加工是还没收回的) */
  remaining: D;
  /** 已经开始做了,准备时间不再算 */
  started: boolean;
  /** 已经发给加工厂、还没收回的,和最近一次发出的日期 */
  outside: D;
  sentOn: string | null;
  dueDate: string | null;
  centerId: string | null;
  unitMinutes: D | null;
  setupMinutes: D;
  outsideDays: number | null;
  notBefore: string | null;
}
export interface PlannedOrder {
  id: string;
  productId: string;
  /** 还要入库多少 */
  remaining: D;
  operations: PlannedOperation[];
  materials: { id: string; productId: string; left: D; operationId: string | null }[];
}
export interface OperationResult {
  id: string;
  start: string;
  end: string;
  minutes: number;
  days: { date: string; minutes: number }[];
  /** 没有填工时或天数,时间是猜的 */
  guess: boolean;
}
export interface OrderResult {
  id: string;
  start: string;
  end: string;
  operations: OperationResult[];
  /** 料什么时候到齐;null 是现在就齐 */
  materialsOn: string | null;
  /** 没有库存、也没有在途和在做的料 */
  short: { materialId: string; quantity: D }[];
}
interface Arrival {
  date: string;
  quantity: D;
}

/** 没有填天数的外加工按 7 天 */
export const DEFAULT_OUTSIDE_DAYS = 7;
/** 最远排到两年后,免得产能太小时一直排下去 */
const LIMIT = 730;

const weekday = (date: string) => new Date(`${date}T00:00:00Z`).getUTCDay();
const later = (...dates: (string | null)[]) => dates.reduce<string>((a, b) => (b && b > a ? b : a), '');

/**
 * 按给定的顺序一张一张排:前面的先占产能和用料。每道工序从上一道做完的那天、料到的那天和今天里最晚的一天开始,
 * 每天占用工作中心还空着的时间,占满了就排到下一个工作日。
 */
export function planOrders(
  orders: PlannedOrder[],
  centers: Map<string, Center>,
  calendar: Map<string, string>,
  stock: Map<string, D>,
  incoming: Map<string, Arrival[]>,
  today: string,
) {
  const limit = addDays(today, LIMIT);
  const working = (date: string, rest: string) => {
    const special = calendar.get(date);
    if (special) return special === 'WORK';
    const day = weekday(date);
    return rest === 'NONE' || (day !== 0 && !(rest === 'WEEKEND' && day === 6));
  };
  const nextWorking = (from: string, rest: string) => {
    let date = from;
    while (!working(date, rest) && date < limit) date = addDays(date, 1);
    return date;
  };

  const booked = new Map<string, Map<string, number>>();
  const book = (center: Center, from: string, minutes: number) => {
    const taken = booked.get(center.id) ?? new Map<string, number>();
    booked.set(center.id, taken);
    const days: { date: string; minutes: number }[] = [];
    let left = minutes;
    for (let date = from; left > 0; date = addDays(date, 1)) {
      const free = working(date, center.rest) ? center.minutes - (taken.get(date) ?? 0) : 0;
      if (free <= 0 && date < limit) continue;
      const use = date >= limit ? left : Math.min(free, left);
      taken.set(date, (taken.get(date) ?? 0) + use);
      days.push({ date, minutes: use });
      left -= use;
    }
    return days;
  };

  // 用料先拿库存,再等在途的,先到的先用
  const pool = new Map(stock);
  const arrivals = new Map([...incoming].map(([id, list]) => [id, list.map((a) => ({ ...a })).sort((a, b) => a.date.localeCompare(b.date))]));
  const take = (productId: string, quantity: D) => {
    const have = D.max(pool.get(productId) ?? 0, 0);
    const fromStock = D.min(have, quantity);
    pool.set(productId, have.minus(fromStock));
    let left = quantity.minus(fromStock);
    let date: string | null = null;
    for (const a of arrivals.get(productId) ?? []) {
      if (left.isZero()) break;
      const use = D.min(a.quantity, left);
      if (use.isZero()) continue;
      a.quantity = a.quantity.minus(use);
      left = left.minus(use);
      date = later(a.date, today);
    }
    return { date, left };
  };

  const results = new Map<string, OrderResult>();
  const working_ = new Set<string>();
  const makers = new Map<string, PlannedOrder[]>();
  for (const o of orders) makers.set(o.productId, [...(makers.get(o.productId) ?? []), o]);

  const run = (order: PlannedOrder) => {
    if (results.has(order.id) || working_.has(order.id)) return;
    working_.add(order.id);
    const pending = order.operations.filter((o) => o.remaining.greaterThan(0));
    const readyAt = new Map<string, string>();
    let materialsOn: string | null = null;
    const short: OrderResult['short'] = [];
    for (const m of order.materials) {
      if (!m.left.greaterThan(0)) continue;
      // 用到的半成品如果也在做,先排它
      if (m.left.greaterThan(pool.get(m.productId) ?? 0)) for (const maker of makers.get(m.productId) ?? []) run(maker);
      const { date, left } = take(m.productId, m.left);
      if (left.greaterThan(0)) short.push({ materialId: m.id, quantity: left });
      if (!date) continue;
      materialsOn = later(materialsOn, date);
      const at = pending.find((o) => o.id === m.operationId)?.id ?? pending[0]?.id ?? '';
      readyAt.set(at, later(readyAt.get(at) ?? null, date));
    }

    let ready = today;
    const operations: OperationResult[] = [];
    for (const o of pending) {
      const from = later(ready, readyAt.get(o.id) ?? null, o.notBefore);
      let result: Omit<OperationResult, 'id'>;
      if (o.outsourced) {
        const days = o.outsideDays ?? DEFAULT_OUTSIDE_DAYS;
        const guess = o.outsideDays === null && !o.dueDate;
        const back = (start: string) => (o.dueDate && o.dueDate >= start ? o.dueDate : addDays(start, days));
        const sent = o.outside.greaterThan(0) && o.sentOn;
        const ends = [sent ? later(back(o.sentOn!), today) : null, o.remaining.greaterThan(o.outside) ? back(from) : null];
        result = { start: sent ? o.sentOn! : from, end: later(...ends), minutes: 0, days: [], guess };
      } else {
        const center = o.centerId ? centers.get(o.centerId) : undefined;
        if (center && o.unitMinutes) {
          const minutes = Number(o.remaining.times(o.unitMinutes).plus(o.started ? 0 : o.setupMinutes).ceil().toFixed(0));
          const days = book(center, from, minutes);
          result = { start: days[0]!.date, end: days.at(-1)!.date, minutes, days, guess: false };
        } else {
          // 不知道要多久:当作一个工作日,不占产能
          const date = nextWorking(from, center?.rest ?? 'SUN');
          result = { start: date, end: date, minutes: 0, days: [], guess: true };
        }
      }
      operations.push({ id: o.id, ...result });
      ready = result.end;
    }
    const last = pending.length === 0 ? later(readyAt.get('') ?? null, today) : ready;
    const result = { id: order.id, start: operations[0]?.start ?? last, end: last, operations, materialsOn, short };
    results.set(order.id, result);
    if (order.remaining.greaterThan(0)) arrivals.set(order.productId, [...(arrivals.get(order.productId) ?? []), { date: last, quantity: order.remaining }].sort((a, b) => a.date.localeCompare(b.date)));
    working_.delete(order.id);
  };
  orders.forEach(run);
  return { results, booked, working };
}
