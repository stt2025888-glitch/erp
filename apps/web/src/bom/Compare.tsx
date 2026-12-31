import { useState } from 'react';
import { Alert, Checkbox, Select, Skeleton, Table } from 'antd';
import { useQuery } from '@tanstack/react-query';
import { api, type Row } from '../api';
import { localName, useI18n } from '../i18n';
import { grouped, ProductMark, TitleCell } from '../ui';
import { BomStatusTag } from './BomPage';
import { compareBoms, type Difference } from './compare';

/** 这个版本和另一个版本差在哪里。默认和上一个版本比 */
export function Compare({ bom, versions }: { bom: Row; versions: Row[] }) {
  const { t, locale } = useI18n();
  const others = versions.filter((v) => v.id !== bom.id);
  const [otherId, setOtherId] = useState<string>((others.find((v) => v.revision < bom.revision) ?? others.at(-1)!).id);
  const [all, setAll] = useState(false);
  const other = useQuery({ queryKey: ['boms', 'record', otherId], queryFn: () => api('GET', `/boms/${otherId}`) }).data;
  if (!other) return <Skeleton active />;
  // 总是从旧到新看
  const [before, after] = other.revision < bom.revision ? [other, bom] : [bom, other];
  const { lines, operations, outputChanged, sameOrder } = compareBoms(before, after);
  const shown = (list: Difference[]) => list.filter((d) => all || d.kind !== 'same');
  const nothing = !outputChanged && sameOrder && [...lines, ...operations].every((d) => d.kind === 'same');
  const chip = (d: Difference) => (d.kind === 'same' ? null : <span className={`code-chip diff-${d.kind}`}>{t(`bom.diff.${d.kind}`)}</span>);
  const cell = (text: (r: Row) => string) => (side: 'before' | 'after') => (_: unknown, d: Difference) => {
    const own = d[side];
    if (!own) return <span className="muted">–</span>;
    const moved = d.before && d.after && text(d.before) !== text(d.after);
    return <span className={`num${moved ? (side === 'before' ? ' diff-old' : ' diff-new') : ''}`}>{text(own) || '–'}</span>;
  };
  const quantity = cell((l) => `${grouped(l.quantity)} ${l.product.unitCode}${l.scrapPercent === '0' ? '' : ` +${l.scrapPercent}%`}`);
  const operation = cell((l) => l.operation);
  const kind = cell((o) => [t(o.type === 'OUTSOURCED' ? 'operation.OUTSOURCED' : 'operation.INHOUSE'), o.supplier?.name].filter(Boolean).join(' · '));
  const remark = cell((r) => r.remark);
  const pair = (title: string, of: ReturnType<typeof cell>) => ({
    title,
    children: [
      { title: `V${before.revision}`, render: of('before') },
      { title: `V${after.revision}`, render: of('after') },
    ],
  });
  const table = (rows: Difference[], columns: object[]) => (
    <Table<Difference> className="read-table" size="small" rowKey="key" pagination={false} scroll={{ x: 'max-content' }} dataSource={rows} columns={columns} />
  );
  const hasRemark = (list: Difference[]) => list.some((d) => d.before?.remark || d.after?.remark);
  return (
    <>
      <section className="form-card">
        <div className="compare-tools">
          <span>{t('bom.compareWith')}</span>
          <Select
            aria-label={t('bom.compareWith')}
            style={{ minWidth: 180 }}
            value={otherId}
            onChange={setOtherId}
            options={others.map((v) => ({ value: v.id, label: <span className="tags">{`V${v.revision}`} <BomStatusTag status={v.status} /></span> }))}
          />
          <Checkbox className="push" checked={all} onChange={(e) => setAll(e.target.checked)}>
            {t('bom.compareAll')}
          </Checkbox>
        </div>
        {nothing && <p className="muted">{t('bom.compareSame')}</p>}
        {outputChanged && (
          <Alert
            type="warning"
            showIcon
            title={t('bom.compareOutput', { before: `${grouped(before.outputQty)} ${before.unitCode}`, after: `${grouped(after.outputQty)} ${after.unitCode}` })}
          />
        )}
      </section>
      {shown(lines).length > 0 && (
        <section className="form-card">
          <h2>{t('bom.lines')}</h2>
          {table(shown(lines), [
            {
              title: t('f.component'),
              render: (_: unknown, d: Difference) => {
                const { product } = (d.after ?? d.before)!;
                return <TitleCell mark={<ProductMark type={product.type} imageId={product.imageId} />} title={localName(locale, product)} sub={product.code} />;
              },
            },
            { title: '', width: 90, render: (_: unknown, d: Difference) => chip(d) },
            pair(t('f.quantity'), quantity),
            pair(t('f.operationId'), operation),
            ...(hasRemark(lines) ? [pair(t('f.remark'), remark)] : []),
          ])}
        </section>
      )}
      {(shown(operations).length > 0 || !sameOrder) && (
        <section className="form-card">
          <h2>{t('bom.operations')}</h2>
          {!sameOrder && (
            <p className="muted">
              {`V${before.revision}: ${before.operations.map((o: Row) => o.name).join(' → ') || '–'}`}
              <br />
              {`V${after.revision}: ${after.operations.map((o: Row) => o.name).join(' → ') || '–'}`}
            </p>
          )}
          {shown(operations).length > 0 &&
            table(shown(operations), [
              { title: t('f.operationName'), render: (_: unknown, d: Difference) => (d.after ?? d.before)!.name },
              { title: '', width: 90, render: (_: unknown, d: Difference) => chip(d) },
              pair(t('f.operationType'), kind),
              ...(hasRemark(operations) ? [pair(t('f.remark'), remark)] : []),
            ])}
        </section>
      )}
    </>
  );
}
