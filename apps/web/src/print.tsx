import { useEffect } from 'react';
import { PrinterOutlined } from '@ant-design/icons';
import { Alert, Button, Result, Spin } from 'antd';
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
  children: (doc: Row) => React.ReactNode;
}) {
  const { t } = useI18n();
  useEffect(() => {
    if (name) document.title = name;
  }, [name]);
  if (error) return <Result status="warning" title={errorText(t, error)} />;
  if (!doc) return <Spin size="large" style={{ margin: '20vh auto', display: 'block' }} />;
  if (!ready) return <Result status="info" title={notReady} />;
  return (
    <div className="print-page">
      <div className="print-tools">
        <Button type="primary" icon={<PrinterOutlined />} onClick={() => window.print()}>
          {t('sales.print')}
        </Button>
        {tools}
        <span className="muted">{t('sales.printHint')}</span>
        {missing.length > 0 && (
          <Alert type="warning" showIcon title={t('sales.printMissing', { items: missing.join(', ') })} description={missingHow} />
        )}
      </div>
      {children(doc)}
    </div>
  );
}
