import { useEffect, useState } from 'react';
import { SearchOutlined } from '@ant-design/icons';
import { Button, Checkbox, Form, Input, InputNumber, Result, Table } from 'antd';
import { keepPreviousData, useQuery } from '@tanstack/react-query';
import { productCostSchema, salesSettingSchema } from '@erp/shared';
import { api, useMe, type Row } from '../api';
import { FailureAlert, useSubmit } from '../forms';
import { errorText, localName, useI18n } from '../i18n';
import { EmptyList, PageHead, ProductMark, TitleCell } from '../ui';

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
  return (
    <>
      <PageHead title={t('sales-costs')} note={t('costs.intro')} />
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
                render: (_, r) => <TitleCell mark={<ProductMark type={r.type} />} title={localName(locale, r)} sub={r.code} />,
              },
              { title: t('f.spec'), dataIndex: 'spec' },
              {
                title: `${t('f.unitCost')} (${base})`,
                width: 340,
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
    </Form>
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
        <Form.Item label={t('costs.margin')} extra={t('costs.marginHint')} htmlFor="minMarginPercent" style={{ margin: 0 }}>
          <span className="tags">
            <Form.Item name="minMarginPercent" noStyle>
              <InputNumber id="minMarginPercent" stringMode controls={false} style={{ width: 140 }} />
            </Form.Item>
            <Button htmlType="submit" loading={busy}>
              {t('act.save')}
            </Button>
          </span>
        </Form.Item>
      </Form>
    </section>
  );
}
