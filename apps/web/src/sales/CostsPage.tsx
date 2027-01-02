import { useEffect, useState } from 'react';
import { SearchOutlined } from '@ant-design/icons';
import { Alert, Button, Checkbox, Form, Input, InputNumber, Modal, Result, Skeleton, Table } from 'antd';
import { keepPreviousData, useQuery } from '@tanstack/react-query';
import { isZero, productCostSchema, salesSettingSchema, type BomCost } from '@erp/shared';
import { api, useCan, useMe, type Row } from '../api';
import { FailureAlert, useSubmit } from '../forms';
import { errorText, localName, useI18n } from '../i18n';
import { ActualCostModal } from './ActualCostModal';
import { ImpactModal } from './ImpactModal';
import { EmptyList, grouped, PageHead, ProductMark, TitleCell } from '../ui';

const PAGE_SIZE = 20;

/** 参考成本和最低利润率。只有 sales.margin 权限能打开 */
export function CostsPage() {
  const { t, locale } = useI18n();
  const base = useMe().data!.company.baseCurrencyCode;
  const [typed, setTyped] = useState('');
  const [query, setQuery] = useState({ q: '', missing: false, page: 1 });
  useEffect(() => {
    const timer = setTimeout(() => setQuery((v) => (v.q === typed.trim() ? v : { ...v, q: typed.trim(), page: 1 })), 300);
    return () => clearTimeout(timer);
  }, [typed]);
  const list = useQuery({
    queryKey: ['sales-costs', query],
    queryFn: () =>
      api<{ items: Row[]; total: number }>(
        'GET',
        `/sales-costs?${new URLSearchParams({ q: query.q, missing: String(query.missing), page: String(query.page), pageSize: String(PAGE_SIZE) })}`,
      ),
    placeholderData: keepPreviousData,
  });
  const canActual = useCan()('stock.cost');
  const [syncing, setSyncing] = useState(false);
  return (
    <>
      <PageHead title={t('sales-costs')} note={t('costs.intro')}>
        {canActual && <Button onClick={() => setSyncing(true)}>{t('costs.actual')}</Button>}
      </PageHead>
      {syncing && <ActualCostModal onClose={() => setSyncing(false)} />}
      <Setting />
      <div className="panel">
        <div className="panel-tools">
          <Input
            allowClear
            prefix={<SearchOutlined style={{ color: '#a3b0be' }} />}
            placeholder={t('ui.searchIn')}
            aria-label={t('ui.search')}
            style={{ width: 280 }}
            value={typed}
            onChange={(e) => setTyped(e.target.value)}
          />
          <Checkbox checked={query.missing} onChange={(e) => setQuery({ ...query, missing: e.target.checked, page: 1 })}>
            {t('costs.missing')}
          </Checkbox>
        </div>
        {list.error ? (
          <Result status="warning" title={errorText(t, list.error.message)} />
        ) : (
          <Table<Row>
            rowKey="id"
            loading={list.isPending}
            dataSource={list.data?.items}
            scroll={{ x: 'max-content' }}
            locale={{
              emptyText: list.data && (
                <EmptyList
                  name={t('products')}
                  filtered={query.q !== '' || query.missing}
                  onClear={() => {
                    setTyped('');
                    setQuery({ q: '', missing: false, page: 1 });
                  }}
                />
              ),
            }}
            pagination={{
              current: query.page,
              pageSize: PAGE_SIZE,
              total: list.data?.total ?? 0,
              showSizeChanger: false,
              hideOnSinglePage: true,
              onChange: (page) => setQuery({ ...query, page }),
            }}
            columns={[
              {
                title: t('f.product'),
                render: (_, r) => <TitleCell mark={<ProductMark type={r.type} imageId={r.imageId} />} title={localName(locale, r)} sub={r.code} />,
              },
              { title: t('f.spec'), dataIndex: 'spec' },
              {
                title: `${t('f.unitCost')} (${base})`,
                width: 400,
                // 版本变了就换一个新的输入框,显示别人刚存的值
                render: (_, r) => <Cost key={r.version} row={r} />,
              },
            ]}
          />
        )}
      </div>
    </>
  );
}

function Cost({ row }: { row: Row }) {
  const { t } = useI18n();
  const [form] = Form.useForm();
  const { submit, busy, failure } = useSubmit(form);
  const cost = Form.useWatch('cost', form);
  const [open, setOpen] = useState(false);
  const [asking, setAsking] = useState(false);
  const canEstimate = useCan()('bom.cost') && row.hasBom;
  const changed = cost !== undefined && (cost ?? '') !== (row.cost ?? '');
  return (
    <Form
      form={form}
      layout="inline"
      initialValues={{ cost: row.cost }}
      onFinish={(v: Row) => void submit(productCostSchema, v, () => api('PATCH', `/sales-costs/${row.id}`, { ...v, version: row.version }))}
    >
      <Form.Item name="cost" help={failure && failure !== 'validation' ? errorText(t, failure) : undefined}>
        <InputNumber
          stringMode
          controls={false}
          aria-label={`${t('f.unitCost')} ${row.code}`}
          suffix={<span className="muted">/ {row.unitCode}</span>}
          style={{ width: 180 }}
        />
      </Form.Item>
      {changed && (
        <Button type="primary" htmlType="submit" loading={busy}>
          {t('act.save')}
        </Button>
      )}
      {!changed && canEstimate && (
        <Button type="link" onClick={() => setOpen(true)}>
          {t('costs.estimate')}
        </Button>
      )}
      {!changed && row.cost !== null && row.type !== 'FINISHED' && (
        <Button type="link" onClick={() => setAsking(true)}>
          {t('impact.open')}
        </Button>
      )}
      {asking && <ImpactModal row={row} onClose={() => setAsking(false)} />}
      {open && (
        <Estimate
          row={row}
          onClose={() => setOpen(false)}
          onUse={(v) => {
            form.setFieldValue('cost', v);
            setOpen(false);
          }}
        />
      )}
    </Form>
  );
}

/** 只是估算,用不用由人决定,点“用这个成本”之后还要再点保存 */
function Estimate({ row, onClose, onUse }: { row: Row; onClose: () => void; onUse: (cost: string) => void }) {
  const { t, locale } = useI18n();
  const estimate = useQuery({
    queryKey: ['sales-costs', 'estimate', row.id],
    queryFn: () => api<BomCost>('GET', `/sales-costs/${row.id}/estimate`),
    staleTime: 0,
  });
  const e = estimate.data;
  const names = (list: string[]) => list.join(locale === 'zh' ? '、' : ', ');
  const incomplete = !e || e.missing.length > 0 || e.missingRates.length > 0;
  return (
    <Modal
      open
      width={720}
      title={t('costs.estimateTitle', { name: `${row.code} ${localName(locale, row)}` })}
      onCancel={onClose}
      okText={t('costs.use')}
      okButtonProps={{ disabled: incomplete || isZero(e.cost) }}
      onOk={() => e && onUse(e.cost)}
    >
      {estimate.error ? (
        <Result status="warning" title={errorText(t, estimate.error.message)} />
      ) : !e ? (
        <Skeleton active />
      ) : (
        <>
          <p className="muted">{t('costs.estimateNote', { revision: e.revision, unit: e.unitCode, base: e.baseCurrencyCode })}</p>
          {e.missing.length > 0 && (
            <Alert type="warning" showIcon style={{ marginBottom: 12 }} title={t('costs.missingParts', { names: names(e.missing.map((p) => `${p.code} ${localName(locale, p)}`)) })} />
          )}
          {e.missingRates.length > 0 && <Alert type="warning" showIcon style={{ marginBottom: 12 }} title={t('costs.missingRates', { names: names(e.missingRates) })} />}
          {e.noFee.length > 0 && <Alert type="info" showIcon style={{ marginBottom: 12 }} title={t('costs.noFee', { names: names(e.noFee) })} />}
          <Table
            className="read-table"
            style={{ margin: 0 }}
            size="small"
            pagination={false}
            scroll={{ x: 'max-content', y: 360 }}
            rowKey="key"
            dataSource={[
              ...e.lines.map((l, i) => ({
                key: `l${i}`,
                name: `${l.product.code} ${localName(locale, l.product)}`,
                note: l.fromBom ? t('costs.fromBom') : '',
                quantity: `${grouped(l.quantity)} ${l.unitCode}`,
                unitCost: l.unitCost,
                amount: l.unitCost === null ? null : l.amount,
              })),
              ...e.operations.filter((o) => o.amount !== null).map((o) => ({ key: o.id, name: o.name, note: t('costs.fee'), quantity: '', unitCost: null, amount: o.amount })),
            ]}
            columns={[
              { title: t('f.product'), render: (_, r) => <TitleCell title={r.name} sub={r.note} /> },
              { title: t('costs.perUnit'), align: 'right', render: (_, r) => <span className="num nowrap">{r.quantity}</span> },
              { title: t('f.unitCost'), align: 'right', render: (_, r) => <span className="num">{r.unitCost && grouped(r.unitCost)}</span> },
              { title: t('f.amount'), align: 'right', render: (_, r) => <span className="num">{r.amount === null ? '–' : grouped(r.amount)}</span> },
            ]}
          />
          <dl className="totals" style={{ margin: '16px 0 0 auto' }}>
            <div className="grand">
              <dt>{t('costs.result')}</dt>
              <dd className="num">
                {grouped(e.cost)} {e.baseCurrencyCode}
              </dd>
            </div>
          </dl>
        </>
      )}
    </Modal>
  );
}

function Setting() {
  const { t } = useI18n();
  const [form] = Form.useForm();
  const { submit, busy, failure } = useSubmit(form);
  const setting = useQuery({ queryKey: ['sales-costs', 'setting'], queryFn: () => api('GET', '/sales-costs/setting') });
  const row = setting.data;
  if (!row) return null;
  return (
    <section className="panel panel-pad" style={{ marginBottom: 18 }}>
      <FailureAlert code={failure} onReload={() => void setting.refetch()} />
      <Form
        key={row.version}
        form={form}
        layout="vertical"
        initialValues={row}
        onFinish={(v: Row) =>
          void submit(salesSettingSchema, v, () => api('PATCH', '/sales-costs/setting', { ...v, version: row.version }))
        }
      >
        <div className="setting-row">
          <Form.Item name="minMarginPercent" label={t('costs.margin')} extra={t('costs.marginHint')}>
            <InputNumber stringMode controls={false} style={{ width: 140 }} />
          </Form.Item>
          <Form.Item name="overdueDays" label={t('costs.overdue')} extra={t('costs.overdueHint')}>
            <InputNumber stringMode controls={false} precision={0} style={{ width: 140 }} />
          </Form.Item>
        </div>
        <Button htmlType="submit" loading={busy}>
          {t('act.save')}
        </Button>
      </Form>
    </section>
  );
}
