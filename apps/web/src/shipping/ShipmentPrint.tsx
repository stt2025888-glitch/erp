import { useQuery } from '@tanstack/react-query';
import { useParams } from 'react-router';
import { amountInWords } from '@erp/shared';
import { api, useLookups, type Row } from '../api';
import { countryName } from '../countries';
import { useI18n, type Key } from '../i18n';
import { englishDate, fixed, PrintFrame } from '../print';
import { grouped } from '../ui';
import { sumOf } from './ShipmentView';

/** 商业发票和装箱单,英文,A4 纸。内容全部来自发货单当时保存的内容 */
export function ShipmentPrint() {
  const { t } = useI18n();
  const { id, kind } = useParams();
  const invoice = kind !== 'packing';
  const record = useQuery({ queryKey: ['shipments', 'record', id], queryFn: () => api('GET', `/shipments/${id}`) });
  const lookups = useLookups().data;
  const doc = lookups && record.data;
  const missing = doc
    ? (
        [
          [!doc.seller.nameEn, 'sales.missing.seller'],
          [!doc.seller.addressEn, 'sales.missing.address'],
          [invoice && !doc.bank, 'sales.missing.bank'],
          [doc.lines.some((l: Row) => !l.nameEn), 'sales.missing.names'],
          [!invoice && doc.lines.some((l: Row) => l.cartons === null || l.grossWeight === null || l.volume === null), 'shipping.missingPacking'],
        ] as [boolean, Key][]
      ).flatMap(([yes, key]) => (yes ? [t(key)] : []))
    : [];
  return (
    <PrintFrame
      doc={doc}
      error={record.error?.message}
      ready={doc && ['READY', 'SHIPPED'].includes(doc.status)}
      name={doc && `${invoice ? 'CI' : 'PL'} ${doc.code}`}
      notReady={t('shipping.notPrintable')}
      missing={missing}
      missingHow={t('shipping.missingHow')}
    >
      {(d) => (
        <article className="sheet" lang="en">
          <header>
            <h1>{d.seller.nameEn || d.seller.nameZh}</h1>
            <p>{d.seller.addressEn || d.seller.addressZh}</p>
            <p>{[d.seller.phone && `Tel: ${d.seller.phone}`, d.seller.email && `Email: ${d.seller.email}`].filter(Boolean).join('   ')}</p>
          </header>
          <h2>{invoice ? 'COMMERCIAL INVOICE' : 'PACKING LIST'}</h2>
          <Parties doc={d} />
          {invoice ? <InvoiceTable doc={d} currencyName={lookups?.currencies.find((c) => c.code === d.currencyCode)?.nameEn ?? d.currencyCode} /> : <PackingTable doc={d} />}
          <div className="sheet-two keep">
            {d.marks ? (
              <div>
                <h3>Shipping marks</h3>
                <p style={{ whiteSpace: 'pre-line' }}>{d.marks}</p>
              </div>
            ) : (
              <div />
            )}
            {invoice && d.bank && (
              <div>
                <h3>Bank details</h3>
                <dl>
                  {(
                    [
                      ['Beneficiary', d.bank.accountName],
                      ['Account No.', d.bank.accountNo],
                      ['Bank', d.bank.bankName],
                      ['Address', d.bank.bankAddress],
                      ['SWIFT', d.bank.swift],
                    ] as const
                  )
                    .filter(([, v]) => v)
                    .map(([name, value]) => (
                      <div key={name}>
                        <dt>{name}</dt>
                        <dd>{value}</dd>
                      </div>
                    ))}
                </dl>
              </div>
            )}
          </div>
          {d.remark && (
            <div className="keep">
              <h3>Remarks</h3>
              <p>{d.remark}</p>
            </div>
          )}
          <footer className="sheet-two keep">
            <div />
            <div>For and on behalf of the Seller</div>
          </footer>
        </article>
      )}
    </PrintFrame>
  );
}

function Parties({ doc: d }: { doc: Row }) {
  const refs = [...new Set(d.lines.map((l: Row) => l.customerRef).filter(Boolean))];
  const rows = [
    ['Date', englishDate(d.shippedOn ?? d.date)],
    ['Order No.', [...new Set(d.lines.map((l: Row) => l.orderCode))].join(', ')],
    ['Your PO No.', refs.join(', ')],
    ['Port of loading', d.loadingPort],
    ['Port of destination', d.destinationPort],
    ['Vessel / voyage', d.vessel],
    ['Container No.', d.containerNo],
    ['Seal No.', d.sealNo],
    ['B/L No.', d.blNo],
  ].filter(([, v]) => v);
  return (
    <div className="sheet-two">
      <div>
        <h3>Buyer</h3>
        <b>{d.customerName}</b>
        <p>{countryName('en', d.customerCountry)}</p>
        {d.shipTo && (
          <>
            <h3>Consignee</h3>
            <p style={{ whiteSpace: 'pre-line' }}>{d.shipTo}</p>
          </>
        )}
        {d.notifyParty && (
          <>
            <h3>Notify party</h3>
            <p style={{ whiteSpace: 'pre-line' }}>{d.notifyParty}</p>
          </>
        )}
      </div>
      <dl>
        <dt>No.</dt>
        <dd>
          <b>{d.code}</b>
        </dd>
        {rows.map(([name, value]) => [<dt key={name}>{name}</dt>, <dd key={`${name}-v`}>{value}</dd>])}
      </dl>
    </div>
  );
}

const Goods = ({ line }: { line: Row }) => (
  <td>
    <b>{line.nameEn || line.nameZh}</b>
    <small>{[line.productCode, line.specEn || line.spec, line.hsCode && `HS ${line.hsCode}`].filter(Boolean).join(' · ')}</small>
    {line.remark && <small>{line.remark}</small>}
  </td>
);

function InvoiceTable({ doc: d, currencyName }: { doc: Row; currencyName: string }) {
  const digits = d.currencyDecimals;
  const place = ['C', 'D'].includes(d.tradeTerm[0]) ? d.destinationPort : d.loadingPort;
  return (
    <>
      <table>
        <thead>
          <tr>
            <th>No.</th>
            <th>Description of goods</th>
            <th className="r">Quantity</th>
            <th className="r">Unit price ({d.currencyCode})</th>
            <th className="r">Amount ({d.currencyCode})</th>
          </tr>
        </thead>
        <tbody>
          {d.lines.map((l: Row, i: number) => (
            <tr key={l.id}>
              <td>{i + 1}</td>
              <Goods line={l} />
              <td className="r">{`${grouped(l.quantity)} ${l.unitCode}`}</td>
              <td className="r">{fixed(l.unitPrice, digits)}</td>
              <td className="r">{fixed(l.amount, digits)}</td>
            </tr>
          ))}
        </tbody>
        <tbody className="sums">
          {d.goodsAmount !== d.total && (
            <tr>
              <td colSpan={4}>Subtotal</td>
              <td>{fixed(d.goodsAmount, digits)}</td>
            </tr>
          )}
          {d.discount !== '0' && (
            <tr>
              <td colSpan={4}>Discount</td>
              <td>-{fixed(d.discount, digits)}</td>
            </tr>
          )}
          {d.charges.map((c: Row) => (
            <tr key={c.id}>
              <td colSpan={4}>{c.name}</td>
              <td>{fixed(c.amount, digits)}</td>
            </tr>
          ))}
          <tr className="grand">
            <td colSpan={4}>
              TOTAL {d.tradeTerm} {place}
            </td>
            <td>
              {d.currencyCode} {fixed(d.total, digits)}
            </td>
          </tr>
        </tbody>
      </table>
      <p className="words">{amountInWords(d.total, currencyName, digits)}</p>
      <p>
        Trade term: {[d.tradeTerm, place, '(Incoterms® 2020)'].filter(Boolean).join(' ')}
        {d.paymentTerm && `. Payment: ${d.paymentTerm.nameEn}`}
      </p>
    </>
  );
}

function PackingTable({ doc: d }: { doc: Row }) {
  const units = [...new Set(d.lines.map((l: Row) => l.unitCode))] as string[];
  const show = (v: string | null, decimals: number) => (v === null ? '' : fixed(v, decimals));
  return (
    <table>
      <thead>
        <tr>
          <th>No.</th>
          <th>Description of goods</th>
          <th className="r">Quantity</th>
          <th className="r">Cartons</th>
          <th className="r">N.W. (kg)</th>
          <th className="r">G.W. (kg)</th>
          <th className="r">Volume (m³)</th>
        </tr>
      </thead>
      <tbody>
        {d.lines.map((l: Row, i: number) => (
          <tr key={l.id}>
            <td>{i + 1}</td>
            <Goods line={l} />
            <td className="r">{`${grouped(l.quantity)} ${l.unitCode}`}</td>
            <td className="r">{l.cartons === null ? '' : grouped(String(l.cartons))}</td>
            <td className="r">{show(l.netWeight, 2)}</td>
            <td className="r">{show(l.grossWeight, 2)}</td>
            <td className="r">{show(l.volume, 3)}</td>
          </tr>
        ))}
      </tbody>
      <tbody className="sums">
        <tr className="grand">
          <td colSpan={2}>TOTAL</td>
          <td>
            {units.map((u) => (
              <div key={u}>{`${grouped(sumOf(d.lines.filter((l: Row) => l.unitCode === u), 'quantity', 4))} ${u}`}</div>
            ))}
          </td>
          <td>{grouped(sumOf(d.lines, 'cartons', 0))}</td>
          <td>{fixed(sumOf(d.lines, 'netWeight', 4), 2)}</td>
          <td>{fixed(sumOf(d.lines, 'grossWeight', 4), 2)}</td>
          <td>{fixed(sumOf(d.lines, 'volume', 6), 3)}</td>
        </tr>
      </tbody>
    </table>
  );
}
