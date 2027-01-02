import { useState } from 'react';
import { PlusOutlined } from '@ant-design/icons';
import { App, Button, Form, Input, InputNumber, Modal, Skeleton, Table } from 'antd';
import { useQuery } from '@tanstack/react-query';
import { substituteSchema } from '@erp/shared';
import { api, newId, useCan, type Row } from '../api';
import { FailureAlert, useAction, useSubmit } from '../forms';
import { localName, useI18n } from '../i18n';
import { ProductMark, TitleCell } from '../ui';
import { ProductSelect } from './ProductSelect';

/** 产品资料里的替代料:缺这种料时可以用什么顶上。用料展开里缺料时会提示 */
export function Substitutes({ product }: { product: Row }) {
  const { t, locale } = useI18n();
  const { modal } = App.useApp();
  const act = useAction();
  const canEdit = useCan()('bom.edit') && product.active;
  const [adding, setAdding] = useState(false);
  const list = useQuery({ queryKey: ['substitutes', product.id], queryFn: () => api<Row[]>('GET', `/substitutes/${product.id}`) });
  if (!list.data) return <Skeleton active />;
  return (
    <section className="form-card">
      <h2>{t('sub.title')}</h2>
      <p className="muted">{t('sub.hint')}</p>
      {canEdit && (
        <Button icon={<PlusOutlined />} style={{ marginBottom: 14 }} onClick={() => setAdding(true)}>
          {t('sub.add')}
        </Button>
      )}
      {list.data.length === 0 ? (
        <p className="muted">{t('sub.none')}</p>
      ) : (
        <Table
          size="small"
          rowKey="id"
          dataSource={list.data}
          pagination={{ pageSize: 20, hideOnSinglePage: true, showSizeChanger: false }}
          scroll={{ x: 'max-content' }}
          columns={[
            { title: t('sub.title'), render: (_, r) => <TitleCell title={localName(locale, r.substitute)} sub={r.substitute.code} mark={<ProductMark type={r.substitute.type} imageId={r.substitute.imageId} />} /> },
            { title: t('f.ratio'), render: (_, r) => <span className="num nowrap">{`1 ${product.unitCode} → ${r.ratio} ${r.substitute.unitCode}`}</span> },
            { title: t('f.note'), render: (_, r) => <><span>{r.note}</span><small className="block muted">{r.stoppedAt ? t('agreed.stopped', { name: r.stoppedByName }) : r.createdByName}</small></> },
            {
              width: 70,
              render: (_, r) =>
                canEdit && !r.stoppedAt && (
                  <Button type="link" size="small" danger onClick={() => modal.confirm({ title: t('sub.stopAsk', { name: r.substitute.code }), okText: t('agreed.stop'), okButtonProps: { danger: true }, onOk: () => act(() => api('POST', `/substitutes/${product.id}/${r.id}/stop`)) })}>
                    {t('agreed.stop')}
                  </Button>
                ),
            },
          ]}
        />
      )}
      {adding && <AddSubstitute product={product} onClose={() => setAdding(false)} />}
    </section>
  );
}

function AddSubstitute({ product, onClose }: { product: Row; onClose: () => void }) {
  const { t } = useI18n();
  const [form] = Form.useForm();
  const [id] = useState(newId);
  const { submit, busy, failure, clearErrors } = useSubmit(form);
  return (
    <Modal open title={`${t('sub.add')} · ${product.code}`} okText={t('act.save')} cancelText={t('act.cancel')} confirmLoading={busy} onOk={() => form.submit()} onCancel={onClose} mask={{ closable: false }}>
      <Form
        form={form}
        layout="vertical"
        initialValues={{ ratio: '1' }}
        onValuesChange={clearErrors}
        onFinish={async (v: Row) => {
          const body = { ...v, id };
          if (await submit(substituteSchema, body, () => api('POST', `/substitutes/${product.id}`, body))) onClose();
        }}
      >
        <FailureAlert code={failure === 'validation' ? null : failure} />
        <Form.Item name="substituteId" label={t('sub.title')} required>
          <ProductSelect />
        </Form.Item>
        <Form.Item name="ratio" label={t('f.ratio')} extra={t('sub.ratioHint')} required>
          <InputNumber stringMode controls={false} style={{ width: 160 }} />
        </Form.Item>
        <Form.Item name="note" label={t('f.note')}>
          <Input maxLength={500} placeholder={t('sub.noteExample')} />
        </Form.Item>
      </Form>
    </Modal>
  );
}
