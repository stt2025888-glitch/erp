import { Fragment, useEffect } from 'react';
import { PrinterOutlined } from '@ant-design/icons';
import { Alert, Button, Result, Spin } from 'antd';
import { useQuery } from '@tanstack/react-query';
import { useParams } from 'react-router';
import { api, type Row } from '../api';
import { errorText, useI18n } from '../i18n';
import { grouped } from '../ui';
import { englishDate, SheetHead } from './common';

/** 放进包裹里的英文寄样单,A4 纸 */
export function SamplePrint() {
  const { t } = useI18n();
  const { id } = useParams();
  const record = useQuery({ queryKey: ['samples', 'record', id], queryFn: () => api('GET', `/samples/${id}`) });
  const row = record.data;
  useEffect(() => {
    if (row) document.title = row.code; // 存成 PDF 时的文件名
  }, [row]);

  if (record.error) return <Result status="warning" title={errorText(t, record.error.message)} />;
  if (!row) return <Spin size="large" style={{ margin: '20vh auto', display: 'block' }} />;
  if (row.status === 'VOID') return <Result status="info" title={t('sample.notPrintable')} />;
  const items: Row[] = row.items;
  const noName = items.filter((x) => !x.nameEn && /[\u4e00-\u9fff]/.test(x.name)).map((x) => x.name);
  const facts = [
    ['No.', row.code],
    ['Date', englishDate(row.sentDate ?? row.date)],
    ['Courier', row.courier],
    ['Tracking No.', row.trackingNo],
  ].filter(([, v]) => v);
  return (
    <div className="print-page">
      <div className="print-tools">
        <Button type="primary" icon={<PrinterOutlined />} onClick={() => window.print()}>
          {t('sales.print')}
        </Button>
        <span className="muted">{t('sample.printHint')}</span>
        {noName.length > 0 && <Alert type="warning" showIcon title={t('sample.printMissing', { names: noName.join('、') })} />}
      </div>
      <article className="sheet" lang="en">
        <SheetHead seller={row.seller} />
        <h2>SAMPLE DELIVERY NOTE</h2>
        <div className="sheet-two">
          <div>
            <h3>To</h3>
            <b>{row.customerName}</b>
            {row.contactName && <p>Attn: {row.contactName}</p>}
            <p>{row.address}</p>
          </div>
          <dl>
            {facts.map(([name, value]) => (
              <Fragment key={name}>
                <dt>{name}</dt>
                <dd>{value}</dd>
              </Fragment>
            ))}
          </dl>
        </div>
        <table>
          <thead>
            <tr>
              <th>No.</th>
              <th>Description</th>
              <th className="r">Quantity</th>
            </tr>
          </thead>
          <tbody>
            {items.map((x, i) => (
              <tr key={x.id}>
                <td>{i + 1}</td>
                <td>
                  <b>{x.nameEn || x.name}</b>
                  {x.productCode && <small>{x.productCode}</small>}
                </td>
                <td className="r">{`${grouped(x.quantity)} ${x.unitCode}`}</td>
              </tr>
            ))}
          </tbody>
        </table>
        <p className="keep">Samples for evaluation. We look forward to your comments.</p>
      </article>
    </div>
  );
}
