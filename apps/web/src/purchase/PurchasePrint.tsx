import { useQuery } from '@tanstack/react-query';
import { useParams } from 'react-router';
import { api, type Row } from '../api';
import { englishDate, fixed, PrintFrame } from '../print';
import { useI18n } from '../i18n';
import { grouped } from '../ui';

/** 给供应商的采购合同,A4 纸,中英对照。内容全部来自单据当时保存的内容 */
export function PurchasePrint() {
  const { t } = useI18n();
  const { id } = useParams();
  const record = useQuery({ queryKey: ['purchase', 'record', id], queryFn: () => api('GET', `/purchase/orders/${id}`) });
  const doc = record.data;
  return (
    <PrintFrame
      doc={doc}
      error={record.error?.message}
      ready={doc && ['EFFECTIVE', 'DONE'].includes(doc.status)}
      name={doc && `${doc.code}${doc.revision > 1 ? ` Rev.${doc.revision}` : ''}`}
      notReady={t('sales.notPrintable')}
    >
      {(d, seal) => (
        <article className="sheet">
          <header>
            {d.buyer.logoId && <img src={`/api/company-images/${d.buyer.logoId}`} alt="" />}
            <h1>{d.buyer.nameZh}</h1>
            {d.buyer.nameEn && <p>{d.buyer.nameEn}</p>}
            <p>{d.buyer.addressZh || d.buyer.addressEn}</p>
            <p>{[d.buyer.phone, d.buyer.email].filter(Boolean).join('   ')}</p>
          </header>
          <h2>采购合同 PURCHASE ORDER</h2>
          <div className="sheet-two">
            <div>
              <h3>供应商 Supplier</h3>
              <b>{d.supplierName}</b>
              {d.supplierNameEn && <p>{d.supplierNameEn}</p>}
              <p>{d.supplierAddress}</p>
              {d.contactName && <p>联系人 Attn: {d.contactName}</p>}
              {d.deliverTo && (
                <>
                  <h3>送货地址 Deliver to</h3>
                  <p>{d.deliverTo}</p>
                </>
              )}
            </div>
            <dl>
              <dt>编号 No.</dt>
              <dd>
                <b>{d.code}</b>
              </dd>
              <dt>日期 Date</dt>
              <dd>{englishDate(d.date)}</dd>
              {d.revision > 1 && (
                <>
                  <dt>版本 Rev.</dt>
                  <dd>{d.revision}</dd>
                </>
              )}
              <dt>交货 Delivery</dt>
              <dd>
                <b>{englishDate(d.deliveryDate)}</b>
              </dd>
              <dt>付款 Payment</dt>
              <dd>{d.paymentTerm.nameZh}</dd>
            </dl>
          </div>
          <table>
            <thead>
              <tr>
                <th>No.</th>
                <th>品名规格 Description</th>
                <th className="r">数量 Quantity</th>
                <th className="r">单价 Price ({d.currencyCode})</th>
                <th className="r">金额 Amount ({d.currencyCode})</th>
              </tr>
            </thead>
            <tbody>
              {d.lines.map((l: Row, i: number) => (
                <tr key={l.id}>
                  <td>{i + 1}</td>
                  <td>
                    <b>{l.nameZh}</b>
                    <small>{[l.productCode, l.spec, l.nameEn].filter(Boolean).join(' · ')}</small>
                    {l.remark && <small>{l.remark}</small>}
                  </td>
                  <td className="r">{`${grouped(l.quantity)} ${l.unitCode}`}</td>
                  <td className="r">{fixed(l.unitPrice, d.currencyDecimals)}</td>
                  <td className="r">{fixed(l.amount, d.currencyDecimals)}</td>
                </tr>
              ))}
            </tbody>
            <tbody className="sums">
              <tr className="grand">
                <td colSpan={4}>合计 TOTAL</td>
                <td>
                  {d.currencyCode} {fixed(d.total, d.currencyDecimals)}
                </td>
              </tr>
            </tbody>
          </table>
          {d.tolerancePercent !== '0' && <p>数量允许多交 {d.tolerancePercent}%。</p>}
          {d.remark && (
            <div className="keep">
              <h3>备注 Remarks</h3>
              <p>{d.remark}</p>
            </div>
          )}
          <footer className="sheet-two keep">
            <div>
              需方盖章 Buyer
              {seal}
            </div>
            <div>供方盖章 Supplier</div>
          </footer>
        </article>
      )}
    </PrintFrame>
  );
}
