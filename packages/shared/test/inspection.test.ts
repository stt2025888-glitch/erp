import { describe, expect, it } from 'vitest';
import { samplingPlan, suggestResult } from '../src/index.js';

describe('抽样标准 GB/T 2828.1', () => {
  // 对照标准的表 1 和表 2-A
  it.each([
    [1000, 'II', '2.5', '4.0', ['J', 80, 5, 7]],
    [3200, 'II', '2.5', '4.0', ['K', 125, 7, 10]],
    [3201, 'II', '1.0', '2.5', ['L', 200, 5, 10]],
    [500, 'II', '1.0', '6.5', ['H', 50, 1, 7]],
    [1200, 'I', '2.5', '4.0', ['G', 32, 2, 3]],
    [5000, 'III', '0.65', '1.5', ['M', 315, 5, 10]],
    [100_000, 'S-4', '2.5', '4.0', ['J', 80, 5, 7]],
    [1000, 'S-2', '4.0', '6.5', ['D', 8, 1, 1]],
    [600_000, 'II', '4.0', '6.5', ['Q', 1250, 21, 21]],
  ] as const)('%i 件,水平 %s,AQL %s / %s', (lot, level, major, minor, [letter, size, a, b]) => {
    const p = samplingPlan(lot, level, major, minor);
    // 字码 Q 在 AQL 4.0 是 ↑,用上面第一个(M,接收 21);样本量也跟着变
    if (lot === 600_000) expect([p.letter, p.sampleSize, p.major]).toEqual(['M', 315, 21]);
    else expect([p.letter, p.sampleSize, p.major, p.minor, p.critical]).toEqual([letter, size, a, b, 0]);
  });

  it('箭头指向别的样本量时,两类按大的抽;样本不小于批量就是全检', () => {
    // 批量 80 是字码 E:AQL 2.5 向下用 F(20 件,接收 1),AQL 4.0 在 F 是 2
    expect(samplingPlan(80, 'II', '2.5', '4.0')).toMatchObject({ letter: 'F', sampleSize: 20, major: 1, minor: 2 });
    expect(samplingPlan(4, 'II', '2.5', '4.0')).toMatchObject({ sampleSize: 4, major: 0, minor: 0 });
    expect(samplingPlan(300.5, 'FULL', '2.5', '4.0')).toMatchObject({ sampleSize: 301, major: 0, minor: 0 });
    expect(samplingPlan(2000, 'II', '0', '0')).toMatchObject({ sampleSize: 125, major: 0, minor: 0 });
  });

  it('致命缺陷一个都不行,检查项目有一项不行也不合格', () => {
    const base = { acceptMajor: 2, acceptMinor: 3, checks: [{ result: 'OK' }, { result: 'NA' }] };
    const d = (severity: string, quantity: number) => ({ severity, quantity });
    expect(suggestResult({ ...base, defects: [d('MAJOR', 1), d('MAJOR', 1), d('MINOR', 3)] })).toEqual({ critical: 0, major: 2, minor: 3, result: 'PASS' });
    expect(suggestResult({ ...base, defects: [d('MAJOR', 3)] }).result).toBe('FAIL');
    expect(suggestResult({ ...base, defects: [d('CRITICAL', 1)] }).result).toBe('FAIL');
    expect(suggestResult({ ...base, defects: [], checks: [{ result: 'NG' }] }).result).toBe('FAIL');
  });
});
