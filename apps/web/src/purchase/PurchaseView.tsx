import { Table } from 'antd';
import type { Row } from '../api';
import { localName, useI18n } from '../i18n';
import { TotalsBox } from '../sales/SalesView';
import { Quantity } from '../stock/common';
import { grouped, Info, TitleCell } from '../ui';
import { PriceHistoryButton } from './PriceHistory';

/** 只看不改的采购单内容 */
export function PurchaseView({ doc }: { doc: Row }) {
  const { t, locale } = useI18n();
  return (
    <>
      <section className="form-card">
        <h2>{t('sec.basic')}</h2>
        <dl className="infos">
          <Info label={t('f.supplier')}>{`${doc.supplierCode} ${doc.supplierName}`}</Info>
          <Info label={t('f.date')}>{doc.date}</Info>
          <Info label={t('f.deliveryDate')}>{doc.deliveryDate}</Info>
          <Info label={t('f.paymentTermId')}>{doc.paymentTerm && localName(locale, doc.paymentTerm)}</Info>
          <Info label={t('f.contacts')}>{doc.contactName}</Info>
          <Info label={t('f.receiveTolerance')}>{doc.tolerancePercent === '0' ? '' : doc.tolerancePercent}</Info>
          <Info label={t('f.buyer')}>{doc.createdByName}</Info>
          <Info label={t('f.deliverTo')} wide>
            {doc.deliverTo}
          </Info>
        </dl>
      </section>
      <section className="form-card">
        <h2>{t('sales.lines')}</h2>
        <Table<Row>
          size="small"
          rowKey="id"
          className="read-table"
          pagination={false}
          dataSource={doc.lines}
          scroll={{ x: 'max-content' }}
          columns={[
            { title: '', width: 40, render: (_, __, i) => <span className="muted num">{i + 1}</span> },
            {
              title: t('f.product'),
              render: (_, l) => <TitleCell title={localName(locale, l)} sub={[l.productCode, l.spec, l.remark].filter(Boolean).join(' · ')} />,
            },
            { title: t('f.salesLineId'), dataIndex: 'salesOrderCode', width: 130 },
            { title: t('f.salesQuantity'), width: 120, align: 'right', render: (_, l) => <Quantity value={l.quantity} unit={l.unitCode} /> },
            ...(doc.lines.some((l: Row) => l.received)
              ? [{ title: t('receiving.received'), width: 100, align: 'right' as const, render: (_: unknown, l: Row) => <Quantity value={l.received} strong /> }]
              : []),
            { title: t('f.unitPrice'), width: 130, align: 'right', render: (_, l) => <span className="num nowrap"><PriceHistoryButton product={{ id: l.productId, code: l.productCode, nameZh: l.nameZh, nameEn: l.nameEn }} />{grouped(l.unitPrice)}</span> },
            { title: t('f.amount'), width: 130, align: 'right', render: (_, l) => <b className="num">{grouped(l.amount)}</b> },
          ]}
        />
        <TotalsBox
          rows={[]}
          total={<span className="num">{`${grouped(doc.total)} ${doc.currencyCode}`}</span>}
          note={
            doc.baseTotal !== null && doc.currencyCode !== doc.baseCurrencyCode
              ? `${t('sales.inBase')} ${grouped(doc.baseTotal)} ${doc.baseCurrencyCode} · ${t('sales.rateLine', { rate: doc.rate, date: doc.rateDate })}`
              : undefined
          }
        />
      </section>
      {(doc.remark || doc.internalNote) && (
        <section className="form-card">
          <h2>{t('sales.notes')}</h2>
          <dl className="infos">
            <Info label={t('f.printRemark')} wide>
              {doc.remark}
            </Info>
            <Info label={t('f.internalNote')} wide>
              {doc.internalNote}
            </Info>
          </dl>
        </section>
      )}
    </>
  );
}
