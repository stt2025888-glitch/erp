import { useEffect, useMemo, useState } from 'react';
import { PlusOutlined, SearchOutlined, SwapOutlined } from '@ant-design/icons';
import { Button, Input, Result, Select, Table } from 'antd';
import { keepPreviousData, useQuery } from '@tanstack/react-query';
import { useSearchParams } from 'react-router';
import { BOM_STATUSES, type BomStatus } from '@erp/shared';
import { api, useCan, type Row } from '../api';
import { errorText, localName, useI18n } from '../i18n';
import { EmptyList, PageHead, ProductMark, TitleCell } from '../ui';
import { BomDrawer } from './BomDrawer';
import { ProductSelect } from './ProductSelect';
import { ReplaceModal } from './ReplaceModal';

const PAGE_SIZE = 20;

export function BomStatusTag({ status }: { status: BomStatus }) {
  const { t } = useI18n();
  const tone = { DRAFT: 'draft', ACTIVE: 'on', RETIRED: 'off', VOID: 'off' }[status];
  return <span className={`status ${tone}`}>{t(`bom.status.${status}`)}</span>;
}

/** 物料清单列表。和基础资料一样,搜索条件和打开的 BOM 都记在网址里 */
export function BomPage() {
  const { t, locale } = useI18n();
  const canEdit = useCan()('bom.edit');
  const [params, setParams] = useSearchParams();
  const query = useMemo(() => {
    const q = new URLSearchParams(params);
    q.delete('open');
    q.set('pageSize', String(PAGE_SIZE));
    return q.toString();
  }, [params]);
  const list = useQuery({
    queryKey: ['boms', 'list', query],
    queryFn: () => api<{ items: Row[]; total: number }>('GET', `/boms?${query}`),
    placeholderData: keepPreviousData,
  });

  const change = (values: Record<string, string | null>, resetPage = true) =>
    setParams((previous) => {
      const next = new URLSearchParams(previous);
      if (resetPage) next.delete('page');
      for (const [name, value] of Object.entries(values)) {
        if (value) next.set(name, value);
        else next.delete(name);
      }
      return next;
    });

  const [search, setSearch] = useState(params.get('q') ?? '');
  useEffect(() => {
    if (search.trim() === (params.get('q') ?? '')) return;
    const timer = setTimeout(() => change({ q: search.trim() }), 300);
    return () => clearTimeout(timer);
    // 只在输入变化时重新计时
  }, [search]);

  const open = params.get('open');
  const [replacing, setReplacing] = useState(false);
  const filtered = ['q', 'status', 'componentId'].some((name) => params.get(name));

  return (
    <>
      <PageHead title={t('boms')} note={list.data && t('ui.total', { n: list.data.total })}>
        {canEdit && (
          <>
            <Button icon={<SwapOutlined />} onClick={() => setReplacing(true)}>
              {t('bom.replace')}
            </Button>
            <Button type="primary" icon={<PlusOutlined />} onClick={() => change({ open: 'new' }, false)}>
              {t('bom.new')}
            </Button>
          </>
        )}
      </PageHead>
      <div className="panel">
        <div className="panel-tools">
          <Input
            allowClear
            prefix={<SearchOutlined style={{ color: '#a3b0be' }} />}
            placeholder={t('ui.searchIn')}
            aria-label={t('ui.search')}
            style={{ width: 280 }}
            value={search}
            onChange={(e) => setSearch(e.target.value)}
          />
          <ProductSelect
            allowClear
            aria-label={t('f.componentId')}
            placeholder={t('f.componentId')}
            style={{ width: 240 }}
            value={params.get('componentId')}
            onChange={(componentId) => change({ componentId })}
          />
          <Select
            className="push"
            aria-label={t('ui.status')}
            style={{ minWidth: 130 }}
            value={params.get('status') ?? ''}
            onChange={(status) => change({ status })}
            options={[
              { value: '', label: t('ui.draftAndActive') },
              ...BOM_STATUSES.map((s) => ({ value: s, label: t(`bom.status.${s}`) })),
              { value: 'all', label: t('ui.all') },
            ]}
          />
        </div>
        {list.error ? (
          <Result
            status="warning"
            title={t('ui.loadFailed')}
            subTitle={errorText(t, list.error.message)}
            extra={<Button onClick={() => void list.refetch()}>{t('act.retry')}</Button>}
          />
        ) : (
          <Table<Row>
            className="clickable"
            rowKey="id"
            loading={list.isPending || list.isPlaceholderData}
            sticky={{ offsetHeader: 60 }}
            dataSource={list.data?.items}
            scroll={{ x: 'max-content' }}
            onRow={(row) => ({ onClick: () => change({ open: row.id }, false) })}
            locale={{
              emptyText: list.data && (
                <EmptyList
                  name=" BOM"
                  text={t('ui.emptyBom')}
                  filtered={filtered}
                  onNew={canEdit ? () => change({ open: 'new' }, false) : undefined}
                  onClear={() => {
                    setSearch('');
                    setParams({});
                  }}
                />
              ),
            }}
            pagination={{
              current: Number(params.get('page') ?? 1),
              pageSize: PAGE_SIZE,
              total: list.data?.total ?? 0,
              showSizeChanger: false,
              hideOnSinglePage: true,
              onChange: (p) => change({ page: p === 1 ? null : String(p) }, false),
            }}
            columns={[
              {
                title: t('f.product'),
                render: (_, r) => (
                  <a
                    href={`?open=${r.id}`}
                    onClick={(e) => {
                      if (e.metaKey || e.ctrlKey) return e.stopPropagation();
                      e.preventDefault();
                    }}
                  >
                    <TitleCell
                      mark={<ProductMark type={r.product.type} imageId={r.product.imageId} />}
                      title={localName(locale, r.product)}
                      sub={r.product.code}
                    />
                  </a>
                ),
              },
              { title: t('f.spec'), render: (_, r) => r.product.spec },
              { title: t('f.revision'), width: 90, render: (_, r) => <span className="code-chip">V{r.revision}</span> },
              {
                title: t('f.outputQty'),
                width: 130,
                align: 'right',
                render: (_, r) => <span className="num">{`${r.outputQty} ${r.unitCode}`}</span>,
              },
              { title: t('f.lineCount'), width: 100, align: 'right', render: (_, r) => r._count.lines },
              { title: t('f.operationCount'), width: 110, align: 'right', render: (_, r) => r._count.operations },
              { title: t('ui.status'), width: 120, render: (_, r) => <BomStatusTag status={r.status} /> },
            ]}
          />
        )}
      </div>
      {replacing && (
        <ReplaceModal
          fromId={params.get('componentId')}
          onOpen={(id) => {
            setReplacing(false);
            change({ open: id }, false);
          }}
          onClose={() => setReplacing(false)}
        />
      )}
      {open && (
        <BomDrawer
          key={open}
          id={open === 'new' ? null : open}
          canEdit={canEdit}
          onOpen={(id) => change({ open: id }, false)}
          onClose={() => change({ open: null }, false)}
        />
      )}
    </>
  );
}
