import { describe, expect, it } from 'vitest';
import { emailFor } from '../src/sales/email';

const doc = {
  code: 'QT1', revision: 1, contactName: 'Anna', customerRef: '', currencyCode: 'USD', currencyDecimals: 2, total: '1234.5', tradeTerm: 'CIF',
  loadingPort: 'Ningbo', destinationPort: 'Hamburg', deliveryDate: null, leadTime: '', validUntil: '2027-01-31', paymentTerm: { nameEn: 'T/T' },
  seller: { nameZh: '远航', nameEn: 'Yuanhang' }, lines: [{ nameZh: '杯', nameEn: 'Cup', quantity: '1000', unitCode: 'PCS', unitPrice: '1.2345' }],
};

describe('发给客户的邮件', () => {
  it('只写单据上有的内容,没填的不出现', () => {
    const { subject, body } = emailFor('quotations', doc, '陈晓');
    expect(subject).toBe('Quotation QT1 from Yuanhang');
    expect(body).toContain('Dear Anna,\n\nPlease find attached our quotation QT1.');
    expect(body).toContain('- Cup: 1,000 PCS at USD 1.2345\n\nTotal: USD 1,234.50, CIF Hamburg\nPayment: T/T\nValid until: 31 Jan 2027\n');
    expect(body).not.toMatch(/Lead time|Delivery|null|undefined/);
    expect(body.endsWith('Best regards,\n陈晓\nYuanhang')).toBe(true);
  });
  it('形式发票写上版本和客户的订单号', () => {
    const { body } = emailFor('orders', { ...doc, code: 'SO1', revision: 2, customerRef: 'PO-7', contactName: '' }, '陈晓');
    expect(body).toContain('Dear Sir or Madam,\n\nPlease find attached our proforma invoice SO1 (revision 2) for your order PO-7.');
  });
});
