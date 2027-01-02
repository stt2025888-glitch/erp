import { useEffect, useState } from 'react';
import { MailOutlined, PrinterOutlined } from '@ant-design/icons';
import { Alert, Button, Checkbox, Result, Spin } from 'antd';
import { useQuery } from '@tanstack/react-query';
import { useParams } from 'react-router';
import { amountInWords, SALES_KINDS, type SalesKind } from '@erp/shared';
import { api, useLookups, type Row } from '../api';
import { countryName } from '../countries';
import { errorText, useI18n, type Key } from '../i18n';
import { grouped } from '../ui';
import { englishDate, fixed, SheetHead } from './common';
import { EmailModal } from './EmailModal';

/** 给客户的英文单据,A4 纸。内容全部来自单据当时保存的内容,不读基础资料 */
export function SalesPrint() {
  const { t } = useI18n();
  const params = useParams();
  const kind = SALES_KINDS.find((k) => k === params.kind) as SalesKind | undefined;
  const record = useQuery({
    queryKey: ['sales', kind, 'record', params.id],
    queryFn: () => api('GET', `/sales/${kind}/${params.id}`),
    enabled: Boolean(kind),
  });
  const lookups = useLookups();
  const doc = record.data;
  const [writing, setWriting] = useState(false);
  const [seal, setSeal] = useState(true);
  const [pictures, setPictures] = useState(true);
  useEffect(() => {
    if (doc) document.title = `${doc.code}${doc.revision > 1 ? ` Rev.${doc.revision}` : ''}`; // 存成 PDF 时的文件名
  }, [doc]);

  if (!kind || record.error) return <Result status="warning" title={errorText(t, record.error?.message ?? 'notFound')} />;
  if (!doc || !lookups.data) return <Spin size="large" style={{ margin: '20vh auto', display: 'block' }} />;
  if (!['EFFECTIVE', 'DONE'].includes(doc.status)) return <Result status="info" title={t('sales.notPrintable')} />;

  const { seller, bank, lines, charges } = doc;
  const digits = doc.currencyDecimals;
  const place = ['C', 'D'].includes(doc.tradeTerm[0]) ? doc.destinationPort : doc.loadingPort;
  const currencyName = lookups.data.currencies.find((c) => c.code === doc.currencyCode)?.nameEn ?? doc.currencyCode;
  const missing = (
    [
      [!seller.nameEn, 'sales.missing.seller'],
      [!seller.addressEn, 'sales.missing.address'],
      [kind === 'orders' && !bank, 'sales.missing.bank'],
      [lines.some((l: Row) => !l.nameEn), 'sales.missing.names'],
    ] as [boolean, Key][]
  ).filter(([yes]) => yes);
  const terms = [
    ['Trade term', [doc.tradeTerm, place, '(Incoterms® 2020)'].filter(Boolean).join(' ')],
    ['Port of loading', doc.loadingPort],
    ['Port of destination', doc.destinationPort],
    ['Payment', doc.paymentTerm.nameEn],
    ['Delivery date', doc.deliveryDate && englishDate(doc.deliveryDate)],
    ['Lead time', doc.leadTime],
    ['Quantity tolerance', doc.tolerancePercent !== '0' && `±${doc.tolerancePercent}% in quantity and amount`],
    ['Valid until', doc.validUntil && englishDate(doc.validUntil)],
  ].filter(([, v]) => v);

  return (
    <div className="print-page">
      <div className="print-tools">
        <Button type="primary" icon={<PrinterOutlined />} onClick={() => window.print()}>
          {t('sales.print')}
        </Button>
        <Button icon={<MailOutlined />} onClick={() => setWriting(true)}>
          {t('email.title')}
        </Button>
        {writing && <EmailModal kind={kind} doc={doc} onClose={() => setWriting(false)} />}
        {lines.some((l: Row) => l.imageId) && (
          <Checkbox checked={pictures} onChange={(e) => setPictures(e.target.checked)}>
            {t('photo.print')}
          </Checkbox>
        )}
        {seller.sealId && (
          <Checkbox checked={seal} onChange={(e) => setSeal(e.target.checked)}>
            {t('photo.seal')}
          </Checkbox>
        )}
        <span className="muted">{t('sales.printHint')}</span>
        {missing.length > 0 && (
          <Alert
            type="warning"
            showIcon
            title={t('sales.printMissing', { items: missing.map(([, key]) => t(key)).join(', ') })}
            description={t('sales.missingHow')}
          />
        )}
      </div>
      <article className="sheet" lang="en">
        <SheetHead seller={seller} />
        <h2>{kind === 'orders' ? 'PROFORMA INVOICE' : 'QUOTATION'}</h2>
        <div className="sheet-two">
          <div>
            <h3>{kind === 'orders' ? 'Buyer' : 'To'}</h3>
            <b>{doc.customerName}</b>
            <p>{countryName('en', doc.customerCountry)}</p>
            {doc.contactName && <p>Attn: {doc.contactName}</p>}
            {doc.shipTo && (
              <>
                <h3>Ship to</h3>
                <p>{doc.shipTo}</p>
              </>
            )}
          </div>
          <dl>
            <dt>No.</dt>
            <dd>
              <b>{doc.code}</b>
            </dd>
            <dt>Date</dt>
            <dd>{englishDate(doc.date)}</dd>
            {doc.revision > 1 && (
              <>
                <dt>Revision</dt>
                <dd>{doc.revision}</dd>
              </>
            )}
            {doc.customerRef && (
              <>
                <dt>{kind === 'orders' ? 'Your PO No.' : 'Your ref.'}</dt>
                <dd>{doc.customerRef}</dd>
              </>
            )}
          </dl>
        </div>
        <table>
          <thead>
            <tr>
              <th>No.</th>
              <th>Description of goods</th>
              <th className="r">Quantity</th>
              <th className="r">Unit price ({doc.currencyCode})</th>
              <th className="r">Amount ({doc.currencyCode})</th>
            </tr>
          </thead>
          <tbody>
            {lines.map((l: Row, i: number) => (
              <tr key={l.id}>
                <td>{i + 1}</td>
                <td>
                  {pictures && l.imageId && <img src={`/api/product-images/${l.imageId}`} alt="" />}
                  <b>{l.nameEn || l.nameZh}</b>
                  <small>{[l.productCode, l.customerItemNo && `Your item ${l.customerItemNo}`, l.specEn || l.spec, l.hsCode && `HS ${l.hsCode}`].filter(Boolean).join(' · ')}</small>
                  {l.deliveryDate && <small>Delivery: {englishDate(l.deliveryDate)}</small>}
                  {l.remark && <small>{l.remark}</small>}
                </td>
                <td className="r">{`${grouped(l.quantity)} ${l.unitCode}`}</td>
                <td className="r">{fixed(l.unitPrice, digits)}</td>
                <td className="r">{fixed(l.amount, digits)}</td>
              </tr>
            ))}
          </tbody>
          <tbody className="sums">
            {doc.goodsAmount !== doc.total && (
              <tr>
                <td colSpan={4}>Subtotal</td>
                <td>{fixed(doc.goodsAmount, digits)}</td>
              </tr>
            )}
            {doc.discount !== '0' && (
              <tr>
                <td colSpan={4}>Discount</td>
                <td>-{fixed(doc.discount, digits)}</td>
              </tr>
            )}
            {charges.map((c: Row) => (
              <tr key={c.id}>
                <td colSpan={4}>{c.name}</td>
                <td>{fixed(c.amount, digits)}</td>
              </tr>
            ))}
            <tr className="grand">
              <td colSpan={4}>
                TOTAL {doc.tradeTerm} {place}
              </td>
              <td>
                {doc.currencyCode} {fixed(doc.total, digits)}
              </td>
            </tr>
          </tbody>
        </table>
        <p className="words">{amountInWords(doc.total, currencyName, digits)}</p>
        <div className="sheet-two keep">
          <div>
            <h3>Terms</h3>
            <dl>
              {terms.map(([name, value]) => (
                <div key={name}>
                  <dt>{name}</dt>
                  <dd>{value}</dd>
                </div>
              ))}
            </dl>
          </div>
          {bank && (
            <div>
              <h3>Bank details</h3>
              <dl>
                {(
                  [
                    ['Beneficiary', bank.accountName],
                    ['Account No.', bank.accountNo],
                    ['Bank', bank.bankName],
                    ['Address', bank.bankAddress],
                    ['SWIFT', bank.swift],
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
        {doc.remark && (
          <div className="keep">
            <h3>Remarks</h3>
            <p>{doc.remark}</p>
          </div>
        )}
        <footer className="sheet-two keep">
          <div>
            For and on behalf of the Seller
            {seller.sealId && seal && <img src={`/api/company-images/${seller.sealId}`} alt="" />}
          </div>
          <div>{kind === 'orders' ? 'Confirmed by the Buyer' : ''}</div>
        </footer>
      </article>
    </div>
  );
}
