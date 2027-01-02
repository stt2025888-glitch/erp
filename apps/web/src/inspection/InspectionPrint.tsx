import { useQuery } from '@tanstack/react-query';
import { useParams } from 'react-router';
import { SEVERITIES, type InspectionKind, type InspectionResult, type Severity } from '@erp/shared';
import { api, useMe, type Row } from '../api';
import { useI18n } from '../i18n';
import { englishDate, PrintFrame } from '../print';
import { grouped } from '../ui';

const TITLES: Record<InspectionKind, string> = { INCOMING: '来料检验报告 INCOMING INSPECTION REPORT', PROCESS: '生产检验报告 IN-PROCESS INSPECTION REPORT', FINAL: '出货前验货报告 PRE-SHIPMENT INSPECTION REPORT' };
const RESULTS: Record<InspectionResult, string> = { PASS: '合格 PASS', ACCEPTED: '让步接收 ACCEPTED BY CONCESSION', FAIL: '不合格 FAIL' };
const LEVELS: Record<Severity, string> = { CRITICAL: '致命 Critical', MAJOR: '主要 Major', MINOR: '次要 Minor' };
const CHECKS: Record<string, string> = { OK: '没问题 OK', NG: '有问题 Not OK', NA: '不适用 N/A' };

/** 验货报告,A4 纸,中英对照。照片排在最后 */
export function InspectionPrint() {
  const { t } = useI18n();
  const { id } = useParams();
  const company = useMe().data?.company;
  const record = useQuery({ queryKey: ['inspections', id], queryFn: () => api('GET', `/inspections/${id}`) });
  const files = useQuery({ queryKey: ['sales', 'inspections', 'files', id], queryFn: () => api<Row[]>('GET', `/sales-files/inspections/${id}`) });
  const photos = (files.data ?? []).filter((f) => f.mime.startsWith('image/'));
  const doc = record.data;
  return (
    <PrintFrame doc={files.data && doc} error={record.error?.message} ready={doc?.status === 'DONE'} name={doc?.code} notReady={t('qc.printDraft')}>
      {(d) => {
        const allowed: Record<Severity, [string, number]> = { CRITICAL: ['0', 0], MAJOR: [d.aqlMajor, d.acceptMajor], MINOR: [d.aqlMinor, d.acceptMinor] };
        return (
          <article className="sheet">
            <header>
              <h1>{company?.nameZh}</h1>
              {company?.nameEn && <p>{company.nameEn}</p>}
            </header>
            <h2>{TITLES[d.kind as InspectionKind]}</h2>
            <div className="sheet-two">
              <div>
                <h3>产品 Product</h3>
                <b>{[d.nameZh, d.nameEn].filter(Boolean).join(' ')}</b>
                <p>{[d.productCode, d.spec].filter(Boolean).join(' · ')}</p>
                <h3>结论 Result</h3>
                <p>
                  <b className={d.result === 'FAIL' ? 'negative' : undefined} style={{ fontSize: 16 }}>
                    {RESULTS[d.result as InspectionResult]}
                  </b>
                </p>
                {d.conclusion && <p>{d.conclusion}</p>}
              </div>
              <dl>
                <dt>编号 No.</dt>
                <dd>
                  <b>{d.code}</b>
                </dd>
                <dt>日期 Date</dt>
                <dd>{englishDate(d.date)}</dd>
                <dt>单号 Ref.</dt>
                <dd>{d.sourceCode}</dd>
                {d.supplierName && (
                  <>
                    <dt>供应商 Supplier</dt>
                    <dd>{d.supplierName}</dd>
                  </>
                )}
                {d.batchNo && (
                  <>
                    <dt>批次 Batch</dt>
                    <dd>{d.batchNo}</dd>
                  </>
                )}
                {d.place && (
                  <>
                    <dt>地点 Place</dt>
                    <dd>{d.place}</dd>
                  </>
                )}
                <dt>批量 Lot size</dt>
                <dd>{`${grouped(d.lotQuantity)} ${d.unitCode}`}</dd>
                <dt>样本 Sample</dt>
                <dd>{`${grouped(String(d.sampleSize))} ${d.unitCode}`}</dd>
                <dt>标准 Standard</dt>
                <dd>{d.level === 'FULL' ? '全检 100% inspection' : `GB/T 2828.1 / ISO 2859-1, level ${d.level}`}</dd>
              </dl>
            </div>
            <table>
              <thead>
                <tr>
                  <th>缺陷 Defects</th>
                  <th className="r">AQL</th>
                  <th className="r">发现 Found</th>
                  <th className="r">最多允许 Allowed</th>
                </tr>
              </thead>
              <tbody>
                {SEVERITIES.map((s) => (
                  <tr key={s}>
                    <td>
                      <b>{LEVELS[s]}</b>
                      {d.defects
                        .filter((x: Row) => x.severity === s)
                        .map((x: Row, i: number) => (
                          <small key={i}>{[`${x.name} × ${x.quantity}`, x.note].filter(Boolean).join(' · ')}</small>
                        ))}
                    </td>
                    <td className="r">{d.level === 'FULL' ? '–' : allowed[s][0]}</td>
                    <td className="r">{d[s.toLowerCase()]}</td>
                    <td className="r">{allowed[s][1]}</td>
                  </tr>
                ))}
              </tbody>
            </table>
            {d.checks.length > 0 && (
              <table>
                <thead>
                  <tr>
                    <th>检查项目 Checks</th>
                    <th>结果 Result</th>
                    <th>说明 Notes</th>
                  </tr>
                </thead>
                <tbody>
                  {d.checks.map((c: Row, i: number) => (
                    <tr key={i}>
                      <td>{c.name}</td>
                      <td className="nowrap">{CHECKS[c.result]}</td>
                      <td>{c.note}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
            {d.remark && (
              <div className="keep">
                <h3>备注 Remarks</h3>
                <p>{d.remark}</p>
              </div>
            )}
            {photos.length > 0 && (
              <div className="qc-photos">
                {photos.map((f) => (
                  <figure key={f.id}>
                    <img src={`/api/sales-files/inspections/${id}/${f.id}`} alt={f.name} />
                    <figcaption>{f.name}</figcaption>
                  </figure>
                ))}
              </div>
            )}
            <footer className="sheet-two keep">
              <div>验货人 Inspector: {d.inspector}</div>
              <div>审核 Approved by: {d.result === 'ACCEPTED' ? d.doneByName : ''}</div>
            </footer>
          </article>
        );
      }}
    </PrintFrame>
  );
}
