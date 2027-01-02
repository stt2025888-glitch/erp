import { useState } from 'react';
import { Button, Skeleton, Table } from 'antd';
import { useQuery } from '@tanstack/react-query';
import { Link, useNavigate } from 'react-router';
import type { ReportKind } from '@erp/shared';
import { api, useCan, type Row } from '../api';
import { localName, useI18n } from '../i18n';
import { Money } from '../finance/common';
import { Lessons } from '../quality/Lessons';
import { Quantity, ReasonModal } from '../stock/common';
import { grouped, Info, TitleCell } from '../ui';
import { FinishProgress } from './common';
import { ReportModal } from './Floor';

/** 只看不改的生产单内容 */
export function ProductionView({ doc }: { doc: Row }) {
  const { t, locale } = useI18n();
  const can = useCan();
  const short = doc.status !== 'DONE' && doc.materials.some((m: Row) => m.shortage !== '0');
  return (
    <>
      <section className="form-card">
        <dl className="infos">
          <Info label={t('f.product')}>{`${doc.productCode} ${localName(locale, doc)}`}</Info>
          <Info label={t('f.spec')}>{doc.spec}</Info>
          <Info label={t('production.finished')}>
            <FinishProgress row={doc} />
          </Info>
          <Info label={t('f.finishBy')}>{doc.dueDate}</Info>
          <Info label={t('f.salesLineId')}>{doc.salesOrderCode || t('production.forStock')}</Info>
          <Info label={t('f.date')}>{doc.date}</Info>
          <Info label={t('production.bomVersion')}>{doc.bomRevision && `V${doc.bomRevision}`}</Info>
          <Info label={t('production.finishedOn')}>{doc.finishedOn}</Info>
          <Info label={t('f.remark')} wide>
            {doc.remark}
          </Info>
        </dl>
      </section>
      <Lessons productId={doc.productId} />
      <section className="form-card">
        <h2 style={{ display: 'flex', justifyContent: 'space-between' }}>
          {t('bom.lines')}
          {short && can('purchase.view') && <Link to="/purchase-needs">{t('production.goNeeds')}</Link>}
        </h2>
        <Table<Row>
          size="small"
          rowKey="id"
          className="read-table"
          pagination={false}
          dataSource={doc.materials}
          locale={{ emptyText: t('production.noMaterials') }}
          scroll={{ x: 'max-content' }}
          columns={[
            { title: t('f.product'), render: (_, m) => <TitleCell title={localName(locale, m)} sub={[m.productCode, m.spec, m.remark].filter(Boolean).join(' · ')} /> },
            ...(doc.operations.length ? [{ title: t('f.operationId'), render: (_: unknown, m: Row) => doc.operations.find((o: Row) => o.id === m.operationId)?.name }] : []),
            { title: t('f.required'), align: 'right' as const, render: (_, m) => <Quantity value={m.required} unit={m.unitCode} /> },
            { title: t('production.issued'), align: 'right' as const, render: (_, m) => <Quantity value={m.issued} /> },
            ...(doc.status === 'DONE'
              ? []
              : [
                  { title: t('production.toIssue'), align: 'right' as const, render: (_: unknown, m: Row) => <Quantity value={m.left} strong /> },
                  { title: t('stock.available'), align: 'right' as const, render: (_: unknown, m: Row) => <Quantity value={m.available} /> },
                  {
                    title: t('needs.shortage'),
                    align: 'right' as const,
                    render: (_: unknown, m: Row) => (
                      <span className={m.shortage === '0' ? undefined : 'qty-out'}>
                        <Quantity value={m.shortage} strong />
                      </span>
                    ),
                  },
                ]),
          ]}
        />
      </section>
      {doc.operations.length > 0 && (
        <section className="form-card">
          <h2>{t('bom.operations')}</h2>
          <OperationTable doc={doc} />
        </section>
      )}
    </>
  );
}

function OperationTable({ doc, actions }: { doc: Row; actions?: (o: Row) => React.ReactNode }) {
  const { t } = useI18n();
  const outsourced = doc.operations.some((o: Row) => o.type === 'OUTSOURCED');
  return (
    <Table<Row>
      size="small"
      rowKey="id"
      className="read-table"
      pagination={false}
      dataSource={doc.operations}
      scroll={{ x: 'max-content' }}
      columns={[
        { title: '', width: 40, render: (_, __, i) => <span className="muted num">{i + 1}</span> },
        {
          title: t('f.operationName'),
          render: (_, o) => <TitleCell title={o.name} sub={[t(o.type === 'OUTSOURCED' ? 'operation.OUTSOURCED' : 'operation.INHOUSE'), o.supplierName, o.remark].filter(Boolean).join(' · ')} />,
        },
        { title: t('f.finishBy'), width: 120, render: (_, o) => <span className="num nowrap">{o.dueDate}</span> },
        ...(outsourced ? [{ title: t('production.sent'), align: 'right' as const, render: (_: unknown, o: Row) => o.type === 'OUTSOURCED' && <Quantity value={o.sent} /> }] : []),
        { title: t('f.goodQuantity'), align: 'right' as const, render: (_, o) => <Quantity value={o.good} strong /> },
        { title: t('f.scrapQuantity'), align: 'right' as const, render: (_, o) => <Quantity value={o.scrap} /> },
        ...(outsourced
          ? [
              {
                title: t('production.outside'),
                align: 'right' as const,
                render: (_: unknown, o: Row) =>
                  o.type === 'OUTSOURCED' && (
                    <span className={o.outside === '0' ? undefined : 'qty-out'}>
                      <Quantity value={o.outside} strong />
                    </span>
                  ),
              },
            ]
          : []),
        ...(doc.operations.some((o: Row) => o.unitFee)
          ? [{ title: t('f.unitFee'), align: 'right' as const, render: (_: unknown, o: Row) => o.unitFee && <span className="num nowrap">{`${grouped(o.unitFee)} ${o.currencyCode}`}</span> }]
          : []),
        ...(actions ? [{ width: 200, align: 'right' as const, render: (_: unknown, o: Row) => <span className="tags">{actions(o)}</span> }] : []),
      ]}
    />
  );
}

/** 报工:每道工序做了多少,外加工发出和收回了多少 */
export function Reports({ doc }: { doc: Row }) {
  const { t } = useI18n();
  const can = useCan();
  const navigate = useNavigate();
  const [reporting, setReporting] = useState<{ operation: Row; kind: ReportKind } | null>(null);
  const [voiding, setVoiding] = useState<Row | null>(null);
  const editable = can('production.report') && doc.status === 'EFFECTIVE';
  if (doc.operations.length === 0) return <p className="muted">{t('production.noOperations')}</p>;
  return (
    <>
      <section className="form-card">
        <OperationTable
          doc={doc}
          actions={(o) => (
            <>
              {editable && o.type === 'INHOUSE' && (
                <Button size="small" type={o.open === '0' ? 'default' : 'primary'} onClick={() => setReporting({ operation: o, kind: 'REPORT' })}>
                  {t('production.REPORT')}
                </Button>
              )}
              {editable && o.type === 'OUTSOURCED' && (
                <>
                  <Button size="small" type={o.open === '0' ? 'default' : 'primary'} disabled={o.open === '0'} onClick={() => setReporting({ operation: o, kind: 'SEND' })}>
                    {t('production.SEND')}
                  </Button>
                  <Button size="small" type={o.outside === '0' ? 'default' : 'primary'} disabled={o.outside === '0'} onClick={() => setReporting({ operation: o, kind: 'RECEIVE' })}>
                    {t('production.RECEIVE')}
                  </Button>
                </>
              )}
              {o.type === 'OUTSOURCED' && can('expense.edit') && can('bom.cost') && o.good !== '0' && !o.charged && (
                <Button size="small" onClick={() => void navigate(`/expenses?open=new&operationId=${o.id}`)}>
                  {t('production.charge')}
                </Button>
              )}
            </>
          )}
        />
      </section>
      <div className="panel">
        <Table<Row>
          size="small"
          rowKey="id"
          pagination={false}
          dataSource={doc.reports}
          locale={{ emptyText: t('production.noReports') }}
          columns={[
            { title: t('f.date'), width: 110, render: (_, r) => <span className="num nowrap">{r.date}</span> },
            { title: t('f.operationName'), dataIndex: 'operation' },
            { title: t('f.action'), width: 90, render: (_, r) => <span className={`code-chip kind-${r.kind === 'SEND' ? 'out' : 'in'}`}>{t(`production.${r.kind as ReportKind}`)}</span> },
            { title: t('f.stockQuantity'), align: 'right', render: (_, r) => <Quantity value={r.quantity} strong /> },
            { title: t('f.scrapQuantity'), align: 'right', render: (_, r) => <Quantity value={r.scrap} /> },
            { title: t('f.worker'), dataIndex: 'worker' },
            ...(doc.reports.some((r: Row) => r.hours) ? [{ title: t('f.hours'), align: 'right' as const, render: (_: unknown, r: Row) => r.hours && <Quantity value={r.hours} /> }] : []),
            { title: t('f.remark'), render: (_, r) => (r.status === 'VOID' ? <span className="muted">{t('finance.voidNote', { reason: r.voidReason, name: r.voidedByName })}</span> : r.remark) },
            { title: t('f.user'), width: 90, dataIndex: 'createdByName' },
            ...(editable
              ? [
                  {
                    width: 70,
                    render: (_: unknown, r: Row) =>
                      r.status === 'VALID' && (
                        <Button size="small" danger onClick={() => setVoiding(r)}>
                          {t('act.void')}
                        </Button>
                      ),
                  },
                ]
              : []),
          ]}
          rowClassName={(r) => (r.status === 'VOID' ? 'muted' : '')}
        />
      </div>
      {reporting && <ReportModal doc={doc} {...reporting} onClose={() => setReporting(null)} />}
      {voiding && (
        <ReasonModal
          title={t('production.voidReport', { name: `${voiding.operation} ${grouped(voiding.quantity)}` })}
          okText={t('act.void')}
          onClose={() => setVoiding(null)}
          send={(v) => api('POST', `/production/orders/${doc.id}/reports/${voiding.id}/void`, { reason: v.reason })}
        />
      )}
    </>
  );
}

/** 成本:料、加工费,已经算进入库产品多少 */
export function ProductionCost({ id }: { id: string }) {
  const { t, locale } = useI18n();
  const found = useQuery({ queryKey: ['production', 'cost', id], queryFn: () => api('GET', `/production/orders/${id}/cost`) });
  const c = found.data;
  if (!c) return <Skeleton active />;
  return (
    <>
      <div className="list-summary" style={{ marginBottom: 16 }}>
        <span>
          {t('production.materialCost')} <b>{grouped(c.material)}</b>
        </span>
        <span>
          {t('production.feeCost')} <b>{grouped(c.fee)}</b>
        </span>
        <span>
          {t('f.total')} <b>{`${grouped(c.total)} ${c.currencyCode}`}</b>
        </span>
        <span>
          {t('production.absorbed')} <b>{grouped(c.absorbed)}</b>
        </span>
        {c.unitCost && (
          <span>
            {t('production.unitCost')} <b>{grouped(c.unitCost)}</b>
          </span>
        )}
      </div>
      <p className="muted">{t('production.costHint')}</p>
      <div className="panel" style={{ marginBottom: 16 }}>
        <Table<Row>
          size="small"
          rowKey="id"
          pagination={false}
          dataSource={c.materials}
          columns={[
            { title: t('bom.lines'), render: (_, m) => <TitleCell title={localName(locale, m)} sub={m.productCode} /> },
            { title: t('production.issued'), align: 'right', render: (_, m) => <Quantity value={m.quantity} unit={m.unitCode} /> },
            { title: t('f.amount'), align: 'right', render: (_, m) => <Money value={m.amount} strong /> },
          ]}
        />
      </div>
      {c.operations.length > 0 && (
        <div className="panel">
          <Table<Row>
            size="small"
            rowKey="id"
            pagination={false}
            dataSource={c.operations}
            columns={[
              { title: t('bom.operations'), render: (_, o) => <TitleCell title={o.name} sub={[t(o.type === 'OUTSOURCED' ? 'operation.OUTSOURCED' : 'operation.INHOUSE'), o.supplierName].filter(Boolean).join(' · ')} /> },
              { title: t('f.goodQuantity'), align: 'right', render: (_, o) => <Quantity value={o.good} /> },
              { title: t('f.unitFee'), align: 'right', render: (_, o) => o.unitFee && <span className="num nowrap">{`${grouped(o.unitFee)} ${o.currencyCode}`}</span> },
              {
                title: t('f.amount'),
                align: 'right',
                render: (_, o) => (
                  <>
                    {o.actual && <span className="code-chip kind-in">{t('production.actual')}</span>} <Money value={o.amount} strong />
                  </>
                ),
              },
            ]}
          />
        </div>
      )}
    </>
  );
}
