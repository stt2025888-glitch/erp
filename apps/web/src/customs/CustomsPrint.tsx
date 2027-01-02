import { Fragment } from 'react';
import { useQuery } from '@tanstack/react-query';
import { useParams } from 'react-router';
import { DOC_TYPE_KEYS, DOC_TYPES, TRADE_MODES } from '@erp/shared';
import { api, type Row } from '../api';
import { countryName } from '../countries';
import { useI18n, type Key } from '../i18n';
import { fixed, PrintFrame } from '../print';
import { SheetHead } from '../sales/common';
import { grouped } from '../ui';
import { containersText } from './BookingsPage';
import { docName } from './Documents';

const Facts = ({ rows }: { rows: [string, React.ReactNode][] }) => (
  <dl>
    {rows
      .filter(([, v]) => v)
      .map(([name, value]) => (
        <Fragment key={name}>
          <dt>{name}</dt>
          <dd>{value}</dd>
        </Fragment>
      ))}
  </dl>
);
const useRecord = (url: string) => {
  const { id } = useParams();
  return useQuery({ queryKey: [url, 'record', id], queryFn: () => api('GET', `${url}/${id}`) });
};
const sumOf = (v: string | null, unit: string) => v && `${grouped(v)} ${unit}`;

/** 给货代的订舱委托书,中英对照。不带货价和各家报价 */
export function BookingPrint() {
  const { t } = useI18n();
  const record = useRecord('/bookings');
  const b = record.data;
  const s = b?.shipment;
  return (
    <PrintFrame
      doc={b && { ...b, seller: s.seller }}
      error={record.error?.message}
      ready={b && b.status !== 'VOID'}
      notReady={t('booking.notPrintable')}
      name={b && `${b.code} ${s.code}`}
      missing={b ? [!b.forwarder && t('f.forwarder'), !s.loadingPort && t('f.loadingPortId'), !s.destinationPort && t('f.destinationPortId'), s.grossWeight === null && t('f.grossWeight'), s.volume === null && t('f.volume')].filter((v) => v !== false) : []}
      missingHow={t('booking.printMissing')}
    >
      {(d, seal) => (
        <article className="sheet">
          <SheetHead seller={d.seller} />
          <h2>订舱委托书 BOOKING NOTE</h2>
          <div className="sheet-two">
            <div>
              <h3>托运人 Shipper</h3>
              <b>{d.seller.nameEn || d.seller.nameZh}</b>
              <p>{d.seller.addressEn || d.seller.addressZh}</p>
              <h3>收货人 Consignee</h3>
              <p>{s.shipTo || s.customerName}</p>
              {s.notifyParty && (
                <>
                  <h3>通知人 Notify party</h3>
                  <p>{s.notifyParty}</p>
                </>
              )}
            </div>
            <Facts
              rows={[
                ['编号 No.', <b key="code">{d.code}</b>],
                ['货代 To', d.forwarder],
                ['发票号 Invoice', s.code],
                ['方式 Mode', t(`booking.mode.${d.mode}` as Key)],
                ['箱型 Containers', containersText(d.containers)],
                ['起运港 From', s.loadingPort],
                ['目的港 To', s.destinationPort],
                ['开船 ETD', d.etd],
                ['船公司 Carrier', d.carrier],
                ['船名航次 Vessel', d.vessel],
                ['贸易术语 Terms', s.tradeTerm],
                ['运费 Freight', d.freightTerm === 'PREPAID' ? '预付 FREIGHT PREPAID' : '到付 FREIGHT COLLECT'],
                ['提单 B/L', t(`booking.bl.${d.blType}` as Key)],
                ['装货 Loading', [d.loadingAt, d.loadingPlace].filter(Boolean).join(' ')],
              ]}
            />
          </div>
          <table>
            <thead>
              <tr>
                <th>唛头 Marks</th>
                <th>品名 Description</th>
                <th className="r">箱数 Cartons</th>
                <th className="r">毛重 Gross</th>
                <th className="r">体积 Volume</th>
              </tr>
            </thead>
            <tbody>
              <tr>
                <td style={{ whiteSpace: 'pre-line' }}>{s.marks || 'N/M'}</td>
                <td>
                  {s.goods.map((g: Row, i: number) => (
                    <p key={i}>
                      <b>{g.nameEn || g.nameZh}</b> {[g.nameEn && g.nameZh, g.hsCode && `HS ${g.hsCode}`].filter(Boolean).join(' ')}
                    </p>
                  ))}
                </td>
                <td className="r">{s.cartons !== null && grouped(String(s.cartons))}</td>
                <td className="r nowrap">{sumOf(s.grossWeight, 'KGS')}</td>
                <td className="r nowrap">{sumOf(s.volume, 'CBM')}</td>
              </tr>
            </tbody>
          </table>
          {d.remark && (
            <>
              <h3>备注 Remarks</h3>
              <p>{d.remark}</p>
            </>
          )}
          <footer className="sheet-two keep">
            <div>货代确认 Confirmed by</div>
            <div>委托人签章 Shipper{seal}</div>
          </footer>
        </article>
      )}
    </PrintFrame>
  );
}

/** 给报关行的报关资料:栏目按报关单排,报关行照着录 */
export function DeclarationPrint() {
  const { t } = useI18n();
  const record = useRecord('/declarations');
  const doc = record.data;
  return (
    <PrintFrame
      doc={doc}
      error={record.error?.message}
      ready={doc && doc.status !== 'VOID'}
      notReady={t('declaration.notPrintable')}
      name={doc && `${doc.code} ${doc.shipmentCode}`}
      missing={doc ? [!doc.exitPort && t('f.exitPort'), !doc.packageKind && t('f.packageKind'), doc.lines.some((l: Row) => !l.elements) && t('f.elements'), doc.lines.some((l: Row) => l.grossWeight === null) && t('f.grossWeight')].filter((v) => v !== false) : []}
    >
      {(d, seal) => {
        const mode = TRADE_MODES.find((m) => m.code === d.tradeMode);
        const orders = [...new Set(d.lines.map((l: Row) => l.orderCode))].join(', ');
        const total = (field: 'cartons' | 'netWeight' | 'grossWeight') => (d.lines.every((l: Row) => l[field] !== null) ? grouped(d.totals[field]) : null);
        return (
          <article className="sheet">
            <SheetHead seller={{ ...d.seller, nameEn: d.seller.nameZh || d.seller.nameEn }} />
            <h2>出口报关资料</h2>
            <div className="sheet-two">
              <Facts
                rows={[
                  ['境内发货人', d.seller.nameZh || d.seller.nameEn],
                  ['统一社会信用代码', d.seller.taxNo],
                  ['境外收货人', d.customerName],
                  ['监管方式', mode ? `${mode.nameZh} ${mode.code}` : d.tradeMode],
                  ['合同协议号', orders],
                  ['发票号', d.shipmentCode],
                  ['运抵国（地区）', countryName('zh', d.destinationCountry)],
                  ['指运港', d.destinationPort],
                  ['出境关别', d.exitPort],
                ]}
              />
              <Facts
                rows={[
                  ['编号', <b key="code">{d.code}</b>],
                  ['报关单号', d.declarationNo],
                  ['运输工具及航次', d.vessel],
                  ['提运单号', d.blNo],
                  ['箱号', d.containerNo],
                  ['包装种类', d.packageKind],
                  ['件数', total('cartons')],
                  ['毛重（千克）', total('grossWeight')],
                  ['净重（千克）', total('netWeight')],
                  ['成交方式', d.tradeTerm],
                  ['运费', d.freight !== '0' && `${grouped(d.freight)} ${d.currencyCode}`],
                  ['保费', d.insurance !== '0' && `${grouped(d.insurance)} ${d.currencyCode}`],
                  ['报关行', d.broker],
                ]}
              />
            </div>
            <table>
              <thead>
                <tr>
                  <th className="nowrap">项号</th>
                  <th>商品编号</th>
                  <th>品名、规格型号、申报要素</th>
                  <th className="r">数量及单位</th>
                  <th className="r nowrap">单价</th>
                  <th className="r">总价 {d.currencyCode}</th>
                  <th className="nowrap">境内货源地</th>
                </tr>
              </thead>
              <tbody>
                {d.lines.map((l: Row, i: number) => (
                  <tr key={l.id}>
                    <td>{i + 1}</td>
                    <td>{l.hsCode}</td>
                    <td>
                      <b>{l.nameZh}</b> {l.spec}
                      <small style={{ whiteSpace: 'pre-line' }}>{l.elements}</small>
                    </td>
                    <td className="r">
                      {[1, 2].map((n) => l[`quantity${n}`] && <div key={n}>{`${grouped(l[`quantity${n}`])} ${l[`unit${n}`]}`}</div>)}
                      <div className="nowrap">{`${grouped(l.quantity)} ${l.unitCode}`}</div>
                    </td>
                    <td className="r">{grouped(l.unitPrice)}</td>
                    <td className="r">{fixed(l.amount, 2)}</td>
                    <td>{l.sourcePlace}</td>
                  </tr>
                ))}
              </tbody>
              <tbody className="sums">
                <tr className="grand">
                  <td colSpan={5}>合计</td>
                  <td>{fixed(d.total, 2)}</td>
                  <td />
                </tr>
              </tbody>
            </table>
            {d.remark && <p>{`备注：${d.remark}`}</p>}
            <footer className="sheet-two keep">
              <div />
              <div>发货人签章{seal}</div>
            </footer>
          </article>
        );
      }}
    </PrintFrame>
  );
}

const FILING = DOC_TYPE_KEYS.filter((k) => DOC_TYPES[k].filing);

/** 备案单证目录:跟单证放在一起,保存 10 年 */
export function FilingPrint() {
  const { t } = useI18n();
  const record = useRecord('/refund-claims');
  const doc = record.data;
  const missing = (d: Row) => FILING.filter((type) => !d.documents.some((x: Row) => x.type === type && ['GOT', 'SENT'].includes(x.status)));
  return (
    <PrintFrame
      doc={doc}
      error={record.error?.message}
      ready={doc && doc.status !== 'VOID'}
      notReady={t('claim.notPrintable')}
      name={doc && `${doc.code} ${t('claim.print')}`}
      missing={doc ? doc.filing.filter((d: Row) => missing(d).length).map((d: Row) => `${d.declarationNo} ${missing(d).map((type) => docName(t, { type })).join('、')}`) : []}
    >
      {(c) => (
        <article className="sheet">
          <h2>出口退（免）税备案单证目录</h2>
          <div className="sheet-two">
            <Facts rows={[['申报单', <b key="code">{c.code}</b>], ['所属期', c.period], ['批次', c.batchNo]]} />
            <Facts rows={[['申报日期', c.submittedOn], ['留存日期', c.filedOn], ['存放地点', c.filedPlace]]} />
          </div>
          <table>
            <thead>
              <tr>
                <th className="nowrap">序号</th>
                <th>报关单号 / 出口日期</th>
                <th>购销合同</th>
                <th>运输单据</th>
                <th>委托报关单据</th>
                <th>已有单证</th>
              </tr>
            </thead>
            <tbody>
              {c.filing.map((d: Row, i: number) => (
                <tr key={d.id}>
                  <td>{i + 1}</td>
                  <td>
                    <b>{d.declarationNo}</b>
                    <small>{d.exportedOn}</small>
                  </td>
                  <td>
                    {d.orders.map((code: string) => (
                      <div className="nowrap" key={code}>
                        {code}
                      </div>
                    ))}
                    {d.purchases.map((code: string) => (
                      <small className="nowrap" key={code}>
                        {code}
                      </small>
                    ))}
                  </td>
                  <td>
                    {d.blNo}
                    <small>{d.vessel}</small>
                  </td>
                  <td>{d.broker}</td>
                  <td>
                    {FILING.filter((type) => !missing(d).includes(type))
                      .map((type) => docName(t, { type }))
                      .join('、')}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
          <p className="keep">单证自申报退（免）税之日起 15 日内留存，保存 10 年。</p>
        </article>
      )}
    </PrintFrame>
  );
}
