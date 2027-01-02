import { useQuery } from '@tanstack/react-query';
import { useParams } from 'react-router';
import { chineseAmount, type PaymentRequestStatus } from '@erp/shared';
import { api, useMe, type Row } from '../api';
import { useI18n } from '../i18n';
import { fixed, PrintFrame } from '../print';
import { expenseNote } from './common';

/** 付款申请单:要纸质签字存档的公司用 */
export function PaymentRequestPrint() {
  const { t } = useI18n();
  const { id } = useParams();
  const company = useMe().data?.company;
  const record = useQuery({ queryKey: ['finance', 'request', id], queryFn: () => api('GET', `/finance/requests/${id}`) });
  const doc = record.data;
  return (
    <PrintFrame doc={doc} error={record.error?.message} ready={['PENDING', 'APPROVED', 'PAID'].includes(doc?.status)} name={doc?.code} notReady={t('payreq.noPrint')}>
      {(d) => (
        <article className="sheet">
          <header>
            <h1>{company?.nameZh}</h1>
          </header>
          <h2>付款申请单</h2>
          <div className="sheet-two">
            <dl>
              <dt>收款方</dt>
              <dd>
                <b>{d.payeeName}</b>
              </dd>
              <dt>收款账号</dt>
              <dd>{d.payeeAccount}</dd>
              <dt>状态</dt>
              <dd>{[t(`payreq.status.${d.status as PaymentRequestStatus}`), d.reviewedByName && t('payreq.reviewedBy', { name: d.reviewedByName })].filter(Boolean).join('，')}</dd>
            </dl>
            <dl>
              <dt>编号</dt>
              <dd>{d.code}</dd>
              <dt>申请日期</dt>
              <dd>{d.date}</dd>
              <dt>希望哪天前付</dt>
              <dd>{d.payBy}</dd>
              <dt>申请人</dt>
              <dd>{d.createdByName}</dd>
            </dl>
          </div>
          <table>
            <thead>
              <tr>
                <th>No.</th>
                <th>单据</th>
                <th>内容</th>
                <th className="r">单据总额</th>
                <th className="r">已付</th>
                <th className="r">{`申请 ${d.currencyCode}`}</th>
              </tr>
            </thead>
            <tbody>
              {d.lines.map((l: Row, i: number) => (
                <tr key={l.id}>
                  <td>{i + 1}</td>
                  <td>{l.code}</td>
                  <td>{l.kind === 'EXPENSE' ? expenseNote(t, l.note) : l.note}</td>
                  <td className="r">{l.total && fixed(l.total, 2)}</td>
                  <td className="r">{l.paid && fixed(l.paid, 2)}</td>
                  <td className="r">
                    <b>{fixed(l.amount, 2)}</b>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
          <table className="sums">
            <tbody>
              <tr className="grand">
                <td>{`合计 ${d.currencyCode} ${fixed(d.amount, 2)}`}</td>
              </tr>
            </tbody>
          </table>
          {d.currencyCode === 'CNY' && (
            <p>
              人民币大写：<b>{chineseAmount(d.amount)}</b>
            </p>
          )}
          {d.remark && <p>{`备注：${d.remark}`}</p>}
          <table className="sign-row">
            <tbody>
              <tr>
                {['申请人', '批准', '财务', '出纳'].map((name) => (
                  <td key={name}>{name}</td>
                ))}
              </tr>
            </tbody>
          </table>
        </article>
      )}
    </PrintFrame>
  );
}
