import type { OperationTime, ScheduledOperation } from '@erp/shared';
import type { Db, Tx } from '../db.js';
import { D } from '../decimal.js';

// 工序要多少时间、多少人工。规则见 docs/production.md

const NO_TIME = { workCenterId: null, unitMinutes: null, setupMinutes: '0', outsideDays: null } as const;
export type Times = Omit<OperationTime, 'operationId'>;
export const sameTime = (a: Times, b: Times) => (['workCenterId', 'unitMinutes', 'setupMinutes', 'outsideDays'] as const).every((k) => a[k] === b[k]);

/** 一道工序用的工时:生产单自己设置过的优先,没有就用产品的标准工时 */
export function timesOf(order: { operations: { id: string; bomOperationId: string | null }[] }, own: unknown, standard: unknown): Map<string, ScheduledOperation> {
  const [mine, usual] = [(own ?? []) as ScheduledOperation[], (standard ?? []) as OperationTime[]];
  return new Map(
    order.operations.map((o) => {
      const found = mine.find((x) => x.operationId === o.id);
      const base = o.bomOperationId ? usual.find((x) => x.operationId === o.bomOperationId) : undefined;
      return [o.id, found ?? { ...NO_TIME, ...base, operationId: o.id, notBefore: null }];
    }),
  );
}

/** 自己做的工序每件的人工成本,本位币:(每件分钟 + 准备时间摊到每件)÷ 60 × 工作中心每小时成本。没有工时或没有设成本就是 null */
export function laborPerUnit(time: Times | undefined, rates: Map<string, D>, quantity?: D) {
  const rate = time?.workCenterId ? rates.get(time.workCenterId) : undefined;
  if (!rate || !time?.unitMinutes) return null;
  const minutes = new D(time.unitMinutes).plus(quantity ? new D(time.setupMinutes).div(quantity) : 0);
  return minutes.div(60).times(rate).toDecimalPlaces(6);
}
export const hourlyRates = async (client: Db | Tx) => new Map((await client.workCenterRate.findMany()).map((r) => [r.workCenterId, new D(r.hourlyRate)]));
