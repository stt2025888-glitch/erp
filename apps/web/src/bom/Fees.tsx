import { useEffect, useState } from 'react';
import { Button, Form, Input, InputNumber, Table } from 'antd';
import { bomFeesSchema } from '@erp/shared';
import { api, useMe, type Row } from '../api';
import { FailureAlert, useSubmit } from '../forms';
import { useI18n } from '../i18n';
import { SourceSelect } from '../master/fields';

/** 每道工序的加工费。只有能看成本的人打得开,和用料分开保存 */
export function Fees({ bom, onDirty }: { bom: Row; onDirty: (dirty: boolean) => void }) {
  const { t } = useI18n();
  const base = useMe().data!.company.baseCurrencyCode;
  const [form] = Form.useForm();
  const [dirty, setDirty] = useState(false);
  const [loaded, setLoaded] = useState<Row | null>(null);
  const { submit, busy, failure, clearFailure } = useSubmit(form);
  // 有没保存的加工费时,关闭窗口前要提醒
  useEffect(() => onDirty(dirty), [dirty, onDirty]);
  const editable = bom.status !== 'VOID';

  useEffect(() => {
    if (dirty || bom === loaded) return;
    form.resetFields();
    form.setFieldsValue({
      fees: bom.operations.map((o: Row) => ({ id: o.id, unitFee: o.unitFee, currencyCode: o.currencyCode ?? base })),
    });
    setLoaded(bom);
  }, [bom, dirty, loaded, form, base]);

  const save = async (values: Row) => {
    const saved = await submit(bomFeesSchema, values, () =>
      api('POST', `/boms/${bom.id}/fees`, { ...values, version: loaded!.version }),
    );
    if (saved) setDirty(false);
  };
  const reload = () => {
    clearFailure();
    setLoaded(null);
    setDirty(false);
  };

  if (bom.operations.length === 0) return <p className="muted">{t('bom.noOperations')}</p>;
  return (
    <>
      <FailureAlert code={failure} onReload={reload} />
      <Form form={form} disabled={!editable} onFinish={save} onValuesChange={() => setDirty(true)}>
        <section className="form-card">
          <h2>{t('bom.fees')}</h2>
          <p className="muted">{t('hint.fees')}</p>
          <Form.List name="fees">
            {(rows) => (
              <Table
                className="edit-table"
                size="small"
                rowKey="key"
                pagination={false}
                dataSource={rows}
                scroll={{ x: 700 }}
                columns={[
                  {
                    title: t('f.operationName'),
                    render: (_, r) => (
                      <span className="cell-text">{`${r.name + 1}. ${bom.operations[r.name]?.name ?? ''}`}</span>
                    ),
                  },
                  {
                    title: t('f.operationType'),
                    width: 220,
                    render: (_, r) => {
                      const o = bom.operations[r.name];
                      return (
                        <span className="cell-text">
                          {o && t(o.type === 'OUTSOURCED' ? 'operation.OUTSOURCED' : 'operation.INHOUSE')}{' '}
                          <span className="muted">{o?.supplier?.name}</span>
                        </span>
                      );
                    },
                  },
                  {
                    title: t('f.unitFee'),
                    width: 170,
                    render: (_, r) => (
                      <>
                        <Form.Item name={[r.name, 'id']} hidden noStyle>
                          <Input />
                        </Form.Item>
                        <Form.Item name={[r.name, 'unitFee']}>
                          <InputNumber
                            aria-label={t('f.unitFee')}
                            stringMode
                            controls={false}
                            suffix={<span className="muted">/ {bom.unitCode}</span>}
                          />
                        </Form.Item>
                      </>
                    ),
                  },
                  {
                    title: t('f.currencyCode'),
                    width: 170,
                    render: (_, r) => (
                      <Form.Item name={[r.name, 'currencyCode']}>
                        <SourceSelect source={{ lookup: 'currencies', by: 'code' }} />
                      </Form.Item>
                    ),
                  },
                ]}
              />
            )}
          </Form.List>
          {editable && (
            <Button type="primary" htmlType="submit" loading={busy} disabled={!dirty} style={{ marginBottom: 18 }}>
              {t('act.save')}
            </Button>
          )}
        </section>
      </Form>
    </>
  );
}
