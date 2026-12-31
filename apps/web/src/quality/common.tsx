import { useEffect, useState } from 'react';
import { CloseOutlined, FilePdfOutlined, PaperClipOutlined } from '@ant-design/icons';
import { App, Image, Select } from 'antd';
import { useQuery } from '@tanstack/react-query';
import dayjs from 'dayjs';
import { QUALITY_FILE_MAX, QUALITY_FILE_TYPES, type QualityFileStage, type QualityStatus, type Severity } from '@erp/shared';
import { api, ApiFailure, newId, type Row } from '../api';
import { useAction } from '../forms';
import { errorText, localName, useI18n } from '../i18n';
import { RemoteSelect, type RemoteSelectProps } from '../RemoteSelect';

export const localToday = () => dayjs().format('YYYY-MM-DD');

export function QualityStatusTag({ status }: { status: QualityStatus }) {
  const { t } = useI18n();
  const tone = { OPEN: 'wait', PROCESSING: 'draft', REVIEW: 'done', CLOSED: 'on', VOID: 'off' }[status];
  return <span className={`status ${tone}`}>{t(`quality.status.${status}`)}</span>;
}

export function SeverityTag({ severity }: { severity: Severity }) {
  const { t } = useI18n();
  return <span className={`code-chip severity-${severity}`}>{t(`quality.severity.${severity}`)}</span>;
}

/** 期限。还没交方案时写还剩几天,快到期用金色,超期用红色;结案后写结案日期。等客户确认时不催,不显示 */
export function DueDate({ row }: { row: Row }) {
  const { t } = useI18n();
  if (row.status === 'CLOSED') {
    return <span className="due num nowrap muted">{t('quality.closedOn', { date: dayjs(row.closedAt).format('MM-DD') })}</span>;
  }
  if (!row.dueDate || !['OPEN', 'PROCESSING'].includes(row.status)) return null;
  const left = dayjs(row.dueDate).diff(localToday(), 'day');
  const text = left < 0 ? t('quality.overdue', { n: -left }) : left === 0 ? t('quality.dueToday') : t('quality.daysLeft', { n: left });
  return (
    <span className={`due num nowrap${left < 0 ? ' late' : left <= 2 ? ' soon' : ''}`} title={row.dueDate}>
      {text}
    </span>
  );
}

export interface CustomerOption {
  id: string;
  code: string;
  name: string;
  active: boolean;
  contacts: string[];
}
export const CustomerSelect = (props: RemoteSelectProps<CustomerOption>) => (
  <RemoteSelect {...props} url="/quality/options/customers" label={(c) => [c.code, c.name]} />
);

export interface OrderOption {
  id: string;
  code: string;
  active: boolean;
  customerRef: string;
  customerId: string;
  customerName: string;
  productIds: string[];
}
export const OrderSelect = ({ customerId, ...props }: RemoteSelectProps<OrderOption> & { customerId?: string }) => (
  <RemoteSelect
    {...props}
    url="/quality/options/orders"
    params={customerId ? { customerId } : undefined}
    label={(o) => [o.code, o.customerName, o.customerRef && `(${o.customerRef})`]}
  />
);

export interface ProductOption {
  id: string;
  code: string;
  nameZh: string;
  nameEn: string;
  spec: string;
  unitCode: string;
  active: boolean;
}
export function ProductSelect({ orderId, ...props }: RemoteSelectProps<ProductOption> & { orderId?: string }) {
  const { locale } = useI18n();
  return (
    <RemoteSelect
      {...props}
      url="/quality/options/products"
      params={orderId ? { orderId } : undefined}
      label={(p) => [p.code, localName(locale, p), p.spec]}
    />
  );
}

/** 有处理权限的同事 */
export function SolverSelect(props: { id?: string; value?: string | null; onChange?: (v: string | null) => void; allowClear?: boolean; placeholder?: string; style?: React.CSSProperties; 'aria-label'?: string }) {
  const { t, locale } = useI18n();
  const list = useQuery({
    queryKey: ['options', 'solvers'],
    queryFn: () => api<{ id: string; name: string; department: { nameZh: string; nameEn: string } | null }[]>('GET', '/quality/options/solvers'),
  });
  return (
    <Select
      placeholder={t('ui.select')}
      {...props}
      value={props.value ?? undefined}
      onChange={(v?: string) => props.onChange?.(v ?? null)}
      loading={list.isPending}
      showSearch={{ optionFilterProp: 'label' }}
      options={list.data?.map((u) => ({
        value: u.id,
        label: u.name + (u.department ? ` (${localName(locale, u.department)})` : ''),
      }))}
    />
  );
}

// ───────────── 照片和附件 ─────────────

/** 选好但还没上传的文件。id 先定好,重传也不会变成两份 */
export interface PendingFile {
  id: string;
  name: string;
  blob: Blob;
  preview: string | null;
}

const readAsUrl = (blob: Blob) =>
  new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result));
    reader.onerror = () => reject(new Error('read'));
    reader.readAsDataURL(blob);
  });

/** 手机照片很大,先缩到最长边 1800 像素再传。浏览器打不开的格式原样交给后端判断 */
async function shrink(file: File): Promise<Blob> {
  if (!['image/jpeg', 'image/png', 'image/webp'].includes(file.type) || file.size < 400_000) return file;
  try {
    const image = await createImageBitmap(file);
    const scale = Math.min(1, 1800 / Math.max(image.width, image.height));
    const canvas = document.createElement('canvas');
    canvas.width = Math.round(image.width * scale);
    canvas.height = Math.round(image.height * scale);
    const context = canvas.getContext('2d')!;
    context.fillStyle = '#fff'; // JPEG 没有透明,底色用白的
    context.fillRect(0, 0, canvas.width, canvas.height);
    context.drawImage(image, 0, 0, canvas.width, canvas.height);
    const small = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, 'image/jpeg', 0.86));
    return small && small.size < file.size ? small : file;
  } catch {
    return file;
  }
}

export async function uploadFile(caseId: string, stage: QualityFileStage, file: PendingFile) {
  const params = new URLSearchParams({ id: file.id, name: file.name, stage });
  let res: Response;
  try {
    res = await fetch(`/api/quality/cases/${caseId}/files?${params}`, {
      method: 'POST',
      headers: { 'content-type': file.blob.type },
      body: file.blob,
    });
  } catch {
    throw new ApiFailure(0, { code: 'network' });
  }
  if (res.ok) return;
  const body = await res.json().catch(() => null);
  throw new ApiFailure(res.status, body?.code ? body : { code: res.status === 413 ? 'tooLarge' : 'server' });
}

/** 照片墙:可以选文件、拖进来,也可以截图后直接粘贴。onAdd 不传就是只看 */
export function Photos({
  caseId,
  files = [],
  pending = [],
  paste,
  hint,
  onAdd,
  onRemove,
}: {
  caseId?: string;
  files?: Row[];
  pending?: PendingFile[];
  /** 接收粘贴。同一时间只让一处接收 */
  paste?: boolean;
  hint?: string;
  onAdd?: (files: PendingFile[]) => Promise<unknown> | void;
  onRemove?: (id: string, name: string) => void;
}) {
  const { t } = useI18n();
  const { message } = App.useApp();
  const [busy, setBusy] = useState(false);
  const [over, setOver] = useState(false);

  const add = async (list: File[], pasted = false) => {
    const good = list.filter((f) => (QUALITY_FILE_TYPES as readonly string[]).includes(f.type));
    if (good.length < list.length) void message.error(errorText(t, 'fileType'));
    if (!onAdd || good.length === 0 || busy) return;
    setBusy(true);
    try {
      const ready: PendingFile[] = [];
      for (const [i, file] of good.entries()) {
        const blob = await shrink(file);
        if (blob.size > QUALITY_FILE_MAX) {
          void message.error(errorText(t, 'tooLarge'));
          continue;
        }
        const name = pasted ? t('quality.pasted', { time: dayjs().format('HH:mm:ss') + (i ? `-${i + 1}` : '') }) : file.name;
        ready.push({ id: newId(), name, blob, preview: blob.type.startsWith('image/') ? await readAsUrl(blob) : null });
      }
      if (ready.length) await onAdd(ready);
    } finally {
      setBusy(false);
    }
  };

  useEffect(() => {
    if (!paste || !onAdd) return;
    const listen = (e: ClipboardEvent) => {
      const found = [...(e.clipboardData?.files ?? [])];
      // 从 Word 或网页复制的内容常常同时带文字和图片,在输入框里粘贴时以文字为准
      const typing = e.target instanceof HTMLElement && e.target.matches('input, textarea');
      if (found.length === 0 || (typing && e.clipboardData?.getData('text/plain'))) return;
      e.preventDefault();
      void add(found, true);
    };
    // 拖到格子外面也收下,不然浏览器会离开这一页去打开文件
    const drag = (e: DragEvent) => {
      if (e.defaultPrevented || !e.dataTransfer?.types.includes('Files')) return;
      e.preventDefault();
      if (e.type === 'drop') void add([...e.dataTransfer.files]);
    };
    document.addEventListener('paste', listen);
    document.addEventListener('dragover', drag);
    document.addEventListener('drop', drag);
    return () => {
      document.removeEventListener('paste', listen);
      document.removeEventListener('dragover', drag);
      document.removeEventListener('drop', drag);
    };
  });

  const items = [
    ...files.map((f) => ({ id: f.id as string, name: f.name as string, url: `/api/quality/cases/${caseId}/files/${f.id}`, image: f.mime !== 'application/pdf' })),
    ...pending.map((f) => ({ id: f.id, name: f.name, url: f.preview ?? undefined, image: f.preview !== null })),
  ];
  if (items.length === 0 && !onAdd) return null;
  return (
    <div className="photos">
      <Image.PreviewGroup>
        {items.map((f) => (
          <div className="photo" key={f.id}>
            {f.image ? (
              <Image src={f.url} alt={f.name} width={148} height={148} />
            ) : (
              <a className="photo-file" href={f.url} title={f.name}>
                <FilePdfOutlined />
                <span>{f.name}</span>
              </a>
            )}
            {onRemove && (
              <button type="button" className="photo-remove" aria-label={t('quality.removeFile', { name: f.name })} onClick={() => onRemove(f.id, f.name)}>
                <CloseOutlined />
              </button>
            )}
          </div>
        ))}
      </Image.PreviewGroup>
      {onAdd && (
        <label
          className={`photo-add${over ? ' over' : ''}`}
          onDragOver={(e) => {
            e.preventDefault();
            setOver(true);
          }}
          onDragLeave={() => setOver(false)}
          onDrop={(e) => {
            e.preventDefault();
            setOver(false);
            void add([...e.dataTransfer.files]);
          }}
        >
          <PaperClipOutlined spin={busy} />
          {t('quality.addPhoto')}
          {paste && <small>{t('quality.pasteHint')}</small>}
          {hint && <small>{hint}</small>}
          <input
            type="file"
            multiple
            accept={QUALITY_FILE_TYPES.join(',')}
            onChange={(e) => {
              void add([...(e.target.files ?? [])]);
              e.target.value = '';
            }}
          />
        </label>
      )}
    </div>
  );
}

/** 已登记的反馈:加了就上传,移除前确认 */
export function CasePhotos({ row, stage, editable, paste }: { row: Row; stage: QualityFileStage; editable: boolean; paste: boolean }) {
  const { t } = useI18n();
  const { modal } = App.useApp();
  const act = useAction();
  return (
    <Photos
      caseId={row.id}
      files={row.files.filter((f: Row) => f.stage === stage)}
      paste={paste}
      onAdd={
        editable
          ? (list) =>
              act(async () => {
                for (const file of list) await uploadFile(row.id, stage, file);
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
                onOk: () => act(() => api('POST', `/quality/cases/${row.id}/files/${id}/remove`)),
              })
          : undefined
      }
    />
  );
}
