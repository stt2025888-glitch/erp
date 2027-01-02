import type { Row } from '../api';

// 两个版本的 BOM 差在哪里。新版本的行有新的 id,所以按料和工序名称对应

export type Difference = { key: string; kind: 'added' | 'removed' | 'changed' | 'same'; before: Row | null; after: Row | null };

/** 同一种料出现几次时,按出现的先后一个对一个 */
function match(before: Row[], after: Row[], keyOf: (r: Row) => string, same: (a: Row, b: Row) => boolean): Difference[] {
  const index = (rows: Row[]) => {
    const seen = new Map<string, number>();
    return new Map(
      rows.map((r) => {
        const n = (seen.get(keyOf(r)) ?? 0) + 1;
        seen.set(keyOf(r), n);
        return [`${keyOf(r)}#${n}`, r];
      }),
    );
  };
  const [old, now] = [index(before), index(after)];
  return [
    ...[...now].map(([key, a]): Difference => {
      const b = old.get(key) ?? null;
      return { key, kind: b === null ? 'added' : same(b, a) ? 'same' : 'changed', before: b, after: a };
    }),
    ...[...old].filter(([key]) => !now.has(key)).map(([key, b]): Difference => ({ key, kind: 'removed', before: b, after: null })),
  ];
}

const operationName = (bom: Row, id: string | null) => (bom.operations as Row[]).find((o) => o.id === id)?.name ?? '';

export function compareBoms(before: Row, after: Row) {
  const withOperation = (bom: Row) => (bom.lines as Row[]).map((l) => ({ ...l, operation: operationName(bom, l.operationId) }) as Row);
  return {
    outputChanged: before.outputQty !== after.outputQty,
    lines: match(
      withOperation(before),
      withOperation(after),
      (l) => l.productId,
      (a, b) => (['quantity', 'scrapPercent', 'operation', 'remark'] as const).every((f) => a[f] === b[f]),
    ),
    operations: match(
      before.operations,
      after.operations,
      (o) => o.name,
      (a, b) => (['type', 'supplierId', 'remark'] as const).every((f) => a[f] === b[f]),
    ),
    /** 工序名称和先后都没变 */
    sameOrder: before.operations.map((o: Row) => o.name).join('\n') === after.operations.map((o: Row) => o.name).join('\n'),
  };
}
