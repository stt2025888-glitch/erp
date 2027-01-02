import { useQuery } from '@tanstack/react-query';
import { useParams } from 'react-router';
import { api, type Row } from '../api';
import { useI18n } from '../i18n';
import { englishDate, PrintFrame } from '../print';
import { grouped } from '../ui';

/** 给供应商填价格的空白询价单,A4 纸,中英对照。不写别家的价格,也不写上次的价格 */
export function RequestPrint() {
  const { t } = useI18n();
  const { id } = useParams();
  const record = useQuery({ queryKey: ['purchase', 'request', id], queryFn: () => api('GET', `/purchase/requests/${id}`) });
  const doc = record.data;
  return (
    <PrintFrame doc={doc} error={record.error?.message} ready={doc && doc.status !== 'VOID'} name={doc && `${doc.code}`} notReady={t('sales.notPrintable')}>
      {(d) => (
        <article className="sheet">
          <header>
            {d.buyer.logoId && <img src={`/api/company-images/${d.buyer.logoId}`} alt="" />}
            <h1>{d.buyer.nameZh}</h1>
            {d.buyer.nameEn && <p>{d.buyer.nameEn}</p>}
            <p>{d.buyer.addressZh || d.buyer.addressEn}</p>
            <p>{[d.buyer.phone, d.buyer.email].filter(Boolean).join('   ')}</p>
          </header>
          <h2>询价单 REQUEST FOR QUOTATION</h2>
          <div className="sheet-two">
            <div>
              <h3>供应商 Supplier</h3>
              <p className="blank-line" />
              <h3>联系人和电话 Contact</h3>
              <p className="blank-line" />
            </div>
            <dl>
              <dt>编号 No.</dt>
              <dd>
                <b>{d.code}</b>
              </dd>
              <dt>日期 Date</dt>
              <dd>{englishDate(d.date)}</dd>
              {d.neededOn && (
                <>
                  <dt>交货 Needed by</dt>
                  <dd>
                    <b>{englishDate(d.neededOn)}</b>
                  </dd>
                </>
              )}
              <dt>询价人 From</dt>
              <dd>{d.createdByName}</dd>
            </dl>
          </div>
          <table className="boxed">
            <thead>
              <tr>
                <th>No.</th>
                <th>品名规格 Description</th>
                <th className="r">数量 Quantity</th>
                <th style={{ width: '24mm' }}>单价 Price</th>
                <th style={{ width: '24mm' }}>起订量 MOQ</th>
                <th style={{ width: '30mm' }}>备注 Remarks</th>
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
                  <td />
                  <td />
                  <td />
                </tr>
              ))}
            </tbody>
          </table>
          {d.remark && (
            <div className="keep">
              <h3>要求 Requirements</h3>
              <p>{d.remark}</p>
            </div>
          )}
          <div className="sheet-two keep" style={{ marginTop: 18 }}>
            {['币种 Currency', '含税 Tax included (是 Yes / 否 No)', '交期(天) Lead time (days)', '报价有效期 Valid until', '付款条件 Payment terms', '另收费用 Other charges'].map((label) => (
              <div key={label}>
                <h3>{label}</h3>
                <p className="blank-line" />
              </div>
            ))}
          </div>
          <footer className="sheet-two keep">
            <div />
            <div>供应商签章 Supplier</div>
          </footer>
        </article>
      )}
    </PrintFrame>
  );
}
