import { describe, expect, it } from 'vitest';
import { emailFor, followUpEmail, sampleEmail } from '../src/sales/email';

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
  it('追问报价:过期了就说过期;分批的写上各自交期', () => {
    const at = (today: string) => followUpEmail({ ...doc, date: '2027-01-01' }, '陈晓', today).body;
    expect(at('2027-01-10')).toContain('The prices are valid until 31 Jan 2027.');
    expect(at('2027-02-01')).toMatch(/has expired/);
    expect(at('2027-02-01')).not.toMatch(/valid until|null|undefined/);
    expect(emailFor('orders', { ...doc, lines: [{ ...doc.lines[0], deliveryDate: '2027-03-01' }] }, 'x').body).toContain('USD 1.2345, delivery 01 Mar 2027');
  });
  it('样品:没填快递的不写', () => {
    const row = { code: 'SP1', contactName: '', courier: '', trackingNo: '', sentDate: '2027-01-02', items: [{ name: '杯', nameEn: 'Cup', quantity: '2', unitCode: 'PCS' }] };
    const sent = sampleEmail('sent', row, '陈晓', 'Yuanhang');
    expect(sent.subject).toBe('Samples SP1 sent');
    expect(sent.body).toContain('sent to you on 02 Jan 2027.\n\n- Cup: 2 PCS\n\nPlease let us know');
    expect(sampleEmail('ask', { ...row, courier: 'DHL', trackingNo: '99' }, 'x', 'y').body).toContain('by DHL on 02 Jan 2027 (tracking number 99).');
  });
  it('形式发票写上版本和客户的订单号', () => {
    const { body } = emailFor('orders', { ...doc, code: 'SO1', revision: 2, customerRef: 'PO-7', contactName: '' }, '陈晓');
    expect(body).toContain('Dear Sir or Madam,\n\nPlease find attached our proforma invoice SO1 (revision 2) for your order PO-7.');
  });
});
