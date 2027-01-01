import { useEffect, useState } from 'react';
import { Input, Modal, Select, Form, DatePicker } from 'antd';
import { useQuery } from '@tanstack/react-query';
import dayjs from 'dayjs';
import { parseSerials, shortSerials, type BatchStatus, type BomProduct, type StockKind } from '@erp/shared';
import { api, newId, type Row } from '../api';
import { ProductSelect } from '../bom/ProductSelect';
import { FailureAlert, useSubmit } from '../forms';
import { errorText, localName, useI18n } from '../i18n';
import type { RemoteSelectProps } from '../RemoteSelect';
import { localToday } from '../sales/common';
import { grouped } from '../ui';

export type StockProduct = BomProduct & { trackBatch: boolean; trackSerial: boolean };

/** 带正负号的千分位 */
export const signed = (v: string) => (v.startsWith('-') ? `−${grouped(v.slice(1))}` : grouped(v));

export function Quantity({ value, unit, strong, sign }: { value: string; unit?: string; strong?: boolean; sign?: boolean }) {
  const negative = value.startsWith('-');
  const text = `${sign && !negative && value !== '0' ? '+' : ''}${signed(value)}`;
  const zero = value === '0';
  return (
    <span className={`num nowrap${zero ? ' muted' : ''}${sign && !zero ? (negative ? ' qty-out' : ' qty-in') : ''}`}>
      {strong && !zero ? <b>{text}</b> : text}
      {unit && !zero && <span className="muted"> {unit}</span>}
    </span>
  );
}

const TONES: Record<string, string> = {
  IN: 'in', PURCHASE: 'in', FINISH: 'in', MATERIAL_RETURN: 'in', CUSTOMER_RETURN: 'in',
  OUT: 'out', PURCHASE_RETURN: 'out', ISSUE: 'out', SHIPMENT: 'out',
};
export function StockKindTag({ kind, reversal }: { kind: StockKind; reversal?: boolean }) {
  const { t } = useI18n();
  return (
    <span className={`code-chip kind-${reversal ? 'reversal' : (TONES[kind] ?? 'other')}`}>
      {t(`stock.kind.${kind}`)}
      {reversal && ` · ${t('stock.reverse')}`}
    </span>
  );
}

export function BatchStatusTag({ status }: { status: BatchStatus }) {
  const { t } = useI18n();
  return <span className={`status ${{ PENDING: 'draft', PASSED: 'on', REJECTED: 'wait' }[status]}`}>{t(`stock.batch.${status}`)}</span>;
}

export function StockProductSelect(props: RemoteSelectProps<StockProduct>) {
  return <ProductSelect {...(props as unknown as RemoteSelectProps<BomProduct>)} url="/stock/options/products" />;
}

export interface LocationOption {
  id: string;
  code: string;
  zone: string;
  active: boolean;
  warehouse: { id: string; code: string; nameZh: string; nameEn: string };
}
export const useLocations = () =>
  useQuery({
    queryKey: ['options', 'stock-locations'],
    queryFn: () => api<LocationOption[]>('GET', '/stock/options/locations'),
    staleTime: 60_000,
  });

/** 自己仓库的仓位,按仓库分组 */
export function LocationSelect({
  value,
  onChange,
  ...props
}: {
  value?: string | null;
  onChange?: (v: string | null) => void;
  id?: string;
  allowClear?: boolean;
  disabled?: boolean;
  placeholder?: string;
  style?: React.CSSProperties;
  'aria-label'?: string;
}) {
  const { t, locale } = useI18n();
  const locations = (useLocations().data ?? []).filter((l) => l.active || l.id === value);
  const warehouses = [...new Map(locations.map((l) => [l.warehouse.id, l.warehouse])).values()];
  return (
    <Select
      placeholder={t('ui.select')}
      {...props}
      value={value ?? undefined}
      onChange={(v?: string) => onChange?.(v ?? null)}
      showSearch={{ optionFilterProp: 'label' }}
      popupMatchSelectWidth={false}
      options={warehouses.map((w) => ({
        label: localName(locale, w) || w.code,
        options: locations.filter((l) => l.warehouse.id === w.id).map((l) => ({ value: l.id, label: `${w.code} / ${l.code}` })),
      }))}
    />
  );
}

/** 一段文字和一组序列号互相转换。写错时就在下面说明,不会丢掉已经打的字 */
export function SerialInput({
  value,
  onChange,
  ...props
}: {
  value?: string[];
  onChange?: (v: string[]) => void;
  id?: string;
  'aria-label'?: string;
}) {
  const { t } = useI18n();
  const [text, setText] = useState(() => shortSerials(value ?? []).join('\n'));
  const [error, setError] = useState('');
  // 扫码从外面加进来的序列号,也要显示在框里
  useEffect(() => {
    const parsed = parseSerials(text);
    if (value?.length && !('serials' in parsed && parsed.serials.join() === value.join())) {
      setText(shortSerials(value).join('\n'));
      setError('');
    }
  }, [value]);
  return (
    <>
      <Input.TextArea
        {...props}
        autoSize={{ minRows: 1, maxRows: 6 }}
        placeholder={t('stock.serialHint')}
        value={text}
        status={error ? 'error' : undefined}
        onChange={(e) => {
          setText(e.target.value);
          const parsed = parseSerials(e.target.value);
          if ('serials' in parsed) {
            setError('');
            onChange?.(parsed.serials);
          } else {
            setError(parsed.error);
            onChange?.([]);
          }
        }}
      />
      {error ? (
        <small className="cell-error">{errorText(t, error)}</small>
      ) : (
        Boolean(value?.length) && <small className="muted">{t('stock.serialCount', { n: value!.length })}</small>
      )}
    </>
  );
}

export interface Balance {
  productId: string;
  product: StockProduct;
  locationId: string;
  location: { id: string; code: string; warehouse: { code: string; type: string } };
  batchNo: string;
  serialNo: string;
  quantity: string;
  status: BatchStatus;
}
export const useBalances = (query: Record<string, string> | null) =>
  useQuery({
    queryKey: ['stock', 'balances', query],
    queryFn: () => api<Balance[]>('GET', `/stock/balances?${new URLSearchParams(query!)}`),
    enabled: query !== null,
  });

/** 把每个序列号一行的现存量合成“仓位 + 批次”一行 */
export function groupBalances(rows: Balance[]) {
  const groups = new Map<string, Balance & { key: string; serials: string[]; count: number }>();
  for (const r of rows) {
    const key = `${r.productId}|${r.locationId}|${r.batchNo}`;
    const g = groups.get(key);
    if (!g) groups.set(key, { ...r, key, serials: r.serialNo ? [r.serialNo] : [], count: Number(r.quantity) });
    else {
      g.serials.push(r.serialNo);
      g.count += 1; // 只有管序列号的产品同一仓位同一批次才会有几行,每行都是 1
      g.quantity = String(g.count);
    }
  }
  return [...groups.values()];
}

/** 过账前后都用到的小窗:冲回要写日期和原因 */
export function ReasonModal({
  title,
  text,
  okText,
  dated,
  name = 'reason',
  required = true,
  onClose,
  send,
}: {
  title: string;
  text?: string;
  okText: string;
  /** 要不要填日期,冲回时要 */
  dated?: boolean;
  /** 后端把错误标在哪个字段 */
  name?: string;
  required?: boolean;
  onClose: () => void;
  send: (values: { id: string; date: string; reason: string }) => Promise<unknown>;
}) {
  const { t } = useI18n();
  const [form] = Form.useForm();
  const [id] = useState(newId);
  const { submit, busy, failure } = useSubmit(form);
  return (
    <Modal
      open
      title={title}
      okText={okText}
      okButtonProps={{ danger: true, loading: busy }}
      onOk={() => form.submit()}
      onCancel={onClose}
    >
      <FailureAlert code={failure === 'validation' ? null : failure} />
      {text && <p>{text}</p>}
      <Form
        form={form}
        layout="vertical"
        initialValues={{ date: localToday() }}
        onFinish={async (v: Row) => {
          if (required && !v[name]?.trim()) return form.setFields([{ name, errors: [t('err.required')] }]);
          if (await submit(null, v, () => send({ id, date: v.date ?? localToday(), reason: v[name] ?? '' }))) onClose();
        }}
      >
        {dated && (
          <Form.Item
            name="date"
            label={t('f.date')}
            required
            getValueProps={(v?: string) => ({ value: v ? dayjs(v) : undefined })}
            normalize={(v: dayjs.Dayjs | null) => v?.format('YYYY-MM-DD') ?? null}
          >
            <DatePicker style={{ width: '100%' }} allowClear={false} />
          </Form.Item>
        )}
        <Form.Item name={name} label={t('f.reason')} required={required}>
          <Input.TextArea autoFocus autoSize={{ minRows: 2, maxRows: 6 }} maxLength={500} />
        </Form.Item>
      </Form>
    </Modal>
  );
}
