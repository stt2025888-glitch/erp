import { RollbackOutlined } from '@ant-design/icons';
import { Button } from 'antd';
import { useQuery } from '@tanstack/react-query';
import { Link, useNavigate } from 'react-router';
import { api, useCan, type Row } from '../api';
import { localName, useI18n } from '../i18n';
import { ProductionStatusTag } from '../production/common';
import { ReturnStatusTag } from '../returns/common';
import { grouped } from '../ui';

/** 有权限打开的写成链接,没有的只写单号 */
const Code = ({ to, can, children }: { to: string; can: boolean; children: string }) => (can ? <Link to={to}>{children}</Link> : <b>{children}</b>);

/** 这批货从哪里来、怎么出的、退过没有 */
export function Trace({ row }: { row: Row }) {
  const { t, locale } = useI18n();
  const can = useCan();
  const navigate = useNavigate();
  const { data } = useQuery({ queryKey: ['quality', 'trace', row.id, row.version], queryFn: () => api('GET', `/quality/cases/${row.id}/trace`) });
  if (!data || (!row.orderId && !row.productId)) return null;
  const reported = (batchNo: string) => row.batchNo.toUpperCase().split(/[\s,，、;；/]+/).includes(batchNo);
  const shipments: Row[] = data.shipments;
  return (
    <section className="form-card case-trace-card">
      <h2>{t('trace.quality')}</h2>
      {data.repeats > 0 && (
        <p className="case-trace-repeat">
          <Link to={`/quality-cases?productId=${row.productId}&defectTypeId=${row.defectTypeId}`}>{t('trace.quality.repeats', { n: data.repeats })}</Link>
        </p>
      )}
      {shipments.length === 0 && <p className="muted">{t('trace.quality.none')}</p>}
      {shipments.map((s) => (
        <div className="case-trace-item" key={s.id}>
          <div className="case-trace-head">
            <Code to={`/shipments?open=${s.shipmentId}`} can={can('shipment.view')}>
              {s.code}
            </Code>
            <span className="num muted">{s.shippedOn}</span>
          </div>
          <small>{[!row.productId && localName(locale, s), `${grouped(s.quantity)} ${s.unitCode}`, !row.orderId && s.orderCode].filter(Boolean).join(' · ')}</small>
          {s.batches.map((b: Row) => (
            <div className={`case-trace-batch${reported(b.batchNo) ? ' hit' : ''}`} key={b.batchNo}>
              <Code to={`/trace?productId=${s.productId}&batchNo=${encodeURIComponent(b.batchNo)}`} can={can('stock.view')}>
                {t('trace.quality.batch', { batch: b.batchNo })}
              </Code>
              {reported(b.batchNo) && <em>{t('trace.quality.this')}</em>}
              <small>{[`${grouped(b.quantity)} ${s.unitCode}`, b.sourceCode, b.partnerName].filter(Boolean).join(' · ')}</small>
            </div>
          ))}
          {s.returns.map((r: Row) => (
            <div className="case-trace-head" key={r.id}>
              <span>
                <Code to={`/customer-returns?open=${r.id}`} can={can('shipment.view')}>
                  {r.code}
                </Code>{' '}
                <small>{`${grouped(r.quantity)} ${s.unitCode}`}</small>
              </span>
              <ReturnStatusTag status={r.status} />
            </div>
          ))}
          {can('shipment.edit') && row.status !== 'VOID' && (
            <Button size="small" icon={<RollbackOutlined />} onClick={() => void navigate(`/customer-returns?open=new&shipmentId=${s.shipmentId}`, { state: { reason: `${row.code} ${row.title}` } })}>
              {t('trace.quality.newReturn')}
            </Button>
          )}
        </div>
      ))}
      {data.more && <p className="muted">{t('trace.quality.more')}</p>}
      {data.productions.length > 0 && <h3>{t('trace.quality.productions')}</h3>}
      {data.productions.map((p: Row) => (
        <div className="case-trace-head" key={p.id}>
          <span>
            <Code to={`/production-orders?open=${p.id}`} can={can('production.view')}>
              {p.code}
            </Code>{' '}
            <small>{`${grouped(p.quantity)} ${p.unitCode}`}</small>
          </span>
          <ProductionStatusTag status={p.status} />
        </div>
      ))}
    </section>
  );
}
