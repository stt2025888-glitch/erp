import { useState } from 'react';
import { SearchOutlined } from '@ant-design/icons';
import { DatePicker, Input, Result, Select } from 'antd';
import { keepPreviousData, useQuery } from '@tanstack/react-query';
import { RESOURCE_KEYS, type AuditEntry } from '@erp/shared';
import { api, useCan } from '../api';
import { AuditTable } from '../AuditTable';
import { errorText, useI18n } from '../i18n';
import { SourceSelect } from '../master/fields';
import { PageHead } from '../ui';

const ENTITIES = [...RESOURCE_KEYS, 'boms', 'bom-fees', 'company', 'users', 'roles'] as const;

export function AuditPage() {
  const { t } = useI18n();
  const can = useCan();
  const [filter, setFilter] = useState<Record<string, string | null>>({});
  const [page, setPage] = useState(1);
  const change = (values: Record<string, string | null>) => {
    setFilter((f) => ({ ...f, ...values }));
    setPage(1);
  };
  const query = new URLSearchParams({ page: String(page), tz: String(new Date().getTimezoneOffset()) });
  for (const [name, value] of Object.entries(filter)) if (value) query.set(name, value);

  const list = useQuery({
    queryKey: ['audit', query.toString()],
    queryFn: () => api<{ items: AuditEntry[]; total: number }>('GET', `/audit?${query}`),
    placeholderData: keepPreviousData,
  });

  return (
    <>
      <PageHead title={t('audit')} />
      <div className="panel">
        <div className="panel-tools">
          <Input
            allowClear
            prefix={<SearchOutlined style={{ color: '#a3b0be' }} />}
            placeholder={t('f.record')}
            style={{ width: 240 }}
            onChange={(e) => change({ q: e.target.value.trim() })}
          />
          <Select
            allowClear
            placeholder={t('f.entity')}
            style={{ minWidth: 160 }}
            options={ENTITIES.filter((e) => e !== 'bom-fees' || can('bom.cost')).map((e) => ({ value: e, label: t(e) }))}
            onChange={(entity?: string) => change({ entity: entity ?? null })}
          />
          <SourceSelect
            source={{ lookup: 'users', by: 'id' }}
            includeInactive
            allowClear
            placeholder={t('f.user')}
            style={{ minWidth: 140 }}
            value={filter.userId}
            onChange={(userId) => change({ userId })}
          />
          <DatePicker.RangePicker
            allowEmpty={[true, true]}
            placeholder={[t('ui.from'), t('ui.to')]}
            onChange={(range) =>
              change({
                from: range?.[0]?.format('YYYY-MM-DD') ?? null,
                to: range?.[1]?.format('YYYY-MM-DD') ?? null,
              })
            }
          />
        </div>
        {list.error ? (
          <Result status="warning" title={t('ui.loadFailed')} subTitle={errorText(t, list.error.message)} />
        ) : (
          <AuditTable
            entries={list.data?.items}
            loading={list.isPending || list.isPlaceholderData}
            pagination={{
              current: page,
              pageSize: 20,
              total: list.data?.total ?? 0,
              showSizeChanger: false,
              showTotal: (n) => t('ui.total', { n }),
              onChange: setPage,
            }}
          />
        )}
      </div>
    </>
  );
}
