import { useEffect, useState } from 'react';
import { ArrowDownOutlined, ArrowUpOutlined, DeleteOutlined, PlusOutlined } from '@ant-design/icons';
import { Alert, App, Button, Col, Drawer, Form, Input, InputNumber, Result, Row as GridRow, Select, Skeleton, Table, Tabs } from 'antd';
import { useQuery } from '@tanstack/react-query';
import { bomSchema, OPERATION_TYPES, type AuditEntry, type BomAction, type BomProduct } from '@erp/shared';
import { api, newId, useCan, type Row } from '../api';
import { AuditTable } from '../AuditTable';
import { FailureAlert, useAction, useSubmit } from '../forms';
import { errorText, localName, useI18n, type Key } from '../i18n';
import { useLocation, useNavigate } from 'react-router';
import { BomStatusTag } from './BomPage';
import { Compare } from './CompareView';
import { Explosion } from './Explosion';
import { Fees } from './Fees';
import { StandardTimes } from '../production/Times';
import { ProductSelect } from './ProductSelect';
import { BomView } from './BomView';

/** 从另一个产品的 BOM 带来的内容 */
interface Copied {
  title: string;
  values: Row;
  products: BomProduct[];
}

const byId = (products: BomProduct[]) => Object.fromEntries(products.map((p) => [p.id, p]));

export function BomDrawer({
  id,
  canEdit,
  onOpen,
  onClose,
}: {
  id: string | null;
  canEdit: boolean;
  /** 打开另一张(刚建好的,或刚复制的新版本) */
  onOpen: (id: string) => void;
  onClose: () => void;
}) {
  const { t, locale } = useI18n();
  const { modal } = App.useApp();
  const can = useCan();
  const canCost = can('bom.cost');
  const [form] = Form.useForm();
  const [dirty, setDirty] = useState(false);
  const [feesDirty, setFeesDirty] = useState(false);
  const [timesDirty, setTimesDirty] = useState(false);
  const [newBomId] = useState(newId);
  const [copyId] = useState(newId);
  const navigate = useNavigate();
  const { state } = useLocation() as { state: { copied?: Copied } | null };
  const [copied] = useState(id === null ? state?.copied : undefined);
  const [known, setKnown] = useState<Record<string, BomProduct>>(() => byId(copied?.products ?? []));
  const { submit, busy, failure, clearFailure, clearErrors } = useSubmit(form);
  const act = useAction();

  const record = useQuery({
    queryKey: ['boms', 'record', id],
    queryFn: () => api('GET', `/boms/${id}`),
    enabled: id !== null,
    // 正在编辑时不自动更新,否则版本号会悄悄变新,覆盖别人的修改
    refetchOnWindowFocus: false,
    staleTime: 0,
  });
  const row = record.data;
  const versions = useQuery({
    queryKey: ['boms', 'versions', row?.productId],
    queryFn: async () => (await api<{ items: Row[] }>('GET', `/boms?productId=${row!.productId}&status=all&pageSize=100`)).items.filter((v) => v.status !== 'VOID' || v.id === id),
    enabled: Boolean(row),
  });
  const editable = canEdit && (id === null || row?.status === 'DRAFT');

  const [loaded, setLoaded] = useState<Row | null>(null);
  useEffect(() => {
    if (editable && row && !dirty && row !== loaded) {
      setKnown((k) => ({ ...k, ...byId([row.product, ...row.lines.map((l: Row) => l.product)]) }));
      form.resetFields();
      form.setFieldsValue(row);
      setLoaded(row);
    }
  }, [editable, row, dirty, loaded, form]);

  const reload = async () => {
    setDirty(false);
    setLoaded(null);
    clearFailure();
    await record.refetch();
  };

  const save = async (values: Row) => {
    const saved = await submit(bomSchema, values, () =>
      id === null
        ? api('POST', '/boms', { ...values, id: newBomId })
        : api('PATCH', `/boms/${id}`, { ...values, version: loaded!.version }),
    );
    if (!saved) return;
    setDirty(false);
    if (id === null) onOpen(newBomId);
  };

  const close = () => {
    if (!dirty && !feesDirty && !timesDirty) return onClose();
    modal.confirm({
      title: t('ui.unsavedTitle'),
      content: t('ui.unsavedText'),
      okText: t('act.discard'),
      cancelText: t('act.continue'),
      okButtonProps: { danger: true },
      onOk: onClose,
    });
  };

  const title = row ? `${row.product.code} ${localName(locale, row.product)} V${row.revision}` : t('bom.new');
  const confirmStatus = (action: BomAction) => {
    const text = { ACTIVATE: 'activate', RETIRE: 'retire', VOID: 'void' }[action];
    modal.confirm({
      title: t(`bom.${text}Title` as Key, { name: title }),
      content: t(`bom.${text}Text` as Key),
      okText: t(`bom.${text}` as Key),
      okButtonProps: { danger: action !== 'ACTIVATE' },
      onOk: () => act(() => api('POST', `/boms/${id}/status`, { version: row!.version, action })),
    });
  };
  const copy = async () => {
    if (await act(() => api('POST', `/boms/${id}/copy`, { id: copyId }))) onOpen(copyId);
  };

  /** 相近的产品用料差不多:带着用料和工序去新建,选产品、改几行就行。加工费不带 */
  const copyToOther = () => {
    const ids = new Map<string, string>(row!.operations.map((o: Row) => [o.id, newId()]));
    const values = {
      outputQty: row!.outputQty,
      operations: row!.operations.map(({ name, type, supplierId, remark, id: old }: Row) => ({ id: ids.get(old), name, type, supplierId, remark })),
      lines: row!.lines.map(({ productId, quantity, scrapPercent, remark, operationId }: Row) => ({
        id: newId(), productId, quantity, scrapPercent, remark, operationId: operationId && ids.get(operationId),
      })),
    };
    void navigate('/boms?open=new', { state: { copied: { title, values, products: row!.lines.map((l: Row) => l.product) } satisfies Copied } });
  };

  const details = !editable ? (
    <>
      {canEdit && row && ['ACTIVE', 'RETIRED'].includes(row.status) && (
        <Alert type="info" showIcon title={t('bom.locked')} style={{ marginBottom: 16 }} />
      )}
      {row && <BomView bom={row} />}
    </>
  ) : (
    <>
      {copied && <Alert type="info" showIcon title={t('bom.copiedFrom', { name: copied.title })} style={{ marginBottom: 16 }} />}
      <FailureAlert code={failure} onReload={() => void reload()} />
      <Form
        form={form}
        layout="vertical"
        initialValues={id === null ? (copied?.values ?? { outputQty: '1', lines: [{ id: newId(), scrapPercent: '0' }], operations: [] }) : undefined}
        onFinish={save}
        onValuesChange={(changed: Row) => {
          setDirty(true);
          clearErrors(changed);
        }}
      >
        <section className="form-card">
          <h2>{t('sec.basic')}</h2>
          <GridRow gutter={16}>
            <Col xs={24} md={14}>
              <Form.Item name="productId" label={t('f.product')} required>
                <ProductSelect
                  makeable
                  known={known}
                  disabled={id !== null || undefined}
                  onPick={(p) => setKnown((k) => ({ ...k, [p.id]: p }))}
                />
              </Form.Item>
            </Col>
            <Col xs={24} md={10}>
              <Form.Item name="outputQty" label={t('f.outputQty')} required extra={t('hint.outputQty')}>
                <InputNumber stringMode controls={false} style={{ width: '100%' }} suffix={<Unit known={known} name="productId" />} />
              </Form.Item>
            </Col>
            <Col span={24}>
              <Form.Item name="remark" label={t('f.remark')}>
                <Input.TextArea autoSize={{ minRows: 1, maxRows: 6 }} />
              </Form.Item>
            </Col>
          </GridRow>
        </section>
        <section className="form-card">
          <h2>{t('bom.lines')}</h2>
          <Lines known={known} onPick={(p) => setKnown((k) => ({ ...k, [p.id]: p }))} />
        </section>
        <section className="form-card">
          <h2>{t('bom.operations')}</h2>
          <Operations />
        </section>
      </Form>
    </>
  );

  return (
    <Drawer
      open
      size={1120}
      className="record-drawer"
      onClose={close}
      mask={{ closable: !dirty && !feesDirty && !timesDirty }}
      title={title}
      extra={row && <BomStatusTag status={row.status} />}
      footer={
        canEdit &&
        (id === null || (row && row.status !== 'VOID')) && (
          <div className="drawer-foot">
            <div className="first">
              {!dirty && row?.status === 'DRAFT' && (
                <Button danger onClick={() => confirmStatus('VOID')}>
                  {t('bom.void')}
                </Button>
              )}
              {row?.status === 'ACTIVE' && (
                <Button danger onClick={() => confirmStatus('RETIRE')}>
                  {t('bom.retire')}
                </Button>
              )}
            </div>
            <>
              <Button onClick={close}>{t(editable ? 'act.cancel' : 'act.close')}</Button>
              {row && !dirty && <Button onClick={copyToOther}>{t('bom.copyToOther')}</Button>}
              {row && row.status !== 'DRAFT' && (
                <Button type={row.status === 'ACTIVE' ? 'primary' : 'default'} onClick={() => void copy()}>
                  {t('bom.copy')}
                </Button>
              )}
              {editable && (
                <Button type={row && !dirty ? 'default' : 'primary'} loading={busy} onClick={() => form.submit()}>
                  {t('act.save')}
                </Button>
              )}
              {row && !dirty && row.status !== 'ACTIVE' && (
                <Button type="primary" onClick={() => confirmStatus('ACTIVATE')}>
                  {t(row.status === 'DRAFT' ? 'bom.activate' : 'bom.reactivate')}
                </Button>
              )}
            </>
          </div>
        )
      }
    >
      {record.error ? (
        <Result status="warning" title={errorText(t, record.error.message)} />
      ) : id !== null && !row ? (
        <Skeleton active />
      ) : id === null ? (
        details
      ) : (
        <Tabs
          // 展开和加工费以保存过的内容为准,有没保存的修改时先不能切过去
          items={[
            { key: 'details', label: t('bom.content'), children: details, forceRender: true },
            {
              key: 'explosion',
              label: <span title={dirty ? t('bom.saveFirst') : undefined}>{t('bom.explosion')}</span>,
              disabled: dirty,
              children: <Explosion bom={row!} />,
            },
            ...((versions.data?.length ?? 0) > 1
              ? [
                  {
                    key: 'compare',
                    label: <span title={dirty ? t('bom.saveFirst') : undefined}>{t('bom.compare')}</span>,
                    disabled: dirty,
                    children: <Compare bom={row!} versions={versions.data!} />,
                  },
                ]
              : []),
            ...(canCost
              ? [
                  {
                    key: 'fees',
                    label: <span title={dirty ? t('bom.saveFirst') : undefined}>{t('bom.fees')}</span>,
                    disabled: dirty,
                    children: <Fees bom={row!} onDirty={setFeesDirty} />,
                  },
                ]
              : []),
            ...(can('production.view')
              ? [
                  {
                    key: 'times',
                    label: <span title={dirty ? t('bom.saveFirst') : undefined}>{t('times.title')}</span>,
                    disabled: dirty,
                    children: <StandardTimes bom={row!} onDirty={setTimesDirty} />,
                  },
                ]
              : []),
            { key: 'history', label: t('ui.history'), children: <History id={id} /> },
          ]}
        />
      )}
    </Drawer>
  );
}

/** 跟着所选的产品显示它的单位 */
function Unit({ known, name }: { known: Record<string, BomProduct>; name: string | (string | number)[] }) {
  const productId = Form.useWatch(name);
  return <span className="muted">{known[productId]?.unitCode ?? ''}</span>;
}

function Lines({
  known,
  onPick,
}: {
  known: Record<string, BomProduct>;
  onPick: (p: BomProduct) => void;
}) {
  const { t } = useI18n();
  const operations: Row[] = Form.useWatch('operations') ?? [];
  const options = operations.filter(Boolean).map((o, i) => ({ value: o.id, label: `${i + 1}. ${o.name ?? ''}` }));
  return (
    <Form.List name="lines">
      {(rows, { add, remove }) => (
        <>
          <Table
            className="edit-table"
            size="small"
            rowKey="key"
            pagination={false}
            dataSource={rows}
            scroll={{ x: 900 }}
            columns={[
              { title: '', width: 40, render: (_, __, i) => <span className="cell-text muted num">{i + 1}</span> },
              {
                title: t('f.component'),
                render: (_, r) => (
                  <>
                    <Form.Item name={[r.name, 'id']} hidden noStyle>
                      <Input />
                    </Form.Item>
                    <Form.Item name={[r.name, 'productId']}>
                      <ProductSelect aria-label={t('f.component')} known={known} onPick={onPick} />
                    </Form.Item>
                  </>
                ),
              },
              {
                title: t('f.quantity'),
                width: 160,
                render: (_, r) => (
                  <Form.Item name={[r.name, 'quantity']}>
                    <InputNumber
                      aria-label={t('f.quantity')}
                      stringMode
                      controls={false}
                      suffix={<Unit known={known} name={['lines', r.name, 'productId']} />}
                    />
                  </Form.Item>
                ),
              },
              {
                title: t('f.scrapPercent'),
                width: 110,
                render: (_, r) => (
                  <Form.Item name={[r.name, 'scrapPercent']}>
                    <InputNumber aria-label={t('f.scrapPercent')} stringMode controls={false} />
                  </Form.Item>
                ),
              },
              {
                title: t('f.operationId'),
                width: 160,
                render: (_, r) => (
                  <Form.Item name={[r.name, 'operationId']}>
                    <Select aria-label={t('f.operationId')} allowClear options={options} popupMatchSelectWidth={false} />
                  </Form.Item>
                ),
              },
              {
                title: t('f.remark'),
                width: 170,
                render: (_, r) => (
                  <Form.Item name={[r.name, 'remark']}>
                    <Input aria-label={t('f.remark')} />
                  </Form.Item>
                ),
              },
              {
                width: 52,
                render: (_, r) => (
                  <IconButton icon={<DeleteOutlined />} label="act.remove" onClick={() => remove(r.name)} />
                ),
              },
            ]}
          />
          <Button
            icon={<PlusOutlined />}
            onClick={() => add({ id: newId(), scrapPercent: '0' })}
            style={{ marginBottom: 18 }}
          >
            {t('bom.addLine')}
          </Button>
        </>
      )}
    </Form.List>
  );
}

function Operations() {
  const { t } = useI18n();
  const form = Form.useFormInstance();
  const operations: Row[] = Form.useWatch('operations') ?? [];
  const suppliers = useQuery({
    queryKey: ['boms', 'suppliers'],
    queryFn: () => api<Row[]>('GET', '/boms/options/suppliers'),
  });
  // 原来选的加工厂可能已经不在名单里(取消了外加工),仍要显示名称
  const supplierOptions = (operation?: Row) => {
    const list = (suppliers.data ?? []).filter((s) => s.active || s.id === operation?.supplierId);
    const own = operation?.supplier;
    if (own && own.id === operation.supplierId && !list.some((s) => s.id === own.id)) list.push(own);
    return list.map((s) => ({
      value: s.id,
      label: `${s.code} ${s.name}${s.active ? '' : ` (${t('ui.inactive')})`}`,
    }));
  };
  /** 移除工序时,用在这道工序的料改成不指定,避免留下找不到的工序 */
  const clearLines = (operationId: string) => {
    const lines: Row[] = form.getFieldValue('lines') ?? [];
    form.setFieldValue(
      'lines',
      lines.map((l) => (l?.operationId === operationId ? { ...l, operationId: null } : l)),
    );
  };
  return (
    <Form.List name="operations">
      {(rows, { add, remove, move }) => (
        <>
          {rows.length > 0 && (
            <Table
              className="edit-table"
              size="small"
              rowKey="key"
              pagination={false}
              dataSource={rows}
              scroll={{ x: 900 }}
              columns={[
                { title: '', width: 40, render: (_, __, i) => <span className="cell-text muted num">{i + 1}</span> },
                {
                  title: t('f.operationName'),
                  render: (_, r) => (
                    <>
                      <Form.Item name={[r.name, 'id']} hidden noStyle>
                        <Input />
                      </Form.Item>
                      <Form.Item name={[r.name, 'name']}>
                        <Input aria-label={t('f.operationName')} />
                      </Form.Item>
                    </>
                  ),
                },
                {
                  title: t('f.operationType'),
                  width: 130,
                  render: (_, r) => (
                    <Form.Item name={[r.name, 'type']}>
                      <Select
                        aria-label={t('f.operationType')}
                        options={OPERATION_TYPES.map((o) => ({ value: o, label: t(`operation.${o}`) }))}
                      />
                    </Form.Item>
                  ),
                },
                {
                  title: t('f.supplierId'),
                  width: 240,
                  render: (_, r) =>
                    operations[r.name]?.type === 'OUTSOURCED' && (
                      <Form.Item name={[r.name, 'supplierId']}>
                        <Select
                          aria-label={t('f.supplierId')}
                          allowClear
                          showSearch={{ optionFilterProp: 'label' }}
                          options={supplierOptions(form.getFieldValue(['operations', r.name]))}
                          popupMatchSelectWidth={false}
                        />
                      </Form.Item>
                    ),
                },
                {
                  title: t('f.remark'),
                  width: 190,
                  render: (_, r) => (
                    <Form.Item name={[r.name, 'remark']}>
                      <Input aria-label={t('f.remark')} />
                    </Form.Item>
                  ),
                },
                {
                  width: 130,
                  render: (_, r, i) => (
                    <span style={{ whiteSpace: 'nowrap' }}>
                      <IconButton
                        icon={<ArrowUpOutlined />}
                        label="bom.moveUp"
                        disabled={i === 0}
                        onClick={() => move(i, i - 1)}
                      />
                      <IconButton
                        icon={<ArrowDownOutlined />}
                        label="bom.moveDown"
                        disabled={i === rows.length - 1}
                        onClick={() => move(i, i + 1)}
                      />
                      <IconButton
                        icon={<DeleteOutlined />}
                        label="act.remove"
                        onClick={() => {
                          clearLines(form.getFieldValue(['operations', r.name, 'id']));
                          remove(r.name);
                        }}
                      />
                    </span>
                  ),
                },
              ]}
            />
          )}
          <Button
            icon={<PlusOutlined />}
            onClick={() => add({ id: newId(), type: 'INHOUSE' })}
            style={{ marginBottom: 18 }}
          >
            {t('bom.addOperation')}
          </Button>
        </>
      )}
    </Form.List>
  );
}

function IconButton({
  icon,
  label,
  disabled,
  onClick,
}: {
  icon: React.ReactNode;
  label: Key;
  disabled?: boolean;
  onClick: () => void;
}) {
  const { t } = useI18n();
  return <Button type="text" icon={icon} aria-label={t(label)} title={t(label)} disabled={disabled} onClick={onClick} />;
}

function History({ id }: { id: string }) {
  const history = useQuery({
    queryKey: ['boms', 'history', id],
    queryFn: () => api<AuditEntry[]>('GET', `/boms/${id}/history`),
  });
  return (
    <div className="panel">
      <AuditTable entries={history.data} loading={history.isPending} single />
    </div>
  );
}
