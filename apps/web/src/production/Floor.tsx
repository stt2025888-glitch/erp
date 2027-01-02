import { useEffect, useRef, useState } from 'react';
import { DeleteOutlined, PlusOutlined } from '@ant-design/icons';
import { AutoComplete, Button, Checkbox, Col, Drawer, Form, Input, InputNumber, Modal, Row as GridRow, Select } from 'antd';
import { useQuery } from '@tanstack/react-query';
import { finishSchema, issueSchema, reportSchema, shortSerials, type ReportKind } from '@erp/shared';
import { api, newId, useCan, type Row } from '../api';
import { FailureAlert, useSubmit } from '../forms';
import { localName, useI18n, type Key } from '../i18n';
import { DateItem, localToday } from '../sales/common';
import { SerialInput } from '../stock/common';
import { InboundPlace } from '../stock/DocumentForm';
import { PickFields } from '../stock/Pick';
import { moveTo, pickInto, ScanBar, ScannedIndex, useStockOf, type Hit } from '../stock/Scan';
import { grouped, TitleCell } from '../ui';

/** 报工、发给加工厂、从加工厂收回 */
export function ReportModal({ doc, operation, kind, onClose }: { doc: Row; operation: Row; kind: ReportKind; onClose: () => void }) {
  const { t } = useI18n();
  const [form] = Form.useForm();
  const [id] = useState(newId);
  const { submit, busy, failure, clearErrors } = useSubmit(form);
  const most = kind === 'RECEIVE' ? operation.outside : operation.open;
  return (
    <Modal
      open
      title={`${t(`production.${kind}`)} · ${operation.name}`}
      okText={t('act.save')}
      okButtonProps={{ loading: busy }}
      onOk={() => form.submit()}
      onCancel={onClose}
    >
      <FailureAlert code={failure} />
      <Form
        form={form}
        layout="vertical"
        initialValues={{ date: localToday(), quantity: most === '0' ? undefined : most, scrap: undefined }}
        onValuesChange={clearErrors}
        onFinish={async (v: Row) => {
          const input = { ...v, id, operationId: operation.id, kind };
          if (await submit(reportSchema, input, () => api('POST', `/production/orders/${doc.id}/reports`, input))) onClose();
        }}
      >
        <GridRow gutter={16}>
          <Col span={12}>
            <Form.Item
              name="quantity"
              label={t(kind === 'SEND' ? 'production.sendQuantity' : 'f.goodQuantity')}
              required
              extra={t(kind === 'RECEIVE' ? 'production.outsideN' : 'production.openN', { n: `${grouped(most)} ${doc.unitCode}` })}
            >
              <InputNumber stringMode controls={false} style={{ width: '100%' }} suffix={<span className="muted">{doc.unitCode}</span>} />
            </Form.Item>
          </Col>
          {kind !== 'SEND' && (
            <Col span={12}>
              <Form.Item name="scrap" label={t('f.scrapQuantity')}>
                <InputNumber stringMode controls={false} style={{ width: '100%' }} placeholder="0" suffix={<span className="muted">{doc.unitCode}</span>} />
              </Form.Item>
            </Col>
          )}
          <Col span={12}>
            <DateItem name="date" label="f.date" required />
          </Col>
          <Col span={12}>
            <Form.Item name="worker" label={t(kind === 'REPORT' ? 'f.worker' : 'f.deliveryNote')}>
              {kind === 'REPORT' ? <WorkerInput /> : <Input maxLength={100} />}
            </Form.Item>
          </Col>
          {kind === 'REPORT' && (
            <Col span={12}>
              <Form.Item name="hours" label={t('f.hours')}>
                <InputNumber stringMode controls={false} style={{ width: '100%' }} />
              </Form.Item>
            </Col>
          )}
          <Col span={24}>
            <Form.Item name="remark" label={t('f.remark')}>
              <Input maxLength={500} />
            </Form.Item>
          </Col>
        </GridRow>
      </Form>
    </Modal>
  );
}

/** 从以前报过工的人里选,名字写法一样,算工资才不会分成两个人 */
export function WorkerInput(props: { id?: string; value?: string; onChange?: (v: string) => void; 'aria-label'?: string; placeholder?: string }) {
  const names = useQuery({ queryKey: ['production', 'workers'], queryFn: () => api<string[]>('GET', '/production/workers'), enabled: useCan()('production.view') });
  return <AutoComplete {...props} maxLength={100} options={(names.data ?? []).map((value) => ({ value }))} showSearch={{ filterOption: (q, o) => String(o!.value).includes(q) }} />;
}

const Cell = ({ label, grow = 1, children }: { label: Key; grow?: number; children: React.ReactNode }) => {
  const { t } = useI18n();
  return (
    <div className="cell" style={{ flex: `${grow} 1 ${grow * 130}px` }}>
      <label>{t(label)}</label>
      {children}
    </div>
  );
};

function PostDrawer({ title, okText, busy, onOk, onClose, children }: { title: string; okText: string; busy: boolean; onOk: () => void; onClose: () => void; children: React.ReactNode }) {
  const { t } = useI18n();
  return (
    <Drawer
      open
      size={1080}
      className="record-drawer"
      onClose={onClose}
      mask={{ closable: false }}
      title={title}
      footer={
        <div className="drawer-foot">
          <div className="first muted">{t('stock.postHint')}</div>
          <Button onClick={onClose}>{t('act.cancel')}</Button>
          <Button type="primary" loading={busy} onClick={onOk}>
            {okText}
          </Button>
        </div>
      }
    >
      {children}
    </Drawer>
  );
}

const RemoveButton = ({ onClick }: { onClick: () => void }) => {
  const { t } = useI18n();
  return <Button type="text" icon={<DeleteOutlined />} aria-label={t('act.remove')} title={t('act.remove')} onClick={onClick} />;
};

/** 领料:先带出还没领够的料。同一种料要从几个批次领,就加一行 */
export function IssueForm({ doc, onClose }: { doc: Row; onClose: () => void }) {
  const { t, locale } = useI18n();
  const [form] = Form.useForm();
  const [id] = useState(newId);
  const { submit, busy, failure, clearErrors } = useSubmit(form);
  const lines: Row[] = Form.useWatch('lines', { form, preserve: true }) ?? [];
  const materialOf = (mid?: string): Row | undefined => doc.materials.find((m: Row) => m.id === mid);
  const row = (m: Row) => ({ materialId: m.id, quantity: m.product.trackSerial || m.left === '0' ? undefined : m.left });
  const stockOf = useStockOf();
  const last = useRef<number | null>(null);
  const scan = async (hit: Hit) => {
    const rows: Row[] = form.getFieldValue('lines') ?? [];
    if (hit.kind === 'LOCATION') {
      const row = last.current === null ? undefined : rows[last.current];
      if (!row) return 'scanProductFirst';
      const moved = moveTo(row, await stockOf(materialOf(row.materialId)!.productId, true), hit.location.id);
      if (!moved) return 'scanNoStock';
      form.setFieldValue(['lines', last.current!], moved);
      return null;
    }
    // 已经领够、没列出来的也可以扫进来,算超领
    const material = doc.materials.find((m: Row) => m.productId === hit.product.id);
    if (!material) return 'scanNotHere';
    const mine = (r: Row) => materialOf(r?.materialId)?.productId === hit.product.id;
    const list = rows.some(mine) ? rows : [...rows, { materialId: material.id }];
    const result = pickInto(list, mine, hit, await stockOf(hit.product.id, true), { materialId: list.find(mine)!.materialId });
    if ('error' in result) return result.error;
    form.setFieldValue('lines', result.rows);
    last.current = result.at;
    return null;
  };
  return (
    <PostDrawer title={t('production.issueTitle', { name: doc.code })} okText={t('production.issue')} busy={busy} onOk={() => form.submit()} onClose={onClose}>
      <FailureAlert code={failure} />
      <Form
        form={form}
        layout="vertical"
        initialValues={{ date: localToday(), lines: doc.materials.filter((m: Row) => m.left !== '0').map(row) }}
        onValuesChange={clearErrors}
        onFinish={async (v: Row) => {
          const input = { ...v, id, lines: v.lines ?? [] };
          if (await submit(issueSchema, input, () => api('POST', `/production/orders/${doc.id}/issue`, input))) onClose();
        }}
      >
        <section className="form-card">
          <GridRow gutter={16}>
            <Col xs={12} md={6}>
              <DateItem name="date" label="f.date" required />
            </Col>
            <Col xs={24} md={18}>
              <Form.Item name="remark" label={t('f.remark')} extra={t('production.overHint')}>
                <Input maxLength={500} />
              </Form.Item>
            </Col>
          </GridRow>
        </section>
        <section className="form-card">
          <h2>{t('bom.lines')}</h2>
          <ScanBar onScan={scan} hint={t('scan.checkHint')} />
          <Form.List name="lines">
            {(rows, { add, remove }) => (
              <>
                {rows.map((r, i) => {
                  const m = materialOf(lines[r.name]?.materialId);
                  return (
                    <div className="stock-line" key={r.key}>
                      <ScannedIndex n={i + 1} scanned={lines[r.name]?.scanned} />
                      <div className="cells">
                        <Cell label="bom.lines" grow={2}>
                          <Form.Item name={[r.name, 'materialId']}>
                            <Select
                              aria-label={t('bom.lines')}
                              placeholder={t('ui.select')}
                              popupMatchSelectWidth={false}
                              options={doc.materials.map((x: Row) => ({ value: x.id, label: `${x.productCode} ${localName(locale, x)} · ${t('production.toIssue')} ${grouped(x.left)} ${x.unitCode}` }))}
                            />
                          </Form.Item>
                        </Cell>
                        <PickFields key={m?.id} path={['lines', r.name]} name={r.name} product={m?.product} usableOnly>
                          {(c) => (
                            <>
                              <Cell label="f.locationId">{c.location}</Cell>
                              {m?.product.trackBatch && <Cell label="f.batchNo">{c.batch}</Cell>}
                              <Cell label={m?.product.trackSerial ? 'f.serials' : 'f.stockQuantity'} grow={m?.product.trackSerial ? 1.6 : 1}>
                                {c.quantity}
                              </Cell>
                            </>
                          )}
                        </PickFields>
                      </div>
                      <RemoveButton
                        onClick={() => {
                          remove(r.name);
                          last.current = null;
                        }}
                      />
                    </div>
                  );
                })}
                <Button icon={<PlusOutlined />} onClick={() => add({})} style={{ marginBottom: 18 }}>
                  {t('stock.addLine')}
                </Button>
              </>
            )}
          </Form.List>
        </section>
      </Form>
    </PostDrawer>
  );
}

/** 退料:只能退这张生产单领走的批次和序列号。不退的留空 */
export function ReturnForm({ doc, onClose }: { doc: Row; onClose: () => void }) {
  const { t, locale } = useI18n();
  const [form] = Form.useForm();
  const [id] = useState(newId);
  const { submit, busy, failure, clearErrors } = useSubmit(form);
  const lots = useQuery({ queryKey: ['production', 'issued', doc.id], queryFn: () => api<Row[]>('GET', `/production/orders/${doc.id}/issued`), staleTime: 0 }).data;
  const lines: Row[] = Form.useWatch('lines', { form, preserve: true }) ?? [];
  useEffect(() => {
    if (lots) form.setFieldValue('lines', lots.map((l) => ({ materialId: l.materialId, batchNo: l.batchNo })));
  }, [lots, form]);
  return (
    <PostDrawer title={t('production.returnTitle', { name: doc.code })} okText={t('production.return')} busy={busy} onOk={() => form.submit()} onClose={onClose}>
      <FailureAlert code={failure} />
      <Form
        form={form}
        layout="vertical"
        initialValues={{ date: localToday(), lines: [] }}
        onValuesChange={clearErrors}
        onFinish={async () => {
          const v = form.getFieldsValue(true) as Row;
          const input = { ...v, id, lines: (v.lines ?? []).filter((l: Row) => l.quantity || l.serials?.length) };
          if (input.lines.length === 0) return form.setFields([{ name: ['lines', 0, 'quantity'], errors: [t('err.required')] }]);
          if (await submit(issueSchema, input, () => api('POST', `/production/orders/${doc.id}/return`, input))) onClose();
        }}
      >
        <section className="form-card">
          <GridRow gutter={16}>
            <Col xs={12} md={6}>
              <DateItem name="date" label="f.date" required />
            </Col>
            <Col xs={24} md={18}>
              <Form.Item name="remark" label={t('f.remark')}>
                <Input maxLength={500} />
              </Form.Item>
            </Col>
          </GridRow>
        </section>
        <section className="form-card">
          <h2>{t('bom.lines')}</h2>
          <p className="muted">{t('production.returnHint')}</p>
          <Form.List name="lines">
            {(rows, { remove }) =>
              rows.map((r, i) => {
                const line = lines[r.name];
                const lot = lots?.find((l) => l.materialId === line?.materialId && l.batchNo === line?.batchNo);
                const m: Row | undefined = doc.materials.find((x: Row) => x.id === line?.materialId);
                if (!lot || !m) return null;
                return (
                  <div className="stock-line" key={r.key}>
                    <span className="muted num index">{i + 1}</span>
                    <div className="cells">
                      <div className="cell fixed" style={{ flex: '2 1 240px' }}>
                        <TitleCell title={localName(locale, m)} sub={[m.productCode, lot.batchNo, `${t('production.issued')} ${grouped(lot.quantity)} ${m.unitCode}`].filter(Boolean).join(' · ')} />
                      </div>
                      <Cell label="f.locationId">
                        <InboundPlace path={['lines', r.name]} name={[r.name, 'locationId']} productId={m.productId} />
                      </Cell>
                      {m.product.trackSerial ? (
                        <Cell label="f.serials" grow={1.6}>
                          <Form.Item name={[r.name, 'serials']}>
                            <Select mode="multiple" aria-label={t('f.serials')} placeholder={t('stock.pickSerials')} maxTagCount={2} options={lot.serials.map((s: string) => ({ value: s, label: s }))} />
                          </Form.Item>
                        </Cell>
                      ) : (
                        <Cell label="f.stockQuantity">
                          <Form.Item name={[r.name, 'quantity']}>
                            <InputNumber aria-label={t('f.stockQuantity')} stringMode controls={false} placeholder="0" suffix={<span className="muted">{m.unitCode}</span>} />
                          </Form.Item>
                        </Cell>
                      )}
                    </div>
                    <RemoveButton onClick={() => remove(r.name)} />
                  </div>
                );
              })
            }
          </Form.List>
          {lots?.length === 0 && <p className="muted">{t('production.nothingIssued')}</p>}
        </section>
      </Form>
    </PostDrawer>
  );
}

/** 完工入库 */
export function FinishForm({ doc, onClose }: { doc: Row; onClose: () => void }) {
  const { t, locale } = useI18n();
  const [form] = Form.useForm();
  const [id] = useState(newId);
  const { submit, busy, failure, clearErrors } = useSubmit(form);
  const p = doc.product;
  const lines: Row[] = Form.useWatch('lines', { form, preserve: true }) ?? [];
  const notIssued = doc.materials.filter((m: Row) => m.issued === '0');
  return (
    <PostDrawer title={t('production.finishTitle', { name: `${doc.code} ${localName(locale, doc)}` })} okText={t('production.finish')} busy={busy} onOk={() => form.submit()} onClose={onClose}>
      <FailureAlert code={failure} />
      <Form
        form={form}
        layout="vertical"
        initialValues={{ date: localToday(), inspect: false, lines: [{ quantity: p.trackSerial || doc.finishable === '0' ? undefined : doc.finishable, batchNo: p.trackBatch ? doc.code : undefined }] }}
        onValuesChange={clearErrors}
        onFinish={async (v: Row) => {
          const input = { ...v, id, lines: v.lines ?? [] };
          if (await submit(finishSchema, input, () => api('POST', `/production/orders/${doc.id}/finish`, input))) onClose();
        }}
      >
        <section className="form-card">
          <GridRow gutter={16}>
            <Col xs={12} md={6}>
              <DateItem name="date" label="f.date" required />
            </Col>
            <Col xs={24} md={18}>
              <Form.Item name="remark" label={t('f.remark')}>
                <Input maxLength={500} />
              </Form.Item>
            </Col>
            {p.trackBatch && (
              <Col span={24}>
                <Form.Item name="inspect" valuePropName="checked">
                  <Checkbox>{t('receiving.inspect')}</Checkbox>
                </Form.Item>
              </Col>
            )}
          </GridRow>
        </section>
        <section className="form-card">
          <h2>{t('production.finish')}</h2>
          <p className="muted">
            {t('production.finishableN', { n: `${grouped(doc.finishable)} ${doc.unitCode}` })}
            {notIssued.length > 0 && <span className="qty-out">{` ${t('production.notIssued', { names: notIssued.map((m: Row) => localName(locale, m)).join(t('ui.comma')) })}`}</span>}
          </p>
          <Form.List name="lines">
            {(rows, { add, remove }) => (
              <>
                {rows.map((r, i) => (
                  <div className="stock-line" key={r.key}>
                    <span className="muted num index">{i + 1}</span>
                    <div className="cells">
                      <Cell label="f.locationId">
                        <InboundPlace path={['lines', r.name]} name={[r.name, 'locationId']} productId={p.id} />
                      </Cell>
                      {p.trackBatch && (
                        <Cell label="f.batchNo">
                          <Form.Item name={[r.name, 'batchNo']}>
                            <Input aria-label={t('f.batchNo')} />
                          </Form.Item>
                        </Cell>
                      )}
                      {p.trackSerial ? (
                        <Cell label="f.serials" grow={2}>
                          <Form.Item name={[r.name, 'serials']} extra={lines[r.name]?.serials?.length ? shortSerials(lines[r.name]!.serials).join(', ') : undefined}>
                            <SerialInput aria-label={t('f.serials')} />
                          </Form.Item>
                        </Cell>
                      ) : (
                        <Cell label="f.stockQuantity">
                          <Form.Item name={[r.name, 'quantity']}>
                            <InputNumber aria-label={t('f.stockQuantity')} stringMode controls={false} suffix={<span className="muted">{doc.unitCode}</span>} />
                          </Form.Item>
                        </Cell>
                      )}
                    </div>
                    {rows.length > 1 && <RemoveButton onClick={() => remove(r.name)} />}
                  </div>
                ))}
                <Button icon={<PlusOutlined />} onClick={() => add({})} style={{ marginBottom: 18 }}>
                  {t('receiving.split')}
                </Button>
              </>
            )}
          </Form.List>
        </section>
      </Form>
    </PostDrawer>
  );
}
