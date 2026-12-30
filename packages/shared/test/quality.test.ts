import { describe, expect, it } from 'vitest';
import {
  missingForSolution,
  QUALITY_ACTIONS,
  QUALITY_FLOW,
  QUALITY_STATUSES,
  qualityFeedbackSchema,
  qualitySolutionSchema,
} from '../src/index.js';

const uuid = '0199f0a0-0000-7000-8000-000000000001';
const feedback = {
  date: '2026-12-30',
  customerId: uuid,
  defectTypeId: uuid,
  severity: 'MAJOR',
  title: '杯盖漏水',
  description: '倒置后漏水',
};

describe('质量反馈', () => {
  it('没填的内容保存为空,数量不经过浮点数', () => {
    expect(qualityFeedbackSchema.parse(feedback)).toMatchObject({ orderId: null, productId: null, quantity: null, batchNo: '' });
    expect(qualityFeedbackSchema.parse({ ...feedback, quantity: '12345678901234.5678' }).quantity).toBe('12345678901234.5678');
    for (const quantity of ['0', '-1', '1.23456']) {
      expect(qualityFeedbackSchema.safeParse({ ...feedback, quantity }).success, quantity).toBe(false);
    }
  });

  it('提交方案前要有原因、责任归类和解决方案', () => {
    const paths = (v: object) => missingForSolution(qualitySolutionSchema.parse(v)).map((m) => m.path);
    expect(paths({})).toEqual(['rootCause', 'causeType', 'corrective']);
    expect(paths({ rootCause: 'a', causeType: 'DESIGN', corrective: '  ' })).toEqual(['corrective']);
  });

  it('作废以后没有任何操作,其他状态都走得下去', () => {
    const from = (s: string) => QUALITY_ACTIONS.filter((a) => (QUALITY_FLOW[a].from as readonly string[]).includes(s));
    expect(from('VOID')).toEqual([]);
    for (const s of QUALITY_STATUSES.filter((x) => x !== 'VOID')) expect(from(s).length, s).toBeGreaterThan(0);
  });
});
