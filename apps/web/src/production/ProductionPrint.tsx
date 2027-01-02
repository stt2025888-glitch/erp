import { useQuery } from '@tanstack/react-query';
import { useParams } from 'react-router';
import { api, type Row } from '../api';
import { useI18n } from '../i18n';
import { englishDate, PrintFrame } from '../print';
import { useLessons } from '../quality/Lessons';
import { grouped } from '../ui';

/** 给车间的生产任务单,A4 纸。没有任何价格,工序后面留空给车间手写 */
export function ProductionPrint() {
  const { t } = useI18n();
  const { id } = useParams();
  const record = useQuery({ queryKey: ['production', 'record', id], queryFn: () => api('GET', `/production/orders/${id}`) });
  const doc = record.data;
  // 以前出过的质量问题印在单子上,让车间看得到
  const lessons = useLessons(doc?.productId);
  const warnings = (lessons.data ?? []).filter((l) => l.preventive || l.corrective);
  return (
    <PrintFrame doc={doc} error={record.error?.message} ready={doc && !lessons.isLoading && ['EFFECTIVE', 'DONE'].includes(doc.status)} name={doc?.code} notReady={t('production.notPrintable')}>
      {(d) => (
        <article className="sheet">
          <h2>生产任务单 WORK ORDER</h2>
          <div className="sheet-two">
            <div>
              <h3>产品 Product</h3>
              <b>{d.nameZh}</b>
              <p>{[d.productCode, d.spec, d.nameEn].filter(Boolean).join(' · ')}</p>
              <h3>数量 Quantity</h3>
              <b>{`${grouped(d.quantity)} ${d.unitCode}`}</b>
            </div>
            <dl>
              <dt>编号 No.</dt>
              <dd>
                <b>{d.code}</b>
              </dd>
              <dt>日期 Date</dt>
              <dd>{englishDate(d.date)}</dd>
              {d.dueDate && (
                <>
                  <dt>完成日期 Due</dt>
                  <dd>
                    <b>{englishDate(d.dueDate)}</b>
                  </dd>
                </>
              )}
              {d.salesOrderCode && (
                <>
                  <dt>订单 Order</dt>
                  <dd>{d.salesOrderCode}</dd>
                </>
              )}
              {d.bomRevision && (
                <>
                  <dt>BOM</dt>
                  <dd>V{d.bomRevision}</dd>
                </>
              )}
            </dl>
          </div>
          {d.materials.length > 0 && (
            <table>
              <thead>
                <tr>
                  <th>No.</th>
                  <th>用料 Material</th>
                  <th>用在工序 Operation</th>
                  <th className="r">数量 Quantity</th>
                  <th className="r">实领 Issued</th>
                </tr>
              </thead>
              <tbody>
                {d.materials.map((m: Row, i: number) => (
                  <tr key={m.id}>
                    <td>{i + 1}</td>
                    <td>
                      <b>{m.nameZh}</b>
                      <small>{[m.productCode, m.spec, m.remark].filter(Boolean).join(' · ')}</small>
                    </td>
                    <td>{d.operations.find((o: Row) => o.id === m.operationId)?.name}</td>
                    <td className="r">{`${grouped(m.required)} ${m.unitCode}`}</td>
                    <td className="r">{m.issued === '0' ? '' : grouped(m.issued)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
          {d.operations.length > 0 && (
            <table>
              <thead>
                <tr>
                  <th>No.</th>
                  <th>工序 Operation</th>
                  <th>完成日期 Due</th>
                  <th className="r">合格 Good</th>
                  <th className="r">报废 Scrap</th>
                  <th>签名 Signature</th>
                </tr>
              </thead>
              <tbody>
                {d.operations.map((o: Row, i: number) => (
                  <tr key={o.id}>
                    <td>{i + 1}</td>
                    <td>
                      <b>{o.name}</b>
                      <small>{[o.type === 'OUTSOURCED' ? '外加工' : '', o.supplierName, o.remark].filter(Boolean).join(' · ')}</small>
                    </td>
                    <td>{o.dueDate ? englishDate(o.dueDate) : ''}</td>
                    <td />
                    <td />
                    <td />
                  </tr>
                ))}
              </tbody>
            </table>
          )}
          {warnings.length > 0 && (
            <div className="keep">
              <h3>质量注意 Quality notes</h3>
              {warnings.map((l) => (
                <p key={l.defectTypeZh}>
                  <b>{l.defectTypeZh}</b>：{l.preventive || l.corrective}
                </p>
              ))}
            </div>
          )}
          {d.remark && (
            <div className="keep">
              <h3>备注 Remarks</h3>
              <p>{d.remark}</p>
            </div>
          )}
          <footer className="sheet-two keep">
            <div>开单 Issued by: {d.createdByName}</div>
            <div>车间 Workshop</div>
          </footer>
        </article>
      )}
    </PrintFrame>
  );
}
