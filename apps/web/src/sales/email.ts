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
    ...doc.lines.map((l: Row) => `- ${l.nameEn || l.nameZh}: ${grouped(l.quantity)} ${l.unitCode}${Number(l.unitPrice) === 0 ? ', free of charge' : ` at ${doc.currencyCode} ${fixed(l.unitPrice, doc.currencyDecimals)}`}${l.deliveryDate ? `, delivery ${englishDate(l.deliveryDate)}` : ''}`),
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

const letter = (contact: string, lines: (string | false | null | undefined)[], sender: string, company: string) =>
  [`Dear ${contact || 'Sir or Madam'},`, '', ...lines.filter((x) => typeof x === 'string'), '', 'Best regards,', sender, company].join('\n');

/** 报价发出几天后追问结果。过期的不说还有效 */
export function followUpEmail(doc: Row, sender: string, today: string) {
  const company = doc.seller.nameEn || doc.seller.nameZh;
  return {
    subject: `Following up on quotation ${doc.code} from ${company}`,
    body: letter(
      doc.contactName,
      [
        `We sent you our quotation ${doc.code} on ${englishDate(doc.date)}${doc.customerRef ? ` for your enquiry ${doc.customerRef}` : ''} and would like to know if you have had a chance to review it.`,
        '',
        ...doc.lines.map((l: Row) => `- ${l.nameEn || l.nameZh}: ${grouped(l.quantity)} ${l.unitCode}`),
        '',
        doc.validUntil && (doc.validUntil >= today ? `The prices are valid until ${englishDate(doc.validUntil)}.` : 'The quotation has expired. We can send you an updated one if you are still interested.'),
        'If the price, quantity or specification needs to be adjusted, please let us know.',
      ],
      sender,
      company,
    ),
  };
}

/** 样品寄出后告诉客户单号,或者过几天问意见 */
export function sampleEmail(kind: 'sent' | 'ask', row: Row, sender: string, company: string) {
  const items = row.items.map((x: Row) => `- ${x.nameEn || x.name}: ${grouped(x.quantity)} ${x.unitCode}`);
  const shipped = `${row.courier ? ` by ${row.courier}` : ''}${row.sentDate ? ` on ${englishDate(row.sentDate)}` : ''}`;
  return kind === 'sent'
    ? {
        subject: `Samples ${row.code} sent${row.trackingNo ? `, tracking number ${row.trackingNo}` : ''}`,
        body: letter(row.contactName, [`The samples below were sent to you${shipped}.`, '', ...items, '', row.trackingNo ? `Tracking number: ${row.trackingNo}` : null, 'Please let us know when they arrive.'], sender, company),
      }
    : {
        subject: `Your feedback on samples ${row.code}`,
        body: letter(row.contactName, [`We sent you the samples below${shipped}${row.trackingNo ? ` (tracking number ${row.trackingNo})` : ''}.`, '', ...items, '', 'Have you received them, and are they what you need? If anything should be changed, please tell us and we will work on it.'], sender, company),
      };
}

/** 催款邮件:按币种列出过期没付的订单。金额已经是固定小数位 */
export function reminderEmail(d: Row, sender: string) {
  const money = (r: Row) => `${r.currencyCode} ${grouped(r.amount)}`;
  const totals = d.totals.map(money).join(' and ');
  return {
    subject: `Payment reminder from ${d.company}: ${totals} overdue`,
    body: [
      `Dear ${d.contactName || 'Sir or Madam'},`,
      '',
      'We hope you are well. According to our records, the following payments are past their due date:',
      '',
      ...d.items.map((r: Row) => `- ${r.code}${r.customerRef ? ` (your order ${r.customerRef})` : ''}: ${money(r)}, due on ${englishDate(r.date)}`),
      '',
      `Total overdue: ${totals}`,
      '',
      'Could you please let us know when we can expect the payment? If it has already been sent, please share the bank slip so that we can update our records.',
      '',
      'Best regards,',
      sender,
      d.company,
    ].join('\n'),
  };
}
