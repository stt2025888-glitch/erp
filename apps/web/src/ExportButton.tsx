import { useState } from 'react';
import { DownloadOutlined } from '@ant-design/icons';
import { App, Button } from 'antd';
import type { ExportName, Locale } from '@erp/shared';
import { api, ApiFailure, useCan, useLookups, type Row } from './api';
import { claimSheets, isOperationExport, operationSheet } from './exportSheets';
import { errorText, translator, useI18n, type Key } from './i18n';
import { toSheet } from './master/table';
import { localToday } from './sales/common';
import { workbook, type Cell, type Sheet } from './xlsx';

const number = (v: string | null): Cell => (v === null ? null : { number: v });

function salesSheets(name: 'quotations' | 'orders', { items, lines }: { items: Row[]; lines: Row[] }, locale: Locale): Sheet[] {
  const t = translator(locale);
  const until = name === 'quotations' ? 'validUntil' : 'deliveryDate';
  const byDocument = Map.groupBy(lines, (l) => l.documentId as string);
  return [
    {
      name: t(name),
      header: (['f.code', 'f.date', 'ui.status', 'f.customer', 'f.customerRef', 'f.ownerId', `f.${until}`, 'f.currencyCode', 'f.total'] as Key[]).map((k) => t(k)),
      rows: items.map((d) => [d.code, d.date, t(`sales.status.${d.status}` as Key), d.customerName, d.customerRef, d.ownerName, d[until], d.currencyCode, number(d.total)]),
    },
    {
      name: t('export.lines'),
      header: (['f.code', 'f.date', 'f.customer', 'export.productCode', 'f.product', 'f.nameEn', 'f.spec', 'f.salesQuantity', 'f.unitCode', 'f.currencyCode', 'f.unitPrice', 'f.amount'] as Key[]).map((k) => t(k)),
      rows: items.flatMap((d) =>
        (byDocument.get(d.id) ?? []).map((l) => [
          d.code, d.date, d.customerName, l.productCode, l.nameZh, l.nameEn, l.spec, number(l.quantity), l.unitCode, d.currencyCode, number(l.unitPrice), number(l.amount),
        ]),
      ),
    },
  ];
}

function receivableSheet(items: Row[], locale: Locale): Sheet {
  const t = translator(locale);
  return {
    name: t('receivables'),
    header: (['f.code', 'f.date', 'ui.status', 'f.customer', 'f.ownerId', 'f.deliveryDate', 'f.currencyCode', 'receipt.total', 'export.deposit', 'receipt.received', 'receipt.outstanding', 'export.lastDate'] as Key[]).map((k) => t(k)),
    rows: items.map((r) => [
      r.code, r.date, t(`sales.status.${r.status}` as Key), r.customerName, r.ownerName, r.deliveryDate, r.currencyCode, number(r.total), number(r.deposit), number(r.received), number(r.outstanding), r.lastDate,
    ]),
  };
}

function inquirySheet(items: Row[], locale: Locale): Sheet {
  const t = translator(locale);
  return {
    name: t('inquiries'),
    header: (['f.code', 'f.receivedOn', 'f.replyBy', 'ui.status', 'f.companyName', 'f.contactName', 'f.contact', 'f.inquirySource', 'f.inquiryRef', 'f.need', 'f.ownerId', 'quotations', 'f.closeReason', 'f.note'] as Key[]).map((k) => t(k)),
    rows: items.map((r) => [
      r.code, r.date, r.replyBy, t(`inquiry.status.${r.status}` as Key), r.companyName, r.contactName, r.contact, r.source && t(`source.${r.source}` as Key), r.reference, r.need, r.ownerName,
      r.quotation?.code ?? null, r.closeReason && t(`inquiry.reason.${r.closeReason}` as Key), r.note,
    ]),
  };
}

/** 一样样品一行 */
function sampleSheet(items: Row[], locale: Locale): Sheet {
  const t = translator(locale);
  return {
    name: t('samples'),
    header: (['f.code', 'f.date', 'ui.status', 'f.customer', 'export.productCode', 'f.product', 'f.salesQuantity', 'f.unitCode', 'f.remark', 'f.sentDate', 'f.courier', 'f.trackingNo', 'f.sampleResult', 'f.feedback'] as Key[]).map((k) => t(k)),
    rows: items.flatMap((s) =>
      (s.items as Row[]).map((x) => [
        s.code, s.date, t(`sample.status.${s.status}` as Key), s.customerName, x.productCode, (locale === 'en' && x.nameEn) || x.name, number(x.quantity), x.unitCode, x.remark,
        s.sentDate, s.courier, s.trackingNo, s.result && t(`sample.result.${s.result}` as Key), s.feedback,
      ]),
    ),
  };
}

function compareSheet(items: Row[], locale: Locale): Sheet {
  const t = translator(locale);
  const keys: Key[] = ['f.code', 'compare.name', 'compare.now', 'compare.before', 'compare.change', 'compare.percent', 'compare.orders', 'compare.ordersBefore', 'compare.quantity', 'compare.quantityBefore', 'f.unitCode', 'compare.last'];
  return {
    name: t('sales-compare'),
    header: keys.map((k) => t(k)),
    rows: items.map((r) => [
      r.code, (locale === 'en' && r.nameEn) || r.nameZh, number(r.amount), number(r.previous), number(r.change), r.percent && number(r.percent), r.count, r.previousCount,
      r.quantity && number(r.quantity), r.previousQuantity && number(r.previousQuantity), r.unitCode, r.last,
    ]),
  };
}

/** 把现在筛选出来的列表导出成 Excel。只有老板给了“数据导出”权限的人看得到 */
export function ExportButton({ name, query, label }: { name: ExportName; query: string; label?: string }) {
  const { t, locale } = useI18n();
  const { message } = App.useApp();
  const allowed = useCan();
  const lookups = useLookups().data;
  const [busy, setBusy] = useState(false);
  if (!allowed('data.export')) return null;

  const run = async () => {
    setBusy(true);
    try {
      const data = await api<{ items: Row[]; lines: Row[] }>('POST', `/exports/${name}`, { query: Object.fromEntries(new URLSearchParams(query)) });
      const sheets =
        name === 'quotations' || name === 'orders'
          ? salesSheets(name, data, locale)
          : name === 'receivables'
            ? [receivableSheet(data.items, locale)]
            : name === 'inquiries'
              ? [inquirySheet(data.items, locale)]
              : name === 'samples'
                ? [sampleSheet(data.items, locale)]
                : name === 'sales-compare'
                  ? [compareSheet(data.items, locale)]
                : name === 'claim-lines'
                  ? claimSheets(data.items, locale)
                : isOperationExport(name)
                  ? [operationSheet(name, data.items, locale)]
                  : [toSheet(name, data.items, { locale, lookups: lookups!, allowed })];
      const url = URL.createObjectURL(new Blob([workbook(sheets)], { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' }));
      Object.assign(document.createElement('a'), { href: url, download: `${t(name)} ${localToday()}.xlsx` }).click();
      // 立刻收回网址的话,浏览器来不及取文件名
      setTimeout(() => URL.revokeObjectURL(url), 10_000);
      void message.success(t('export.done', { n: data.items.length }));
    } catch (e) {
      if (!(e instanceof ApiFailure)) throw e;
      void message.error(errorText(t, e.message));
    } finally {
      setBusy(false);
    }
  };
  return (
    <Button icon={<DownloadOutlined />} loading={busy} disabled={!lookups} onClick={() => void run()}>
      {label ?? t('export.open')}
    </Button>
  );
}
