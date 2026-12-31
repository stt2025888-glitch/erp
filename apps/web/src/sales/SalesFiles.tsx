import { App, Result, Skeleton } from 'antd';
import { useQuery } from '@tanstack/react-query';
import { SALES_FILE_TYPES, type SalesFileKind } from '@erp/shared';
import { api, upload, type Row } from '../api';
import { useAction } from '../forms';
import { errorText, useI18n } from '../i18n';
import { Photos } from '../quality/common';

/** 客户的订单 PDF、唛头、设计稿、名片,供应商合同、提单、水单等。单据生效后也能加 */
export function SalesFiles({ kind, row, canEdit }: { kind: SalesFileKind; row: Row; canEdit: boolean }) {
  const { t } = useI18n();
  const { modal } = App.useApp();
  const act = useAction();
  const base = `/sales-files/${kind}/${row.id}`;
  const list = useQuery({ queryKey: ['sales', kind, 'files', row.id], queryFn: () => api<Row[]>('GET', base) });
  const editable = canEdit && row.status !== 'VOID';
  if (list.error) return <Result status="warning" title={errorText(t, list.error.message)} />;
  if (!list.data) return <Skeleton active />;
  return (
    <section className="form-card">
      <h2>{t('sales.files')}</h2>
      <p className="muted">{t(editable ? (kind === 'quotations' || kind === 'orders' ? 'sales.filesHint' : `${kind}.filesHint`) : list.data.length ? 'sales.filesView' : 'sales.filesNone')}</p>
      <Photos
        base={base}
        types={SALES_FILE_TYPES}
        typeError="salesFileType"
        files={list.data}
        paste
        onAdd={
          editable
            ? (files) =>
                act(async () => {
                  for (const f of files) await upload(`${base}?${new URLSearchParams({ id: f.id, name: f.name })}`, f.blob);
                })
            : undefined
        }
        onRemove={
          editable
            ? (id, name) =>
                modal.confirm({
                  title: t('quality.removeFile', { name }),
                  content: t('quality.removeFileText'),
                  okText: t('act.remove'),
                  okButtonProps: { danger: true },
                  onOk: () => act(() => api('POST', `${base}/${id}/remove`)),
                })
            : undefined
        }
      />
    </section>
  );
}
