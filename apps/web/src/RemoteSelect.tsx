import { useEffect, useState } from 'react';
import { Select } from 'antd';
import { keepPreviousData, useQuery } from '@tanstack/react-query';
import { api } from './api';
import { useI18n } from './i18n';

export interface RemoteSelectProps<T> {
  value?: string | null;
  onChange?: (value: string | null) => void;
  /** 选中时把整条资料交出去,用来带出单位、币种等 */
  onPick?: (item: T) => void;
  /** 已经知道资料的,不用再查名称 */
  known?: Record<string, T>;
  id?: string;
  allowClear?: boolean;
  disabled?: boolean;
  placeholder?: string;
  style?: React.CSSProperties;
  'aria-label'?: string;
}

/** 产品、客户可能有几千个,所以边输入边到服务器搜索,一次最多列 30 个 */
export function RemoteSelect<T extends { id: string; active: boolean }>({
  value,
  onChange,
  onPick,
  known,
  url,
  params,
  label,
  ...props
}: RemoteSelectProps<T> & {
  /** 接口接受 q(关键字)或 id(只查这一条,停用的也返回) */
  url: string;
  params?: Record<string, string>;
  label: (item: T) => (string | false)[];
}) {
  const { t } = useI18n();
  const [open, setOpen] = useState(false);
  const [typed, setTyped] = useState('');
  const [q, setQ] = useState('');
  useEffect(() => {
    const timer = setTimeout(() => setQ(typed.trim()), 250);
    return () => clearTimeout(timer);
  }, [typed]);

  const found = useQuery({
    queryKey: ['options', url, params, q],
    queryFn: () => api<T[]>('GET', `${url}${url.includes('?') ? '&' : '?'}${new URLSearchParams({ q, ...params })}`),
    enabled: open,
    placeholderData: keepPreviousData,
  });
  const current = value ? (known?.[value] ?? found.data?.find((p) => p.id === value)) : undefined;
  const missing = useQuery({
    queryKey: ['options', url, 'one', value],
    queryFn: () => api<T[]>('GET', `${url}${url.includes('?') ? '&' : '?'}id=${value}`),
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
        const item = options.find((p) => p.id === id);
        if (item) onPick?.(item);
        onChange?.(id ?? null);
      }}
      options={options.map((p) => ({
        value: p.id,
        label: [...label(p), !p.active && `(${t('ui.inactive')})`].filter(Boolean).join(' '),
      }))}
    />
  );
}
