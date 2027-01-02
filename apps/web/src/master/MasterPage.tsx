import { useEffect, useMemo, useState } from 'react';
import { AuditOutlined, EditOutlined, ImportOutlined, PercentageOutlined, PictureOutlined, PlusOutlined, SearchOutlined } from '@ant-design/icons';
import { Alert, App, Button, Drawer, Form, Input, Result, Segmented, Skeleton, Table, Tabs } from 'antd';
import { keepPreviousData, useQuery } from '@tanstack/react-query';
import { Link, useLocation, useNavigate, useSearchParams } from 'react-router';
import { can, differencePercent, RESOURCES, type AuditEntry, type ResourceKey } from '@erp/shared';
import { api, newId, useCan, useLookups, useMe, type Row } from '../api';
import { AuditTable } from '../AuditTable';
import { ExportButton } from '../ExportButton';
import { FailureAlert, useAction, useSubmit } from '../forms';
import { errorText, useI18n, type Key } from '../i18n';
import { EmptyList, PageHead, StatusTag } from '../ui';
import { Fields, RecordView, SourceSelect } from './fields';
import { HourlyRate } from '../production/HourlyRate';
import { FollowUps } from './FollowUps';
import { ImportDrawer } from './ImportDrawer';
import { SimilarCustomers } from './SimilarCustomers';
import { PriceAdjustModal } from '../sales/PriceAdjustModal';
import { PriceList } from '../sales/PriceList';
import { ProductPhoto } from './ProductPhoto';
import { Substitutes } from '../bom/Substitutes';
import { Bought } from '../sales/Bought';
import { CustomerPrices } from '../sales/CustomerPrices';
import { Certificates } from './Certificates';
import { Related } from './Related';
import { isImportable } from './table';
import { PAGES, type PageConfig } from './pages';
import { PriceHistory } from '../purchase/PriceHistory';

const PAGE_SIZE = 20;
const EMPTY_LOOKUPS = {
  currencies: [],
  units: [],
  ports: [],
  paymentTerms: [],
  warehouses: [],
  departments: [],
  defectTypes: [],
  productCategories: [],
  workCenters: [],
  users: [],
  roles: [],
};

/** 所有基础资料共用的列表页。搜索、筛选、页码和打开的资料都记在网址里,刷新或分享链接不会丢 */
export function MasterPage({ resource }: { resource: ResourceKey }) {
  const { t, locale } = useI18n();
  const allowed = useCan();
  const page: PageConfig = PAGES[resource];
  const [params, setParams] = useSearchParams();
  const lookups = useLookups().data ?? EMPTY_LOOKUPS;
  const canEdit = allowed(`${RESOURCES[resource].permission}.edit`);
  const filters = (page.filters ?? []).filter((f) => !f.permission || f.permission.some(allowed));

  const query = useMemo(() => {
    const q = new URLSearchParams(params);
    q.delete('open');
    q.delete('tab');
    q.set('pageSize', String(PAGE_SIZE));
    return q.toString();
  }, [params]);
  const list = useQuery({
    queryKey: ['master', resource, 'list', query],
    queryFn: () => api<{ items: Row[]; total: number }>('GET', `/master/${resource}?${query}`),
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

  // 边输入边搜索,停顿 300 毫秒后才查询
  const [search, setSearch] = useState(params.get('q') ?? '');
  useEffect(() => {
    if (search.trim() === (params.get('q') ?? '')) return;
    const timer = setTimeout(() => change({ q: search.trim() }), 300);
    return () => clearTimeout(timer);
    // 只在输入变化时重新计时
  }, [search]);

  const open = params.get('open');
  const [adjusting, setAdjusting] = useState(false);
  const [importing, setImporting] = useState(false);
  const filtered = ['q', 'active', ...filters.map((f) => f.name)].some((name) => params.get(name));
  const clear = () => {
    setSearch('');
    setParams({});
  };

  return (
    <>
      <PageHead title={t(resource)} note={list.data && t('ui.total', { n: list.data.total })}>
        {resource === 'products' && allowed('quotation.view') && (
          <Button icon={<PictureOutlined />} href={`/print/catalog?${new URLSearchParams({ q: params.get('q') ?? '', categoryId: params.get('categoryId') ?? '' })}`} target="_blank">
            {t('catalog.open')}
          </Button>
        )}
        {(resource === 'products' || resource === 'customers' || resource === 'suppliers') && canEdit && allowed('product.view') && (
          <Link to={`/data-check?kind=${resource}`}>
            <Button icon={<AuditOutlined />}>{t('data-check')}</Button>
          </Link>
        )}
        {resource === 'products' && allowed('sales.price') && (
          <Button icon={<PercentageOutlined />} onClick={() => setAdjusting(true)}>
            {t('price.adjust')}
          </Button>
        )}
        {adjusting && <PriceAdjustModal onClose={() => setAdjusting(false)} />}
        {isImportable(resource) && <ExportButton name={resource} query={query} />}
        {canEdit && isImportable(resource) && (
          <Button icon={<ImportOutlined />} onClick={() => setImporting(true)}>
            {t('import.open')}
          </Button>
        )}
        {canEdit && (
          <Button type="primary" icon={<PlusOutlined />} onClick={() => change({ open: 'new' }, false)}>
            {t('act.new')}
          </Button>
        )}
      </PageHead>
      {page.hint && (
        <p className="page-hint">
          {t(page.hint)}{' '}
          {page.link && (
            <a href={page.link.url} target="_blank" rel="noreferrer">
              {t(page.link.label)}
            </a>
          )}
        </p>
      )}
      <div className="panel">
        <div className="panel-tools">
          <Input
            allowClear
            prefix={<SearchOutlined style={{ color: '#a3b0be' }} />}
            placeholder={t(page.searchHint ?? 'ui.searchIn')}
            aria-label={t('ui.search')}
            style={{ width: 280 }}
            value={search}
            onChange={(e) => setSearch(e.target.value)}
          />
          {filters.map((f) => (
            <SourceSelect
              key={f.name}
              source={f.source!}
              includeInactive
              allowClear
              placeholder={t(f.label ?? (`f.${f.name}` as Key))}
              style={{ minWidth: 170 }}
              value={params.get(f.name)}
              onChange={(v) => change({ [f.name]: v })}
            />
          ))}
          <Segmented
            className="push"
            aria-label={t('ui.status')}
            value={params.get('active') ?? 'true'}
            onChange={(v) => change({ active: v === 'true' ? null : v })}
            options={[
              { value: 'true', label: t(page.voidable ? 'ui.valid' : 'ui.active') },
              { value: 'false', label: t(page.voidable ? 'ui.voided' : 'ui.inactive') },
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
                  name={t(resource)}
                  filtered={filtered}
                  onNew={canEdit ? () => change({ open: 'new' }, false) : undefined}
                  onClear={clear}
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
              ...page.columns.map((c, index) => ({
                key: c.name,
                dataIndex: c.name,
                title: t(c.label ?? (`f.${c.name}` as Key)),
                width: c.width,
                align: c.align,
                render: (value: unknown, row: Row) => {
                  const content = c.render ? c.render(row, { t, locale, options: lookups }) : (value as string);
                  // 第一列是真正的链接,键盘也能打开
                  return index === 0 ? (
                    <a
                      href={`?open=${row.id}`}
                      onClick={(e) => {
                        if (e.metaKey || e.ctrlKey) return e.stopPropagation();
                        e.preventDefault();
                      }}
                    >
                      {content}
                    </a>
                  ) : (
                    content
                  );
                },
              })),
              // 只看启用的时候每一行都一样,不用列出来
              ...(params.get('active') === 'all'
                ? [
                    {
                      key: 'active',
                      title: t('ui.status'),
                      width: 110,
                      render: (_: unknown, row: Row) => <StatusTag active={row.active} voidable={page.voidable} />,
                    },
                  ]
                : []),
            ]}
          />
        )}
      </div>
      {importing && isImportable(resource) && <ImportDrawer resource={resource} onClose={() => setImporting(false)} />}
      {open && (
        <RecordDrawer
          key={open}
          resource={resource}
          id={open === 'new' ? null : open}
          tab={params.get('tab') ?? undefined}
          canEdit={canEdit}
          onClose={() => change({ open: null, tab: null }, false)}
        />
      )}
    </>
  );
}

function RecordDrawer({
  resource,
  id,
  tab,
  canEdit,
  onClose,
}: {
  resource: ResourceKey;
  id: string | null;
  tab?: string;
  canEdit: boolean;
  onClose: () => void;
}) {
  const { t } = useI18n();
  const { modal } = App.useApp();
  const me = useMe().data!;
  const page: PageConfig = PAGES[resource];
  const [form] = Form.useForm();
  const [dirty, setDirty] = useState(false);
  const [newRecordId] = useState(newId);
  // 打开已有的资料先看,点“编辑”才变成表单,免得不小心改到
  const [editing, setEditing] = useState(id === null);
  const { submit, busy, failure, clearFailure, clearErrors } = useSubmit(form);
  const act = useAction();

  const record = useQuery({
    queryKey: ['master', resource, 'record', id],
    queryFn: () => api('GET', `/master/${resource}/${id}`),
    enabled: id !== null,
    // 正在编辑时不自动更新,否则版本号会悄悄变新,覆盖别人的修改
    refetchOnWindowFocus: false,
    staleTime: 0,
  });
  const row = record.data;
  const editable = canEdit && (id === null || (row !== undefined && !page.readOnly?.(row)));

  // 表单里的内容对应哪个版本;保存时用它判断别人有没有先改
  const [loaded, setLoaded] = useState<Row | null>(null);
  useEffect(() => {
    if (editing && row && !dirty && row !== loaded) {
      form.resetFields();
      form.setFieldsValue(row);
      setLoaded(row);
    }
  }, [editing, row, dirty, loaded, form]);

  const reload = async () => {
    setDirty(false);
    setLoaded(null);
    clearFailure();
    await record.refetch();
  };

  const save = async (values: Row) => {
    const schema = RESOURCES[resource].schema;
    if (resource === 'exchange-rates' && !(await confirmRate(values))) return;
    const saved = await submit(schema, { ...loaded, ...values }, () =>
      id === null
        ? api('POST', `/master/${resource}`, { ...values, id: newRecordId })
        : api('PATCH', `/master/${resource}/${id}`, { ...values, version: loaded!.version }),
    );
    if (!saved) return;
    if (id === null) onClose();
    else backToView();
  };

  /** 汇率录错小数点会影响之后的每一张单据,所以和最近一条相差超过 10% 时先问一次 */
  const confirmRate = async (values: Row) => {
    const checked = RESOURCES['exchange-rates'].schema.safeParse({ ...loaded, ...values });
    if (!checked.success) return true; // 交给表单标红
    const { currencyCode, date, rate } = checked.data;
    const base = me.company.baseCurrencyCode;
    const query = new URLSearchParams({ currencyCode, baseCurrencyCode: base, pageSize: '100' });
    const { items } = await api<{ items: Row[] }>('GET', `/master/exchange-rates?${query}`).catch(() => ({ items: [] as Row[] }));
    const others = items.filter((r) => r.id !== id);
    const nearest = others.find((r) => r.date <= date) ?? others.at(-1);
    const percent = nearest ? differencePercent(rate, nearest.rate) : 0;
    if (!nearest || percent <= 10) return true;
    return new Promise<boolean>((resolve) =>
      modal.confirm({
        title: t('rates.unusualTitle', { percent }),
        content: t('rates.unusualText', { date: nearest.date, previous: nearest.rate, rate, currency: currencyCode, base }),
        okText: t('act.save'),
        cancelText: t('act.continue'),
        onOk: () => resolve(true),
        onCancel: () => resolve(false),
      }),
    );
  };

  const backToView = () => {
    setDirty(false);
    setLoaded(null);
    clearFailure();
    setEditing(false);
  };
  const leave = (then: () => void) => {
    if (!dirty) return then();
    modal.confirm({
      title: t('ui.unsavedTitle'),
      content: t('ui.unsavedText'),
      okText: t('act.discard'),
      cancelText: t('act.continue'),
      okButtonProps: { danger: true },
      onOk: then,
    });
  };
  const close = () => leave(onClose);

  const toggle = (current: Row) => {
    const run = () =>
      act(() => api('POST', `/master/${resource}/${id}/active`, { version: current.version, active: !current.active }));
    if (!current.active) return void run();
    modal.confirm({
      title: t(page.voidable ? 'ui.voidTitle' : 'ui.deactivateTitle', { name: page.title(current) }),
      content: t(page.voidable ? 'ui.voidText' : 'ui.deactivateText'),
      okText: t(page.voidable ? 'act.void' : 'act.deactivate'),
      okButtonProps: { danger: true },
      onOk: run,
    });
  };

  // 从别的页面过来新建时(例如询盘),或者复制产品时,带来的内容
  const { state } = useLocation() as { state: { defaults?: Row; copiedFrom?: string } | null };
  const navigate = useNavigate();
  /** 做相近的产品,例如换颜色或尺寸。编号和条码每个产品不同,不带过来 */
  const copied = (from: Row) =>
    Object.fromEntries(page.sections.flatMap((s) => s.fields.map((f) => f.name)).filter((n) => !['code', 'barcode'].includes(n)).map((n) => [n, from[n]]));
  const initial = {
    ...page.defaults,
    ...(resource === 'customers' && { ownerId: can(me.permissions, 'customer.viewAll') ? undefined : me.id }),
    ...(resource === 'exchange-rates' && { date: localToday() }),
    ...(id === null && state?.defaults),
  };

  const view = row && (
    <>
      {page.readOnly?.(row) && (
        <Alert type="info" showIcon title={t('hint.systemWarehouse')} style={{ marginBottom: 16 }} />
      )}
      {resource === 'products' && <ProductPhoto product={row} editable={editable} />}
      <RecordView sections={page.sections} row={row} />
    </>
  );
  const edit = (
    <>
      {id === null && state?.copiedFrom && <Alert type="info" showIcon title={t('product.copied', { name: state.copiedFrom })} style={{ marginBottom: 16 }} />}
      <FailureAlert code={failure} onReload={() => void reload()} />
      <Form
        form={form}
        layout="vertical"
        initialValues={id === null ? initial : undefined}
        onFinish={save}
        onValuesChange={(changed: Row) => {
          setDirty(true);
          clearErrors(changed);
        }}
      >
        {resource === 'customers' && <SimilarCustomers form={form} id={id} />}
        {page.sections.map((s) => (
          <section key={s.title} className="form-card">
            {page.sections.length > 1 && <h2>{t(s.title)}</h2>}
            <Fields fields={s.fields} creating={id === null} editable />
          </section>
        ))}
      </Form>
    </>
  );

  return (
    <Drawer
      open
      size={820}
      className="record-drawer"
      onClose={close}
      mask={{ closable: !dirty }}
      title={id === null ? `${t('act.new')} · ${t(resource)}` : row ? page.title(row) : t(resource)}
      extra={row && <StatusTag active={row.active} voidable={page.voidable} />}
      footer={
        editing ? (
          <div className="drawer-foot">
            <Button onClick={() => (id === null ? close() : leave(backToView))}>{t('act.cancel')}</Button>
            <Button type="primary" loading={busy} onClick={() => form.submit()}>
              {t('act.save')}
            </Button>
          </div>
        ) : (
          editable && row && (
            <div className="drawer-foot">
              <Button className="first" danger={row.active} onClick={() => toggle(row)}>
                {t(
                  row.active
                    ? page.voidable
                      ? 'act.void'
                      : 'act.deactivate'
                    : page.voidable
                      ? 'act.restore'
                      : 'act.activate',
                )}
              </Button>
              <Button onClick={onClose}>{t('act.close')}</Button>
              {resource === 'products' && (
                <Button onClick={() => void navigate('/products?open=new', { state: { defaults: copied(row), copiedFrom: page.title(row) } })}>{t('sales.copy')}</Button>
              )}
              <Button type="primary" icon={<EditOutlined />} onClick={() => setEditing(true)}>
                {t('act.edit')}
              </Button>
            </div>
          )
        )
      }
    >
      {record.error ? (
        <Result status="warning" title={errorText(t, record.error.message)} />
      ) : id !== null && !row ? (
        <Skeleton active />
      ) : editing ? (
        edit
      ) : (
        <Tabs
          defaultActiveKey={tab}
          items={[
            { key: 'details', label: t('ui.details'), children: view },
            ...(resource === 'customers' ? [{ key: 'follow', label: t('follow.title'), children: <FollowUps customerId={id!} /> }] : []),
            ...(resource === 'customers' && can(me.permissions, 'quotation.view') ? [{ key: 'agreed', label: t('agreed.title'), children: <CustomerPrices customer={row!} /> }] : []),
            ...(resource === 'products' && can(me.permissions, 'quotation.view')
              ? [{ key: 'prices', label: t('price.title'), children: <PriceList product={row!} /> }]
              : []),
            ...(resource === 'products' && can(me.permissions, 'purchase.view') ? [{ key: 'purchase-prices', label: t('prices.title'), children: <PriceHistory productId={id!} /> }] : []),
            ...((resource === 'customers' || resource === 'products') && can(me.permissions, 'order.view')
              ? [{ key: 'bought', label: t(resource === 'customers' ? 'bought.products' : 'bought.customers'), children: <Bought by={resource === 'customers' ? 'customerId' : 'productId'} id={id!} active={row!.active} /> }]
              : []),
            ...(resource === 'products' && row!.type !== 'FINISHED' && can(me.permissions, 'bom.view') ? [{ key: 'substitutes', label: t('sub.title'), children: <Substitutes product={row!} /> }] : []),
            ...(resource === 'work-centers' && can(me.permissions, 'bom.cost')
              ? [{ key: 'rate', label: t('rate.title'), children: <HourlyRate id={id!} /> }]
              : []),
            ...(resource === 'customers' || resource === 'products' || resource === 'suppliers'
              ? [
                  { key: 'related', label: t('ui.related'), children: <Related resource={resource} id={id!} active={row!.active} /> },
                  { key: 'certificates', label: t('cert.tab'), children: <Certificates kind={resource} id={id!} editable={editable} /> },
                ]
              : []),
            { key: 'history', label: t('ui.history'), children: <History resource={resource} id={id!} /> },
          ]}
        />
      )}
    </Drawer>
  );
}

function History({ resource, id }: { resource: ResourceKey; id: string }) {
  const history = useQuery({
    queryKey: ['master', resource, 'history', id],
    queryFn: () => api<AuditEntry[]>('GET', `/master/${resource}/${id}/history`),
  });
  return (
    <div className="panel">
      <AuditTable entries={history.data} loading={history.isPending} single />
    </div>
  );
}

const localToday = () => {
  const now = new Date();
  return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;
};
