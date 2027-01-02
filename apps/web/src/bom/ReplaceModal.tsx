import { useState } from 'react';
import { Alert, Button, Col, Form, InputNumber, Modal, Row as GridRow, Table } from 'antd';
import { useQuery } from '@tanstack/react-query';
import { bomReplaceSchema, type BomProduct, type BomReplaceResult } from '@erp/shared';
import { api, newId, type Row } from '../api';
import { FailureAlert, useSubmit } from '../forms';
import { errorText, localName, useI18n } from '../i18n';
import { ProductMark, TitleCell } from '../ui';
import { ProductSelect } from './ProductSelect';

const MAX = 100;

/** 批量换料:选旧料、新料和倍数,给勾选的产品各建一份草稿 */
export function ReplaceModal({ fromId, onOpen, onClose }: { fromId: string | null; onOpen: (id: string) => void; onClose: () => void }) {
  const { t, locale } = useI18n();
  const [form] = Form.useForm();
  const { submit, busy, failure, clearErrors } = useSubmit(form);
  const [picked, setPicked] = useState<Record<string, BomProduct>>({});
  const [skipped, setSkipped] = useState<string[]>([]);
  // 同一张 BOM 重复提交时用同一个草稿 id,不会建出两份
  const [draftIds] = useState(() => new Map<string, string>());
  const [results, setResults] = useState<(BomReplaceResult & { product: Row })[] | null>(null);
  const from: string | undefined = Form.useWatch('fromId', form) ?? undefined;
  const to: string | undefined = Form.useWatch('toId', form) ?? undefined;
  const list = useQuery({
    queryKey: ['boms', 'using', from],
    queryFn: () => api<{ items: Row[]; total: number }>('GET', `/boms?status=ACTIVE&pageSize=${MAX}&componentId=${from}`),
    enabled: Boolean(from) && !results,
  });
  const boms = from ? (list.data?.items ?? []) : [];
  const chosen = boms.filter((b) => !skipped.includes(b.id));
  const remember = (p: BomProduct) => setPicked((v) => ({ ...v, [p.id]: p }));
  const [a, b] = [from && picked[from], to && picked[to]];

  const product = {
    title: t('f.product'),
    render: (_: unknown, { product: p }: Row) => (
      <TitleCell mark={<ProductMark type={p.type} imageId={p.imageId} />} title={localName(locale, p)} sub={p.code} />
    ),
  };

  if (results) {
    const done = results.filter((r) => r.draftId).length;
    return (
      <Modal open width={680} title={t('bom.replace')} onCancel={onClose} footer={<Button type="primary" onClick={onClose}>{t('act.close')}</Button>}>
        <Alert
          type={done === results.length ? 'success' : 'warning'}
          showIcon
          style={{ marginBottom: 16 }}
          title={[done > 0 && t('bom.replaceDone', { n: done }), done < results.length && t('bom.replaceFailed', { n: results.length - done })]
            .filter(Boolean)
            .join(' · ')}
        />
        <Table
          rowKey="id"
          size="small"
          pagination={false}
          scroll={{ y: 360 }}
          dataSource={results}
          columns={[
            product,
            {
              key: 'result',
              width: 300,
              render: (_, r) =>
                r.draftId ? (
                  <Button type="link" size="small" onClick={() => onOpen(r.draftId!)}>
                    {t('bom.openDraft')}
                  </Button>
                ) : (
                  <span className="muted">{errorText(t, r.error!)}</span>
                ),
            },
          ]}
        />
      </Modal>
    );
  }

  return (
    <Modal
      open
      width={680}
      title={t('bom.replace')}
      okText={t('bom.replaceGo', { n: chosen.length })}
      okButtonProps={{ loading: busy, disabled: chosen.length === 0 }}
      onOk={() => form.submit()}
      onCancel={onClose}
    >
      <FailureAlert code={failure === 'validation' ? null : failure} />
      <p>{t('bom.replaceText')}</p>
      <Form
        form={form}
        layout="vertical"
        initialValues={{ fromId, toId: null, ratio: '1' }}
        onValuesChange={(changed: Row) => {
          clearErrors(changed);
          if ('fromId' in changed) setSkipped([]);
          // 换了条件就是另一次操作
          draftIds.clear();
        }}
        onFinish={async (v: Row) => {
          const body = {
            ...v,
            boms: chosen.map((bom) => {
              if (!draftIds.has(bom.id)) draftIds.set(bom.id, newId());
              return { id: bom.id, draftId: draftIds.get(bom.id) };
            }),
          };
          const saved = await submit(bomReplaceSchema, body, () => api<BomReplaceResult[]>('POST', '/boms/replace', body), false);
          if (saved) setResults(saved.result.map((r) => ({ ...r, product: chosen.find((x) => x.id === r.id)!.product })));
        }}
      >
        <GridRow gutter={16}>
          <Col xs={24} sm={12}>
            <Form.Item name="fromId" label={t('f.fromMaterial')} required>
              <ProductSelect onPick={remember} />
            </Form.Item>
          </Col>
          <Col xs={24} sm={12}>
            <Form.Item name="toId" label={t('f.toMaterial')} required>
              <ProductSelect onPick={remember} />
            </Form.Item>
          </Col>
          <Col xs={24} sm={12}>
            <Form.Item name="ratio" label={t('f.ratio')} extra={t('bom.ratioHint')} required>
              <InputNumber stringMode controls={false} style={{ width: '100%' }} />
            </Form.Item>
          </Col>
        </GridRow>
      </Form>
      {a && b && a.unitCode !== b.unitCode && (
        <Alert type="warning" showIcon style={{ marginBottom: 16 }} title={t('bom.ratioUnit', { from: a.unitCode, to: b.unitCode })} />
      )}
      {from && (
        <Table<Row>
          rowKey="id"
          size="small"
          loading={list.isPending}
          pagination={false}
          scroll={{ y: 320 }}
          dataSource={boms}
          locale={{ emptyText: list.data ? t('bom.replaceNone') : ' ' }}
          rowSelection={{
            selectedRowKeys: chosen.map((x) => x.id),
            onChange: (keys) => setSkipped(boms.filter((x) => !keys.includes(x.id)).map((x) => x.id)),
          }}
          columns={[product, { title: t('f.revision'), width: 100, render: (_, r) => <span className="code-chip">V{r.revision}</span> }]}
          footer={(list.data?.total ?? 0) > MAX ? () => t('bom.replaceMore') : undefined}
        />
      )}
    </Modal>
  );
}
