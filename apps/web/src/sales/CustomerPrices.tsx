import { useState } from 'react';
import { DeleteOutlined, PlusOutlined, PrinterOutlined, SnippetsOutlined } from '@ant-design/icons';
import { App, Button, Form, Input, InputNumber, Modal, Skeleton, Table } from 'antd';
import { useQuery } from '@tanstack/react-query';
import { customerPriceSchema, type BomProduct, type PriceTier } from '@erp/shared';
import { api, newId, useCan, type Row } from '../api';
import { ProductSelect } from '../bom/ProductSelect';
import { FailureAlert, useAction, useSubmit } from '../forms';
import { localName, useI18n } from '../i18n';
import { SourceSelect } from '../master/fields';
import { DaysLeft, grouped, ProductMark, TitleCell } from '../ui';
import { DateItem, daysBetween, localToday } from './common';
import { PasteLines } from './PasteLines';

const isOld = (r: Row, today: string) => Boolean(r.stoppedAt || (r.validTo && r.validTo < today));

/** 客户资料里的协议价:谈好的价格、有效期。填单价时提示,和协议价不一样会标出来 */
export function CustomerPrices({ customer }: { customer: Row }) {
  const { t, locale } = useI18n();
  const { modal } = App.useApp();
  const can = useCan();
  const act = useAction();
  const canEdit = can('sales.price') && can('product.view') && customer.active;
  const [adding, setAdding] = useState(false);
  const [all, setAll] = useState(false);
  const today = localToday();
  const list = useQuery({ queryKey: ['customer-prices', customer.id], queryFn: () => api<Row[]>('GET', `/customer-prices/${customer.id}`) });
  if (!list.data) return <Skeleton active />;
  const old = list.data.filter((r) => isOld(r, today)).length;
  const rows = all ? list.data : list.data.filter((r) => !isOld(r, today));
  return (
    <section className="form-card">
      <h2>{t('agreed.title')}</h2>
      <p className="muted">{t('agreed.hint')}</p>
      <div className="tags" style={{ marginBottom: 14 }}>
        {canEdit && (
          <Button icon={<PlusOutlined />} onClick={() => setAdding(true)}>
            {t('agreed.add')}
          </Button>
        )}
        {list.data.length > old && can('product.view') && (
          <Button icon={<PrinterOutlined />} href={`/print/catalog?${new URLSearchParams({ customerId: customer.id, currency: customer.currencyCode, only: 'agreed' })}`} target="_blank">
            {t('catalog.priceList')}
          </Button>
        )}
        {old > 0 && (
          <Button type="link" onClick={() => setAll(!all)}>
            {t(all ? 'agreed.hideOld' : 'agreed.showOld', { n: old })}
          </Button>
        )}
      </div>
      {rows.length === 0 ? (
        <p className="muted">{t('agreed.none')}</p>
      ) : (
        <Table
          size="small"
          rowKey="id"
          dataSource={rows}
          pagination={{ pageSize: 20, hideOnSinglePage: true, showSizeChanger: false }}
          scroll={{ x: 'max-content' }}
          columns={[
            { title: t('f.product'), render: (_, r) => <TitleCell title={localName(locale, r.product)} sub={r.product.code} mark={<ProductMark type={r.product.type} imageId={r.product.imageId} />} /> },
            {
              title: t('f.unitPrice'),
              render: (_, r) =>
                (r.tiers as PriceTier[]).map((x) => (
                  <div className="num nowrap" key={x.minQuantity}>
                    <b>{`${grouped(x.unitPrice)} ${r.currencyCode}`}</b>
                    {(r.tiers.length > 1 || x.minQuantity !== '1') && <span className="muted">{` · ≥ ${grouped(x.minQuantity)} ${r.product.unitCode}`}</span>}
                  </div>
                )),
            },
            {
              title: t('agreed.period'),
              render: (_, r) => (
                <>
                  <span className="num nowrap">{r.validTo ? `${r.validFrom} – ${r.validTo}` : t('agreed.from', { date: r.validFrom })}</span>
                  {r.stoppedAt ? <small className="block muted">{t('agreed.stopped', { name: r.stoppedByName })}</small> : r.validTo && r.validTo < today ? <small className="block muted">{t('agreed.over')}</small> : r.validTo && daysBetween(today, r.validTo) <= 30 && <small className="block"><DaysLeft date={r.validTo} /></small>}
                </>
              ),
            },
            { title: t('f.note'), render: (_, r) => <><span>{r.note}</span><small className="block muted">{r.createdByName}</small></> },
            {
              width: 70,
              render: (_, r) =>
                canEdit && !isOld(r, today) && (
                  <Button type="link" size="small" danger onClick={() => modal.confirm({ title: t('agreed.stopAsk', { name: r.product.code }), content: t('agreed.stopText'), okText: t('agreed.stop'), okButtonProps: { danger: true }, onOk: () => act(() => api('POST', `/customer-prices/${customer.id}/${r.id}/stop`)) })}>
                    {t('agreed.stop')}
                  </Button>
                ),
            },
          ]}
        />
      )}
      {adding && <AddPrices customer={customer} onClose={() => setAdding(false)} />}
    </section>
  );
}

/** 同一个产品填几行就是几档数量 */
const toItems = (lines: Row[]) => {
  const items = new Map<string, Row>();
  lines.forEach((l, at) => {
    const tier = { minQuantity: l?.quantity ?? null, unitPrice: l?.unitPrice ?? null };
    const item = l?.productId && items.get(l.productId);
    if (item) {
      item.tiers.push(tier);
      item.rows.push(at);
    } else items.set(l?.productId ?? `row-${at}`, { id: l?.id, productId: l?.productId, tiers: [tier], rows: [at] });
  });
  return [...items.values()];
};

function AddPrices({ customer, onClose }: { customer: Row; onClose: () => void }) {
  const { t } = useI18n();
  const [form] = Form.useForm();
  const { submit, busy, failure, clearErrors } = useSubmit(form);
  const [known, setKnown] = useState<Record<string, BomProduct>>({});
  const [pasting, setPasting] = useState(false);
  const know = (p: BomProduct) => setKnown((k) => ({ ...k, [p.id]: p }));
  /** 出错的位置从“第几个产品的第几档”换回表格里的第几行 */
  const schema = {
    safeParse: (v: Row) => {
      const items = toItems(v.lines ?? []);
      const checked = customerPriceSchema.safeParse({ ...v, items });
      if (checked.success) return checked;
      const issues = checked.error.issues.map((i) => {
        const [top, at, part, tier, field] = i.path as (string | number)[];
        if (top !== 'items' || at === undefined) return { path: top === 'items' ? ['lines'] : (i.path as (string | number)[]), message: i.message };
        const rows = items[at as number]!.rows as number[];
        return { path: ['lines', part === 'tiers' ? rows[typeof tier === 'number' ? tier : rows.length - 1]! : rows[0]!, part === 'tiers' ? (field === 'unitPrice' ? 'unitPrice' : 'quantity') : 'productId'], message: i.message };
      });
      return { success: false as const, error: { issues } };
    },
  };
  return (
    <Modal open width={860} title={`${t('agreed.add')} · ${customer.name}`} okText={t('act.save')} cancelText={t('act.cancel')} confirmLoading={busy} onOk={() => form.submit()} onCancel={onClose} mask={{ closable: false }}>
      <Form
        form={form}
        layout="vertical"
        initialValues={{ currencyCode: customer.currencyCode, validFrom: localToday(), lines: [{ id: newId(), quantity: '1' }] }}
        onValuesChange={clearErrors}
        onFinish={async () => {
          const v: Row = form.getFieldsValue(true);
          const items = toItems(v.lines ?? []).map(({ rows: _, ...x }) => x);
          if (await submit(schema, v, () => api('POST', `/customer-prices/${customer.id}`, { ...v, lines: undefined, items }))) onClose();
        }}
      >
        <FailureAlert code={failure === 'validation' ? null : failure} />
        <div className="agreed-head">
          <Form.Item name="currencyCode" label={t('f.currencyCode')} required>
            <SourceSelect source={{ lookup: 'currencies', by: 'code' }} />
          </Form.Item>
          <DateItem name="validFrom" label="f.validFrom" required />
          <DateItem name="validTo" label="f.validTo" />
          <Form.Item name="note" label={t('f.note')}>
            <Input maxLength={500} placeholder={t('agreed.noteExample')} />
          </Form.Item>
        </div>
        <Form.List name="lines">
          {(rows, { add, remove }, { errors }) => (
            <>
              <Table
                className="edit-table"
                size="small"
                rowKey="key"
                pagination={false}
                dataSource={rows}
                scroll={{ x: 640, y: 360 }}
                columns={[
                  { title: t('f.product'), render: (_, r) => <Form.Item name={[r.name, 'productId']}><ProductSelect url="/sales/quotations/options/products" aria-label={t('f.product')} known={known} onPick={know} /></Form.Item> },
                  { title: t('price.minQuantity'), width: 150, render: (_, r) => <Form.Item name={[r.name, 'quantity']}><InputNumber aria-label={t('price.minQuantity')} stringMode controls={false} /></Form.Item> },
                  { title: t('f.unitPrice'), width: 150, render: (_, r) => <Form.Item name={[r.name, 'unitPrice']}><InputNumber aria-label={t('f.unitPrice')} stringMode controls={false} /></Form.Item> },
                  { width: 52, render: (_, r) => <Button type="text" icon={<DeleteOutlined />} aria-label={t('act.remove')} title={t('act.remove')} onClick={() => remove(r.name)} /> },
                ]}
              />
              <Form.ErrorList errors={errors} />
              <div className="tags">
                <Button icon={<PlusOutlined />} onClick={() => add({ id: newId(), quantity: '1' })}>
                  {t('sales.addLine')}
                </Button>
                <Button icon={<SnippetsOutlined />} onClick={() => setPasting(true)}>
                  {t('paste.button')}
                </Button>
                <span className="muted">{t('agreed.tiers')}</span>
              </div>
              {pasting && (
                <PasteLines
                  kind="quotations"
                  customerId={customer.id}
                  room={200 - rows.length}
                  onClose={() => setPasting(false)}
                  onAdd={(added, products) => {
                    products.forEach(know);
                    form.setFieldValue('lines', [...(form.getFieldValue('lines') ?? []).filter((l: Row) => l?.productId), ...added.map(({ customerItemNo: _, ...l }) => l)]);
                  }}
                />
              )}
            </>
          )}
        </Form.List>
      </Form>
    </Modal>
  );
}
