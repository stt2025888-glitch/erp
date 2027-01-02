// 装柜计算:把几种纸箱装进柜子,算要几个柜、怎么摆。规则见 docs/customs.md
// 长度用毫米、重量用克,都是整数。

import { fromInteger, toInteger } from './fields.js';

/** 长宽高(厘米,两位小数)算出体积(立方米,六位小数),四舍五入,不经过浮点数 */
export const cartonVolume = (length: string, width: string, height: string) => fromInteger((toInteger(length, 2) * toInteger(width, 2) * toInteger(height, 2) + 500_000n) / 1_000_000n, 6);

export interface ContainerSize {
  key: string;
  /** 柜内的长、宽、高 */
  length: number;
  width: number;
  height: number;
  /** 最多装多少克 */
  payload: number;
}
/** 常见柜型的柜内尺寸和载重。每个船公司、每个柜子差一点,以实际为准。来源:赫伯罗特公布的尺寸 */
export const CONTAINER_SIZES: readonly ContainerSize[] = [
  { key: '20GP', length: 5900, width: 2352, height: 2395, payload: 28_130_000 },
  { key: '40GP', length: 12_032, width: 2352, height: 2395, payload: 28_750_000 },
  { key: '40HQ', length: 12_032, width: 2350, height: 2700, payload: 28_600_000 },
  { key: '45HQ', length: 13_556, width: 2352, height: 2700, payload: 27_700_000 },
];

export interface CartonKind {
  key: string;
  length: number;
  width: number;
  height: number;
  /** 每箱毛重 */
  weight: number;
  count: number;
  /** 最多叠几层,0 是不限 */
  layers?: number;
  /** 可以放倒:高不一定朝上 */
  tip?: boolean;
}
/** 一块摆得整整齐齐的同样的箱子:往柜门方向 nx 排,横着 ny 箱,叠 nz 层 */
export interface Block {
  key: string;
  x: number;
  y: number;
  z: number;
  /** 每箱摆好以后的长、宽、高 */
  box: readonly [number, number, number];
  nx: number;
  ny: number;
  nz: number;
}
export interface Load {
  blocks: Block[];
  /** 每种装了多少箱 */
  counts: Record<string, number>;
  cartons: number;
  /** 立方毫米 */
  volume: number;
  weight: number;
  /** 从最里面到最外面一箱的长度 */
  length: number;
}

interface Space {
  x: number;
  y: number;
  z: number;
  l: number;
  w: number;
  h: number;
  /** 这一摞下面已经有几层同样的箱子 */
  under?: { key: string; layers: number };
}
type Rank = (o: { face: number; volume: number; fits: number }) => number;

const turns = (c: CartonKind): [number, number, number][] => {
  const { length: l, width: w, height: h } = c;
  const list: [number, number, number][] = [[l, w, h], [w, l, h]];
  if (c.tip) list.push([l, h, w], [h, l, w], [w, h, l], [h, w, l]);
  return list.filter((a, i) => list.findIndex((b) => b.every((v, k) => v === a[k])) === i);
};

/** 装一个柜:从最里面开始,每次在一个空位里放一块摆得最满的箱子,再把剩下的空位切成上面、旁边和前面三块 */
function fill(size: ContainerSize, kinds: CartonKind[], rank: Rank): Load {
  const left = new Map(kinds.map((k) => [k.key, k.count]));
  const spaces: Space[] = [{ x: 0, y: 0, z: 0, l: size.length, w: size.width, h: size.height }];
  const load: Load = { blocks: [], counts: {}, cartons: 0, volume: 0, weight: 0, length: 0 };
  while (spaces.length) {
    // 先装最里面、最下面的
    spaces.sort((a, b) => a.x - b.x || a.z - b.z || a.y - b.y);
    const s = spaces.shift()!;
    let best: { k: CartonKind; box: [number, number, number]; nx: number; ny: number; nz: number; score: number } | null = null;
    for (const k of kinds) {
      const can = Math.min(left.get(k.key)!, k.weight > 0 ? Math.floor((size.payload - load.weight) / k.weight) : Infinity);
      if (can <= 0) continue;
      for (const box of turns(k)) {
        const across = Math.floor(s.w / box[1]);
        let up = Math.floor(s.h / box[2]);
        if (k.layers) up = Math.min(up, k.layers - (s.under?.key === k.key ? s.under.layers : 0));
        // 别的箱子也不压在限层的货上面
        if (s.under && s.under.key !== k.key && (kinds.find((x) => x.key === s.under!.key)?.layers ?? 0) > 0) up = 0;
        const along = Math.floor(s.l / box[0]);
        if (across < 1 || up < 1 || along < 1) continue;
        // 够摆满一面墙就摆几面墙;不够就先把高度叠满,再横着排
        let [nx, ny, nz] = [Math.min(along, Math.floor(can / (across * up))), across, up];
        if (nx === 0) {
          nx = 1;
          const tall = Math.min(across, Math.floor(can / up)) * up;
          const wide = Math.min(up, Math.floor(can / across)) * across;
          if (tall >= wide && tall > 0) ny = tall / up;
          else if (wide > 0) nz = wide / across;
          else [ny, nz] = [1, Math.min(up, can)];
          if (ny * nz > can) [ny, nz] = can >= up ? [Math.floor(can / up), up] : [1, can];
        }
        const each = box[0] * box[1] * box[2];
        const score = rank({ face: (ny * box[1] * nz * box[2]) / (s.w * s.h), volume: nx * ny * nz * each, fits: (nx * box[0]) / s.l });
        if (!best || score > best.score) best = { k, box, nx, ny, nz, score };
        // 一排里几箱横着、几箱竖着,常常能把宽度占满。这里只放横着的那几列,竖着的下一步会放进旁边的空位
        if (box[0] === box[1]) continue;
        for (let a = 1; a < across; a++) {
          const b = Math.floor((s.w - a * box[1]) / box[0]);
          if (b < 1) continue;
          const reach = Math.min(s.l, Math.floor(can / (up * (a / box[0] + b / box[1]))));
          const rows = Math.floor(reach / box[0]);
          const beside = Math.floor((rows * box[0]) / box[1]);
          if (rows < 1 || beside < 1) continue;
          const n = (rows * a + beside * b) * up;
          const mixed = rank({ face: (n * each) / (rows * box[0] * s.w * s.h), volume: n * each, fits: (rows * box[0]) / s.l });
          if (mixed > best.score) best = { k, box, nx: rows, ny: a, nz: up, score: mixed };
        }
      }
    }
    if (!best) continue;
    const { k, box, nx, ny, nz } = best;
    const [l, w, h] = [nx * box[0], ny * box[1], nz * box[2]];
    const n = nx * ny * nz;
    load.blocks.push({ key: k.key, x: s.x, y: s.y, z: s.z, box, nx, ny, nz });
    left.set(k.key, left.get(k.key)! - n);
    load.counts[k.key] = (load.counts[k.key] ?? 0) + n;
    load.cartons += n;
    load.volume += n * box[0] * box[1] * box[2];
    load.weight += n * k.weight;
    load.length = Math.max(load.length, s.x + l);
    spaces.push(
      { x: s.x, y: s.y, z: s.z + h, l, w, h: s.h - h, under: { key: k.key, layers: (s.under?.key === k.key ? s.under.layers : 0) + nz } },
      { x: s.x, y: s.y + w, z: s.z, l, w: s.w - w, h: s.h, under: s.under },
      { x: s.x + l, y: s.y, z: s.z, l: s.l - l, w: s.w, h: s.h, under: s.under },
    );
  }
  return load;
}

const RANKS: Rank[] = [
  (o) => o.face,
  (o) => o.volume,
  (o) => Math.round(o.face * 20) * 1e15 + o.volume,
  (o) => o.face * o.fits,
  (o) => o.face + o.fits * 0.3,
];
const best = (size: ContainerSize, kinds: CartonKind[]) =>
  RANKS.map((r) => fill(size, kinds, r)).reduce((a, b) => (b.volume > a.volume || (b.volume === a.volume && b.length < a.length) ? b : a));

const MAX_CONTAINERS = 50;
export interface Plan {
  size: ContainerSize;
  loads: Load[];
  /** 装不进去的:箱子比柜子大,或者太重。正常是空的 */
  rest: Record<string, number>;
}
/** 都用同一种柜,一个装满再装下一个 */
export function planLoad(size: ContainerSize, kinds: CartonKind[]): Plan {
  let todo = kinds.filter((k) => k.count > 0);
  const loads: Load[] = [];
  while (todo.length && loads.length < MAX_CONTAINERS) {
    const load = best(size, todo);
    if (load.cartons === 0) break;
    loads.push(load);
    todo = todo.map((k) => ({ ...k, count: k.count - (load.counts[k.key] ?? 0) })).filter((k) => k.count > 0);
  }
  return { size, loads, rest: Object.fromEntries(todo.map((k) => [k.key, k.count])) };
}

/** 装得多满:体积和重量里占得多的那个,百分数 */
export const filled = (size: ContainerSize, load: Load) => {
  const volume = Math.round((load.volume / (size.length * size.width * size.height)) * 100);
  const weight = Math.round((load.weight / size.payload) * 100);
  return { volume, weight };
};

/** 每种柜各要几个。最后一个没装多少时,看看能不能换成小一点的柜 */
export function comparePlans(kinds: CartonKind[], sizes: readonly ContainerSize[] = CONTAINER_SIZES) {
  return sizes.map((size) => {
    const plan = planLoad(size, kinds);
    const end = plan.loads.at(-1);
    const smaller =
      end && plan.loads.length > 0 && Object.keys(plan.rest).length === 0
        ? sizes.find((s) => s.length * s.width * s.height < size.length * size.width * size.height && fits(s, kinds, end))
        : undefined;
    return { ...plan, smaller: smaller?.key ?? null };
  });
}
function fits(size: ContainerSize, kinds: CartonKind[], load: Load) {
  const inside = kinds.flatMap((k) => (load.counts[k.key] ? [{ ...k, count: load.counts[k.key]! }] : []));
  return load.volume <= size.length * size.width * size.height && load.weight <= size.payload && best(size, inside).cartons === load.cartons;
}
