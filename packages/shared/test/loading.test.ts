import { describe, expect, it } from 'vitest';
import { cartonVolume, comparePlans, CONTAINER_SIZES, filled, planLoad, type CartonKind, type Load } from '../src/index.js';

const size = (key: string) => CONTAINER_SIZES.find((s) => s.key === key)!;
const carton = (key: string, length: number, width: number, height: number, weight: number, count: number, extra: Partial<CartonKind> = {}): CartonKind => ({ key, length, width, height, weight, count, ...extra });
/** 不出柜、不重叠、不悬空、不超重 */
function check(s: (typeof CONTAINER_SIZES)[number], load: Load) {
  const list = load.blocks.map((b) => ({ ...b, X: b.x + b.nx * b.box[0], Y: b.y + b.ny * b.box[1], Z: b.z + b.nz * b.box[2] }));
  expect(load.weight).toBeLessThanOrEqual(s.payload);
  list.forEach((a, i) => {
    expect(a.X <= s.length && a.Y <= s.width && a.Z <= s.height).toBe(true);
    if (a.z > 0) expect(list.some((u) => u.Z === a.z && u.x <= a.x && u.y <= a.y && u.X >= a.X && u.Y >= a.Y)).toBe(true);
    for (const b of list.slice(0, i)) expect(a.x < b.X && b.x < a.X && a.y < b.Y && b.y < a.Y && a.z < b.Z && b.z < a.Z).toBe(false);
  });
}

describe('装柜计算', () => {
  it('厘米算出立方米,四舍五入到六位', () => {
    expect(cartonVolume('60', '40', '50.5')).toBe('0.1212');
    expect(cartonVolume('33.33', '33.33', '33.33')).toBe('0.037026');
  });

  it('一种箱子横竖搭配把宽度占满:1150 箱 50×40×30 一个 40HQ 就够', () => {
    const plans = comparePlans([carton('A', 500, 400, 300, 12_000, 1150)]);
    expect(plans.map((p) => [p.size.key, p.loads.length])).toEqual([['20GP', 3], ['40GP', 2], ['40HQ', 1], ['45HQ', 1]]);
    expect(plans[2]!.loads[0]!.cartons).toBe(1150);
    expect(filled(size('40HQ'), plans[2]!.loads[0]!).volume).toBe(90);
    plans.forEach((p) => p.loads.forEach((l) => check(p.size, l)));
    // 40GP 的第二个没装多少,换小柜就行
    expect(plans[1]!.smaller).toBe('20GP');
  });

  it('重的货按重量限,每箱 50 公斤的 20GP 装 562 箱', () => {
    const plan = planLoad(size('20GP'), [carton('A', 400, 300, 200, 50_000, 1000)]);
    expect(plan.loads.map((l) => l.cartons)).toEqual([562, 438]);
  });

  it('限层数、不能放倒、比柜子大的', () => {
    const flat = planLoad(size('40HQ'), [carton('A', 1000, 1000, 1200, 1000, 100, { layers: 1 })]);
    expect(flat.loads[0]!.blocks.every((b) => b.z === 0 && b.nz === 1)).toBe(true);
    // 2.8 米高的竖着进不去,可以放倒才装得下
    const tall = carton('T', 500, 500, 2800, 1000, 1);
    expect(planLoad(size('40HQ'), [tall])).toMatchObject({ loads: [], rest: { T: 1 } });
    expect(planLoad(size('40HQ'), [{ ...tall, tip: true }])).toMatchObject({ rest: {}, loads: [{ cartons: 1 }] });
  });

  it('随机的箱子:总数对得上,不出柜、不重叠、不悬空', () => {
    let seed = 20270102;
    const random = (a: number, b: number) => {
      seed = (seed * 48_271) % 2_147_483_647;
      return a + (seed % (b - a + 1));
    };
    for (let i = 0; i < 60; i++) {
      const kinds = Array.from({ length: random(1, 7) }, (_, n) =>
        carton(`K${n}`, random(150, 1200), random(150, 900), random(100, 900), random(500, 60_000), random(1, 600), { layers: random(0, 3) === 0 ? random(1, 5) : 0, tip: random(0, 4) === 0 }),
      );
      const plan = planLoad(CONTAINER_SIZES[i % 4]!, kinds);
      plan.loads.forEach((l) => check(plan.size, l));
      for (const k of kinds) expect(plan.loads.reduce((n, l) => n + (l.counts[k.key] ?? 0), 0) + (plan.rest[k.key] ?? 0)).toBe(k.count);
    }
  });
});
