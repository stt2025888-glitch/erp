import { useState } from 'react';
import { DownOutlined, PlusOutlined, PrinterOutlined, QrcodeOutlined } from '@ant-design/icons';
import { Alert, Button, Drawer, Dropdown, Result, Select, Skeleton, Table, Tabs } from 'antd';
import { useQuery } from '@tanstack/react-query';
import dayjs from 'dayjs';
import { Link } from 'react-router';
import { MANUAL_STOCK_KINDS, STOCK_KINDS, type AuditEntry, type StockKind } from '@erp/shared';
import { api, useCan, useMe, type Row } from '../api';
import { AuditTable } from '../AuditTable';
import { errorText, useI18n } from '../i18n';
import { ListPage, OpenLink } from '../ListPage';
import { grouped, Info, Person, TitleCell } from '../ui';
import { Quantity, ReasonModal, StockKindTag } from './common';
import { DocumentForm, type FormKind } from './DocumentForm';
import { canPrintStock } from './StockDocumentPrint';

const FORM_KINDS = ['IN', 'OUT', 'TRANSFER', 'COUNT'] as const;

/** 单据从哪里来,点了能打开 */
export const sourcePage = (kind: StockKind) =>
  (({ PURCHASE: '/purchase-orders', PURCHASE_RETURN: '/purchase-orders', SHIPMENT: '/shipments' }) as Record<string, string>)[kind];

/** 全部出入库单据:手工录的和采购、出货等产生的都在这里 */
export function DocumentsPage() {
  const { t } = useI18n();
  const canEdit = useCan()('stock.edit');
  return (
    <ListPage
      title={t('stock-documents')}
      name={t('stock.documentName')}
      url="/stock/documents"
      search={t('stock.searchDocuments')}
      emptyText={t('stock.empty')}
      filters={({ params, change }) => (
        <Select
          allowClear
          aria-label={t('f.stockKind')}
          placeholder={t('stock.anyKind')}
          style={{ minWidth: 150 }}
          value={params.get('kind')}
          onChange={(kind?: string) => change({ kind: kind ?? null })}
          options={STOCK_KINDS.map((k) => ({ value: k, label: t(`stock.kind.${k}`) }))}
        />
      )}
      tools={({ change }) =>
        canEdit && (
          <Dropdown
            trigger={['click']}
            menu={{
              items: FORM_KINDS.map((k) => ({ key: k, label: t(`stock.new${k}`) })),
              onClick: ({ key }) => change({ open: `new-${key}` }, false),
            }}
          >
            <Button type="primary" icon={<PlusOutlined />}>
              {t('stock.new')} <DownOutlined />
            </Button>
          </Dropdown>
        )
      }
      columns={() => [
        {
          title: t('f.documentCode'),
          render: (_, d) => (
            <OpenLink id={d.id}>
              <TitleCell title={d.code} sub={d.date} />
            </OpenLink>
          ),
        },
        {
          title: t('f.stockKind'),
          render: (_, d) => (
            <span className="tags">
              <StockKindTag kind={d.kind} reversal={d.reversalOfId !== null} />
              {d.reversed && <span className="muted">{t('stock.reversed')}</span>}
            </span>
          ),
        },
        {
          title: t('stock.lines'),
          render: (_, d) =>
            d.productCount > d.products.length ? t('stock.products', { names: d.products.join(', '), n: d.productCount }) : d.products.join(', '),
        },
        { title: t('f.sourceCode'), render: (_, d) => [d.sourceCode, d.partnerName].filter(Boolean).join(' · ') },
        { title: t('f.stockRemark'), render: (_, d) => <span className="ellipsis">{d.remark}</span> },
        { title: t('f.user'), render: (_, d) => <Person name={d.createdByName} /> },
      ]}
    >
      {(id, { open, close }) =>
        id.startsWith('new-') ? (
          canEdit && (FORM_KINDS as readonly string[]).includes(id.slice(4)) && (
            <DocumentForm key={id} kind={id.slice(4) as FormKind} onDone={open} onClose={close} />
          )
        ) : (
          <DocumentDrawer key={id} id={id} onOpen={open} onClose={close} />
        )
      }
    </ListPage>
  );
}

export function DocumentDrawer({ id, onOpen, onClose }: { id: string; onOpen: (id: string) => void; onClose: () => void }) {
  const { t } = useI18n();
  const can = useCan();
  const [reversing, setReversing] = useState(false);
  const record = useQuery({ queryKey: ['stock', 'document', id], queryFn: () => api('GET', `/stock/documents/${id}`) });
  const row = record.data;
  const manual = row && (MANUAL_STOCK_KINDS as readonly string[]).includes(row.kind);
  const canReverse = manual && !row.reversed && !row.reversalOfId && can(row.kind === 'REVALUE' ? 'stock.cost' : 'stock.edit');
  return (
    <Drawer
      open
      size={1000}
      className="record-drawer"
      onClose={onClose}
      title={row?.code}
      extra={row && <StockKindTag kind={row.kind} reversal={row.reversalOfId !== null} />}
      footer={
        <div className="drawer-foot">
          <div className="first">
            {canReverse && (
              <Button danger onClick={() => setReversing(true)}>
                {t('stock.reverse')}
              </Button>
            )}
          </div>
          <Button onClick={onClose}>{t('act.close')}</Button>
          {row && row.kind !== 'REVALUE' && (
            <Link to={`/labels?document=${id}`}>
              <Button icon={<QrcodeOutlined />}>{t('label.make')}</Button>
            </Link>
          )}
          {row && canPrintStock(row.kind) && (
            <Button icon={<PrinterOutlined />} href={`/print/stock-documents/${id}`} target="_blank">
              {t('sales.print')}
            </Button>
          )}
        </div>
      }
    >
      {record.error ? (
        <Result status="warning" title={errorText(t, record.error.message)} />
      ) : !row ? (
        <Skeleton active />
      ) : (
        <Tabs
          items={[
            { key: 'details', label: t('stock.lines'), children: <DocumentView doc={row} onOpen={onOpen} /> },
            { key: 'history', label: t('ui.history'), children: <History id={id} /> },
          ]}
        />
      )}
      {reversing && row && (
        <ReasonModal
          title={t('stock.reverseTitle', { name: row.code })}
          text={t('stock.reverseText')}
          okText={t('stock.reverse')}
          dated
          onClose={() => setReversing(false)}
          send={(v) => api('POST', `/stock/documents/${id}/reverse`, v)}
        />
      )}
    </Drawer>
  );
}

function History({ id }: { id: string }) {
  const history = useQuery({
    queryKey: ['stock', 'history', id],
    queryFn: () => api<AuditEntry[]>('GET', `/stock/documents/${id}/history`),
  });
  return (
    <div className="panel">
      <AuditTable entries={history.data} loading={history.isPending} single />
    </div>
  );
}

function DocumentView({ doc, onOpen }: { doc: Row; onOpen: (id: string) => void }) {
  const { t, locale } = useI18n();
  const base = useMe().data!.company.baseCurrencyCode;
  const showCost = useCan()('stock.cost');
  const link = (o: Row) => (
    <a
      key={o.id}
      href={`?open=${o.id}`}
      onClick={(e) => {
        e.preventDefault();
        onOpen(o.id);
      }}
    >
      {o.code}
    </a>
  );
  const page = sourcePage(doc.kind);
  return (
    <>
      {doc.reversedBy && (
        <Alert
          type="info"
          showIcon
          style={{ marginBottom: 16 }}
          title={
            <>
              {t('stock.reversedBy', { code: '' })} {link(doc.reversedBy)}
            </>
          }
        />
      )}
      <section className="form-card">
        <dl className="infos tight">
          <Info label={t('f.date')}>
            <span className="num">{doc.date}</span>
          </Info>
          <Info label={t('f.sourceCode')}>
            {doc.sourceCode && (page && doc.sourceId ? <Link to={`${page}?open=${doc.sourceId}`}>{doc.sourceCode}</Link> : doc.sourceCode)}
          </Info>
          <Info label={t('f.partner')}>{doc.partnerName}</Info>
          <Info label={t('stock.isReversal')}>{doc.reversalOf && link(doc.reversalOf)}</Info>
          <Info label={t('f.user')}>
            {doc.createdByName} <span className="muted num">{dayjs(doc.createdAt).format('YYYY-MM-DD HH:mm')}</span>
          </Info>
          <Info label={t('f.stockRemark')} wide>
            {doc.remark}
          </Info>
        </dl>
      </section>
      <div className="panel">
        <Table<Row>
          size="small"
          rowKey={(l) => `${l.position}-${l.locationId}-${l.batchNo}-${l.quantity}`}
          pagination={false}
          dataSource={doc.lines}
          scroll={{ x: 'max-content' }}
          columns={[
            {
              title: t('f.product'),
              render: (_, l) => (
                <Link to={`/stock?open=${l.productId}`}>
                  <TitleCell title={locale === 'en' ? l.nameEn || l.nameZh : l.nameZh} sub={[l.productCode, l.spec].filter(Boolean).join(' · ')} />
                </Link>
              ),
            },
            { title: t('f.locationId'), render: (_, l) => l.locationId && `${l.warehouseCode} / ${l.locationCode}` },
            { title: t('f.batchNo'), dataIndex: 'batchNo' },
            { title: t('f.serials'), render: (_, l) => <span className="serials">{l.serials.join(', ')}</span> },
            { title: t('f.stockQuantity'), align: 'right', render: (_, l) => <Quantity value={l.quantity} unit={l.unitCode} sign strong /> },
            ...(showCost
              ? [
                  {
                    title: `${t('f.amount')} (${base})`,
                    align: 'right' as const,
                    render: (_: unknown, l: Row) => <span className="num">{grouped(l.amount)}</span>,
                  },
                ]
              : []),
            { title: t('f.remark'), dataIndex: 'remark' },
          ]}
        />
      </div>
    </>
  );
}
