import { useEffect, useState } from 'react';
import { Select } from 'antd';
import { keepPreviousData, useQuery } from '@tanstack/react-query';
import type { BomProduct } from '@erp/shared';
import { api } from '../api';
import { localName, useI18n } from '../i18n';

/** 产品可能有几千个,所以边输入边到服务器搜索,一次最多列 30 个 */
export function ProductSelect({
  value,
  onChange,
  onPick,
  known,
  makeable,
  ...props
}: {
  value?: string | null;
  onChange?: (value: string | null) => void;
  /** 选中时把整个产品交出去,用来显示单位 */
  onPick?: (product: BomProduct) => void;
  /** 已经知道资料的产品,不用再查名称 */
  known?: Record<string, BomProduct>;
  /** 只列能建 BOM 的 */
  makeable?: boolean;
  id?: string;
  allowClear?: boolean;
  disabled?: boolean;
  placeholder?: string;
  style?: React.CSSProperties;
  'aria-label'?: string;
}) {
  const { t, locale } = useI18n();
  const [open, setOpen] = useState(false);
  const [typed, setTyped] = useState('');
  const [q, setQ] = useState('');
  useEffect(() => {
    const timer = setTimeout(() => setQ(typed.trim()), 250);
    return () => clearTimeout(timer);
  }, [typed]);

  const found = useQuery({
    queryKey: ['boms', 'products', q, makeable],
    queryFn: () =>
      api<BomProduct[]>('GET', `/boms/options/products?${new URLSearchParams({ q, makeable: String(!!makeable) })}`),
    enabled: open,
    placeholderData: keepPreviousData,
  });
  const current = value ? (known?.[value] ?? found.data?.find((p) => p.id === value)) : undefined;
  const missing = useQuery({
    queryKey: ['boms', 'product', value],
    queryFn: () => api<BomProduct[]>('GET', `/boms/options/products?id=${value}`),
    enabled: Boolean(value) && !current,
  });
  const selected = current ?? missing.data?.[0];

  const options = [...(found.data ?? [])];
  if (selected && !typed && !options.some((p) => p.id === selected.id)) options.unshift(selected);
  return (
    <Select
      placeholder={t('ui.select')}
      {...props}
      value={selected ? selected.id : undefined}
      loading={found.isFetching && open}
      onOpenChange={setOpen}
      showSearch={{ filterOption: false, onSearch: setTyped }}
      popupMatchSelectWidth={false}
      onChange={(id?: string) => {
        const product = options.find((p) => p.id === id);
        if (product) onPick?.(product);
        onChange?.(id ?? null);
      }}
      options={options.map((p) => ({
        value: p.id,
        label: [p.code, localName(locale, p), p.spec, !p.active && `(${t('ui.inactive')})`].filter(Boolean).join(' '),
      }))}
    />
  );
}
