import { useState } from 'react';
import { Checkbox } from 'antd';
import { useQuery } from '@tanstack/react-query';
import { useParams } from 'react-router';
import { api, useMe, type Row } from '../api';
import { useI18n } from '../i18n';
import { fixed, PrintFrame } from '../print';
import { grouped } from '../ui';

/** 工资表:一人一行,留签名的地方;后面可以附每个人的明细,剪开就是工资条 */
export function WagePrint() {
  const { t } = useI18n();
  const { id } = useParams();
  const company = useMe().data?.company;
  const [slips, setSlips] = useState(true);
  const record = useQuery({ queryKey: ['wages', id], queryFn: () => api('GET', `/wages/${id}`) });
  const doc = record.data;
  const decimals = doc?.decimals ?? 2;
  const money = (v: string) => (v.startsWith('-') ? `-${fixed(v.slice(1), decimals)}` : fixed(v, decimals));
  return (
    <PrintFrame
      doc={doc}
      error={record.error?.message}
      ready={doc?.status === 'CONFIRMED'}
      name={doc?.code}
      notReady={t('wage.printDraft')}
      tools={
        <Checkbox checked={slips} onChange={(e) => setSlips(e.target.checked)}>
          {t('wage.printSlips')}
        </Checkbox>
      }
    >
      {(d) => (
        <article className="sheet">
          <header>
            <h1>{company?.nameZh}</h1>
          </header>
          <h2>计件工资表</h2>
          <div className="sheet-two">
            <dl>
              <dt>期间</dt>
              <dd>
                <b>{`${d.from} 至 ${d.to}`}</b>
              </dd>
              <dt>人数</dt>
              <dd>{d.people.length}</dd>
            </dl>
            <dl>
              <dt>编号</dt>
              <dd>{d.code}</dd>
              <dt>币种</dt>
              <dd>{d.currencyCode}</dd>
            </dl>
          </div>
          <table>
            <thead>
              <tr>
                <th>No.</th>
                <th>姓名</th>
                <th className="r">计件</th>
                <th className="r">加减</th>
                <th className="r">应发</th>
                <th style={{ width: '34mm' }}>签名</th>
              </tr>
            </thead>
            <tbody>
              {d.people.map((p: Row, i: number) => (
                <tr key={p.worker}>
                  <td>{i + 1}</td>
                  <td>
                    <b>{p.worker}</b>
                  </td>
                  <td className="r">{money(p.piece)}</td>
                  <td className="r">{p.extra === '0' ? '' : money(p.extra)}</td>
                  <td className="r">
                    <b>{money(p.total)}</b>
                  </td>
                  <td />
                </tr>
              ))}
            </tbody>
          </table>
          <table className="sums">
            <tbody>
              <tr className="grand">
                <td>{`合计 ${d.currencyCode} ${money(d.total)}`}</td>
              </tr>
            </tbody>
          </table>
          {slips &&
            d.people.map((p: Row) => (
              <section className="keep slip" key={p.worker}>
                <h3>{`${p.worker}　${d.from} 至 ${d.to}　应发 ${money(p.total)}`}</h3>
                <table>
                  <tbody>
                    {p.items.map((r: Row, i: number) => (
                      <tr key={i}>
                        <td>{r.operation}</td>
                        <td>{`${r.productCode} ${r.nameZh}`}</td>
                        <td className="r">{`${grouped(r.quantity)} ${r.unitCode}`}</td>
                        <td className="r">{`× ${grouped(r.unitRate)}`}</td>
                        <td className="r">{money(r.amount)}</td>
                      </tr>
                    ))}
                    {d.adjustments
                      .filter((a: Row) => a.worker === p.worker)
                      .map((a: Row, i: number) => (
                        <tr key={`a${i}`}>
                          <td colSpan={4}>{a.reason}</td>
                          <td className="r">{money(a.amount)}</td>
                        </tr>
                      ))}
                  </tbody>
                </table>
              </section>
            ))}
        </article>
      )}
    </PrintFrame>
  );
}
