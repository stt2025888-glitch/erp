import { useEffect, useState } from 'react';
import { PrinterOutlined } from '@ant-design/icons';
import { Alert, Button, Checkbox, Result, Spin } from 'antd';
import type { Row } from './api';
import { errorText, useI18n } from './i18n';
import { grouped } from './ui';

// 打印页面共用的外框和格式

/** 固定小数位,例:2.5 → 2.50。直接处理字符串,不经过浮点数 */
export const fixed = (v: string, decimals: number) => {
  const [whole = '0', fraction = ''] = v.split('.');
  return grouped(decimals ? `${whole}.${fraction.padEnd(decimals, '0')}` : whole);
};
export const englishDate = (d: string) =>
  new Intl.DateTimeFormat('en-GB', { day: '2-digit', month: 'short', year: 'numeric', timeZone: 'UTC' }).format(new Date(`${d}T00:00:00Z`));

export function PrintFrame({
  doc,
  error,
  ready,
  notReady,
  name,
  missing = [],
  missingHow,
  tools,
  children,
}: {
  doc?: Row;
  error?: string;
  ready?: boolean;
  notReady: string;
  /** 存成 PDF 时的文件名 */
  name?: string;
  /** 打印前要补充的内容 */
  missing?: string[];
  missingHow?: string;
  tools?: React.ReactNode;
  /** seal 是公司印章的图片,放在签字的地方;没上传或不要时是空的 */
  children: (doc: Row, seal: React.ReactNode) => React.ReactNode;
}) {
  const { t } = useI18n();
  const [sealed, setSealed] = useState(true);
  useEffect(() => {
    if (name) document.title = name;
  }, [name]);
  if (error) return <Result status="warning" title={errorText(t, error)} />;
  if (!doc) return <Spin size="large" style={{ margin: '20vh auto', display: 'block' }} />;
  if (!ready) return <Result status="info" title={notReady} />;
  const sealId = (doc.seller ?? doc.buyer)?.sealId;
  return (
    <div className="print-page">
      <div className="print-tools">
        <Button type="primary" icon={<PrinterOutlined />} onClick={() => window.print()}>
          {t('sales.print')}
        </Button>
        {tools}
        {sealId && (
          <Checkbox checked={sealed} onChange={(e) => setSealed(e.target.checked)}>
            {t('photo.seal')}
          </Checkbox>
        )}
        <span className="muted">{t('sales.printHint')}</span>
        {missing.length > 0 && (
          <Alert type="warning" showIcon title={t('sales.printMissing', { items: missing.join(', ') })} description={missingHow} />
        )}
      </div>
      {children(doc, sealId && sealed && <img src={`/api/company-images/${sealId}`} alt="" />)}
    </div>
  );
}
