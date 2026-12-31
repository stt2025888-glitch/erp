import type { SalesKind } from '@erp/shared';
import type { Row } from '../api';
import { grouped } from '../ui';
import { englishDate, fixed } from './common';

/** 发报价单或形式发票时的英文邮件。只写单据上有的内容,不替使用者承诺别的 */
export function emailFor(kind: SalesKind, doc: Row, sender: string) {
  const name = `${kind === 'orders' ? 'proforma invoice' : 'quotation'} ${doc.code}${doc.revision > 1 ? ` (revision ${doc.revision})` : ''}`;
  const company = doc.seller.nameEn || doc.seller.nameZh;
  const place = ['C', 'D'].includes(doc.tradeTerm[0]) ? doc.destinationPort : doc.loadingPort;
  const facts = [
    ...doc.lines.map((l: Row) => `- ${l.nameEn || l.nameZh}: ${grouped(l.quantity)} ${l.unitCode}${Number(l.unitPrice) === 0 ? ', free of charge' : ` at ${doc.currencyCode} ${fixed(l.unitPrice, doc.currencyDecimals)}`}`),
    `\nTotal: ${doc.currencyCode} ${fixed(doc.total, doc.currencyDecimals)}, ${[doc.tradeTerm, place].filter(Boolean).join(' ')}`,
    doc.paymentTerm?.nameEn && `Payment: ${doc.paymentTerm.nameEn}`,
    doc.deliveryDate && `Delivery date: ${englishDate(doc.deliveryDate)}`,
    doc.leadTime && `Lead time: ${doc.leadTime}`,
    doc.validUntil && `Valid until: ${englishDate(doc.validUntil)}`,
  ].filter(Boolean);
  const opening =
    kind === 'orders'
      ? `Please find attached our ${name}${doc.customerRef ? ` for your order ${doc.customerRef}` : ''}.`
      : `Please find attached our ${name}${doc.customerRef ? ` for your enquiry ${doc.customerRef}` : ''}.`;
  return {
    subject: `${name[0]!.toUpperCase()}${name.slice(1)} from ${company}`,
    body: [
      `Dear ${doc.contactName || 'Sir or Madam'},`,
      '',
      opening,
      '',
      ...facts,
      '',
      kind === 'orders' ? 'Please check the details and let us know if anything needs to be changed.' : 'Please let us know if you have any questions.',
      '',
      'Best regards,',
      sender,
      company,
    ].join('\n'),
  };
}
