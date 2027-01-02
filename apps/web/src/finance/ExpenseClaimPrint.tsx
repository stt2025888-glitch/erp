import { useQuery } from '@tanstack/react-query';
import { useParams } from 'react-router';
import { chineseAmount, type ExpenseType } from '@erp/shared';
import { api, useMe, type Row } from '../api';
import { useI18n } from '../i18n';
import { fixed, PrintFrame } from '../print';

/** 报销单:贴票据、签字存档用 */
export function ExpenseClaimPrint() {
  const { t } = useI18n();
  const { id } = useParams();
  const company = useMe().data?.company;
  const record = useQuery({ queryKey: ['finance', 'claim', id], queryFn: () => api('GET', `/finance/claims/${id}`) });
  const files = useQuery({ queryKey: ['sales', 'expense-claims', 'files', id], queryFn: () => api<Row[]>('GET', `/sales-files/expense-claims/${id}`) });
  const doc = record.data;
  return (
    <PrintFrame doc={doc} error={record.error?.message} ready={['PENDING', 'APPROVED'].includes(doc?.status)} name={doc?.code} notReady={t('bx.printDraft')}>
      {(d) => (
        <article className="sheet">
          <header>
            <h1>{company?.nameZh}</h1>
          </header>
          <h2>费用报销单</h2>
          <div className="sheet-two">
            <dl>
              <dt>报销人</dt>
              <dd>
                <b>{d.personName}</b>
              </dd>
              <dt>收款账号</dt>
              <dd>{d.payeeAccount}</dd>
            </dl>
            <dl>
              <dt>编号</dt>
              <dd>{d.code}</dd>
              <dt>日期</dt>
              <dd>{d.date}</dd>
              <dt>票据</dt>
              <dd>{`${files.data?.length ?? 0} 份`}</dd>
            </dl>
          </div>
          <table>
            <thead>
              <tr>
                <th>No.</th>
                <th>日期</th>
                <th>用途</th>
                <th>类型</th>
                <th>订单</th>
                <th className="r">{`金额 ${d.currencyCode}`}</th>
              </tr>
            </thead>
            <tbody>
              {d.lines.map((l: Row, i: number) => (
                <tr key={l.id}>
                  <td>{i + 1}</td>
                  <td>{l.date}</td>
                  <td>{l.description}</td>
                  <td>{t(`expense.type.${l.type as ExpenseType}`)}</td>
                  <td>{l.orderCode}</td>
                  <td className="r">{fixed(l.amount, 2)}</td>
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
                {['报销人', '批准', '财务', '领款人'].map((name) => (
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
