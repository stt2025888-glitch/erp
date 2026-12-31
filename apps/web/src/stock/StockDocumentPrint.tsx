import { useQuery } from '@tanstack/react-query';
import { useParams } from 'react-router';
import type { StockKind } from '@erp/shared';
import { api, useMe, type Row } from '../api';
import { useI18n } from '../i18n';
import { englishDate, PrintFrame } from '../print';
import { grouped } from '../ui';

/** 单据名称,和最后签名的另一方 */
const PAPERS: Partial<Record<StockKind, [string, string]>> = {
  IN: ['入库单 STOCK RECEIPT', '交货人 Delivered by'],
  OUT: ['出库单 STOCK ISSUE', '领货人 Received by'],
  TRANSFER: ['移仓单 STOCK TRANSFER', '经手人 Handled by'],
  COUNT: ['盘点差异单 STOCK COUNT DIFFERENCES', '盘点人 Counted by'],
  PURCHASE: ['采购收货单 GOODS RECEIPT', '送货人 Delivered by'],
  PURCHASE_RETURN: ['采购退货单 RETURN TO SUPPLIER', '供应商签收 Received by'],
  ISSUE: ['生产领料单 MATERIAL ISSUE', '领料人 Received by'],
  MATERIAL_RETURN: ['生产退料单 MATERIAL RETURN', '退料人 Returned by'],
  SUBCONTRACT: ['外加工收发单 SUBCONTRACT TRANSFER', '加工厂签收 Received by'],
  FINISH: ['完工入库单 PRODUCTION RECEIPT', '交货人 Delivered by'],
  SHIPMENT: ['出货单 DELIVERY NOTE', '提货人 Picked up by'],
  CUSTOMER_RETURN: ['客户退货入库单 CUSTOMER RETURN', '经手人 Handled by'],
};
/** 调整成本没有数量,不打印 */
export const canPrintStock = (kind: StockKind) => kind in PAPERS;

/** 出入库单据,A4 纸,给仓库和对方签字。没有任何价格和成本 */
export function StockDocumentPrint() {
  const { t } = useI18n();
  const { id } = useParams();
  const company = useMe().data?.company;
  const record = useQuery({ queryKey: ['stock', 'document', id], queryFn: () => api('GET', `/stock/documents/${id}`) });
  const doc = record.data;
  return (
    <PrintFrame doc={doc} error={record.error?.message} ready={doc && canPrintStock(doc.kind as StockKind)} name={doc?.code} notReady={t('stock.notPrintable')}>
      {(d) => {
        const [title, other] = PAPERS[d.kind as StockKind]!;
        // 有进有出的写正负号;只进或只出的看单据名称就知道
        const signed = d.reversalOf || new Set(d.lines.map((l: Row) => l.quantity.startsWith('-'))).size > 1;
        const quantity = (l: Row) => (signed ? `${l.quantity.startsWith('-') ? '−' : '+'}` : '') + grouped(l.quantity.replace('-', ''));
        const [batches, serials] = [d.lines.some((l: Row) => l.batchNo), d.lines.some((l: Row) => l.serials.length)];
        return (
          <article className="sheet">
            <header>
              <h1>{company?.nameZh}</h1>
            </header>
            <h2>
              {d.reversalOf && '冲回 '}
              {title}
            </h2>
            {d.reversedBy && <p className="negative">这张单已经由 {d.reversedBy.code} 冲回，不再有效。</p>}
            <div className="sheet-two">
              <div>
                {d.partnerName && (
                  <>
                    <h3>往来单位 Partner</h3>
                    <b>{d.partnerName}</b>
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
                {d.sourceCode && (
                  <>
                    <dt>来源 Source</dt>
                    <dd>{d.sourceCode}</dd>
                  </>
                )}
                {d.reversalOf && (
                  <>
                    <dt>冲回 Reverses</dt>
                    <dd>{d.reversalOf.code}</dd>
                  </>
                )}
              </dl>
            </div>
            <table>
              <thead>
                <tr>
                  <th>No.</th>
                  <th>品名规格 Description</th>
                  <th>仓位 Location</th>
                  {batches && <th>批次 Batch</th>}
                  <th className="r">数量 Quantity</th>
                </tr>
              </thead>
              <tbody>
                {d.lines.map((l: Row, i: number) => (
                  <tr key={i}>
                    <td>{i + 1}</td>
                    <td>
                      <b>{l.nameZh}</b>
                      <small>{[l.productCode, l.spec, l.nameEn].filter(Boolean).join(' · ')}</small>
                      {l.remark && <small>{l.remark}</small>}
                      {serials && l.serials.length > 0 && <small>序列号 S/N: {l.serials.join(', ')}</small>}
                    </td>
                    <td className="nowrap">{[l.warehouseCode, l.locationCode].filter(Boolean).join(' / ')}</td>
                    {batches && <td>{l.batchNo}</td>}
                    <td className="r nowrap">{`${quantity(l)} ${l.unitCode}`}</td>
                  </tr>
                ))}
              </tbody>
            </table>
            {d.remark && (
              <div className="keep">
                <h3>备注 Remarks</h3>
                <p>{d.remark}</p>
              </div>
            )}
            <footer className="sheet-two keep">
              <div>仓库 Warehouse: {d.createdByName}</div>
              <div>{other}</div>
            </footer>
          </article>
        );
      }}
    </PrintFrame>
  );
}
