import { useQuery } from '@tanstack/react-query';
import { useParams } from 'react-router';
import { amountInWords } from '@erp/shared';
import { api, useLookups, type Row } from '../api';
import { countryName } from '../countries';
import { useI18n, type Key } from '../i18n';
import { englishDate, fixed, PrintFrame } from '../print';
import { SheetHead } from '../sales/common';
import { grouped } from '../ui';

/** 给客户的扣款通知,英文,A4 纸 */
export function CreditNotePrint() {
  const { t } = useI18n();
  const { id } = useParams();
  const record = useQuery({ queryKey: ['customer-returns', 'record', id], queryFn: () => api('GET', `/customer-returns/${id}`) });
  const lookups = useLookups().data;
  const doc = lookups && record.data;
  const missing = doc
    ? (
        [
          [!doc.seller.nameEn, 'sales.missing.seller'],
          [!doc.seller.addressEn, 'sales.missing.address'],
          [doc.lines.some((l: Row) => !l.nameEn), 'sales.missing.names'],
        ] as [boolean, Key][]
      ).flatMap(([yes, key]) => (yes ? [t(key)] : []))
    : [];
  return (
    <PrintFrame
      doc={doc}
      error={record.error?.message}
      ready={doc && ['APPROVED', 'DONE'].includes(doc.status)}
      name={doc && `CN ${doc.code}`}
      notReady={t('return.notPrintable')}
      missing={missing}
      missingHow={t('shipping.missingHow')}
    >
      {(d, seal) => {
        const digits = d.currencyDecimals;
        const orders = [...new Set(d.lines.map((l: Row) => l.orderCode))].join(', ');
        const refs = [...new Set(d.lines.map((l: Row) => l.customerRef).filter(Boolean))].join(', ');
        return (
          <article className="sheet" lang="en">
            <SheetHead seller={d.seller} />
            <h2>CREDIT NOTE</h2>
            <div className="sheet-two">
              <div>
                <h3>To</h3>
                <b>{d.customerName}</b>
                <p>{countryName('en', d.customerCountry)}</p>
              </div>
              <dl>
                {(
                  [
                    ['No.', d.code],
                    ['Date', englishDate(d.doneOn ?? d.date)],
                    ['Invoice No.', d.shipmentCode],
                    ['Order No.', orders],
                    ['Your PO No.', refs],
                  ] as [string, string][]
                )
                  .filter(([, v]) => v)
                  .map(([name, value]) => [<dt key={name}>{name}</dt>, <dd key={`${name}-v`}>{value}</dd>])}
              </dl>
            </div>
            <table>
              <thead>
                <tr>
                  <th>No.</th>
                  <th>Description of goods</th>
                  <th className="r">Quantity</th>
                  <th className="r">Unit price ({d.currencyCode})</th>
                  <th className="r">Credit ({d.currencyCode})</th>
                </tr>
              </thead>
              <tbody>
                {d.lines.map((l: Row, i: number) => (
                  <tr key={l.id}>
                    <td>{i + 1}</td>
                    <td>
                      <b>{l.nameEn || l.nameZh}</b>
                      <small>{[l.productCode, l.specEn || l.spec].filter(Boolean).join(' · ')}</small>
                    </td>
                    <td className="r">{`${grouped(l.quantity)} ${l.unitCode}`}</td>
                    <td className="r">{fixed(l.unitPrice, digits)}</td>
                    <td className="r">{fixed(l.credit, digits)}</td>
                  </tr>
                ))}
              </tbody>
              <tbody className="sums">
                <tr className="grand">
                  <td colSpan={4}>TOTAL CREDIT</td>
                  <td>
                    {d.currencyCode} {fixed(d.total, digits)}
                  </td>
                </tr>
              </tbody>
            </table>
            <p className="words">{amountInWords(d.total, lookups?.currencies.find((c) => c.code === d.currencyCode)?.nameEn ?? d.currencyCode, digits)}</p>
            {d.remark && (
              <div className="keep">
                <h3>Description</h3>
                <p>{d.remark}</p>
              </div>
            )}
            {d.replace && (
              <div className="keep">
                <h3>Replacement</h3>
                <p>The goods above will be shipped again and invoiced separately.</p>
              </div>
            )}
            <footer className="sheet-two keep">
              <div />
              <div>
                For and on behalf of the Seller
                {seal}
              </div>
            </footer>
          </article>
        );
      }}
    </PrintFrame>
  );
}
