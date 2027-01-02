import { useEffect, useRef, useState } from 'react';
import { DeleteOutlined, PlusOutlined } from '@ant-design/icons';
import { App, Button, Col, Drawer, Form, Input, InputNumber, Row as GridRow, Table } from 'antd';
import { stockDocumentSchema, type ManualStockKind } from '@erp/shared';
import { api, newId, useCan, useMe, type Row } from '../api';
import { FailureAlert, useSubmit } from '../forms';
import { localName, useI18n, type Key } from '../i18n';
import { DateItem, localToday } from '../sales/common';
import { TitleCell } from '../ui';
import { BatchStatusTag, groupBalances, LocationSelect, Quantity, SerialInput, StockProductSelect, useBalances, type StockProduct } from './common';
import { PickFields } from './Pick';
import { addInto, moveTo, plusOne, ScanBar, useStockOf, type Hit } from './Scan';

export type FormKind = Exclude<ManualStockKind, 'REVALUE'>;

/** 手工单据:入库、出库、移仓、盘点。保存就过账 */
export function DocumentForm({ kind, onDone, onClose }: { kind: FormKind; onDone: (id: string) => void; onClose: () => void }) {
  const { t } = useI18n();
  const { modal } = App.useApp();
  const [form] = Form.useForm();
  const [id] = useState(newId);
  const [dirty, setDirty] = useState(false);
  const [known, setKnown] = useState<Record<string, StockProduct>>({});
  const { submit, busy, failure, clearErrors } = useSubmit(form);
  const close = () =>
    dirty
      ? modal.confirm({
          title: t('ui.unsavedTitle'),
          content: t('ui.unsavedText'),
          okText: t('act.discard'),
          cancelText: t('act.continue'),
          okButtonProps: { danger: true },
          onOk: onClose,
        })
      : onClose();

  const save = async (values: Row) => {
    let input: Row = { ...values, id, kind };
    if (kind === 'COUNT') input = { ...input, lines: countLines(form.getFieldValue('lines') ?? []) };
    if (await submit(stockDocumentSchema, input, () => api('POST', '/stock/documents', input))) onDone(id);
  };
  return (
    <Drawer
      open
      size={1120}
      className="record-drawer"
      onClose={close}
      mask={{ closable: !dirty }}
      title={t(`stock.new${kind}`)}
      footer={
        <div className="drawer-foot">
          <div className="first muted">{t('stock.postHint')}</div>
          <Button onClick={close}>{t('act.cancel')}</Button>
          <Button type="primary" loading={busy} onClick={() => form.submit()}>
            {t('stock.post')}
          </Button>
        </div>
      }
    >
      <FailureAlert code={failure} />
      <Form
        form={form}
        layout="vertical"
        initialValues={{ date: localToday(), lines: kind === 'COUNT' ? [] : [{}] }}
        onFinish={save}
        onValuesChange={(changed: Row) => {
          setDirty(true);
          clearErrors(changed);
        }}
      >
        <section className="form-card">
          <GridRow gutter={16}>
            <Col xs={12} md={6}>
              <DateItem name="date" label="f.date" required />
            </Col>
            {kind === 'COUNT' && (
              <Col xs={12} md={6}>
                <Form.Item name="place" label={t('stock.countPlace')} required>
                  <LocationSelect />
                </Form.Item>
              </Col>
            )}
            <Col xs={24} md={kind === 'COUNT' ? 12 : 18}>
              <Form.Item name="remark" label={t('f.stockRemark')} required>
                <Input maxLength={500} />
              </Form.Item>
            </Col>
          </GridRow>
        </section>
        <section className="form-card">
          <h2>{t('stock.lines')}</h2>
          {kind === 'COUNT' ? (
            <CountLines known={known} onKnown={(p) => setKnown((k) => ({ ...k, [p.id]: p }))} />
          ) : (
            <Lines kind={kind} known={known} onKnown={(p) => setKnown((k) => ({ ...k, [p.id]: p }))} />
          )}
        </section>
      </Form>
    </Drawer>
  );
}

function Lines({ kind, known, onKnown }: { kind: 'IN' | 'OUT' | 'TRANSFER'; known: Record<string, StockProduct>; onKnown: (p: StockProduct) => void }) {
  const { t } = useI18n();
  const form = Form.useFormInstance();
  const base = useMe().data!.company.baseCurrencyCode;
  const showCost = useCan()('stock.cost') && kind === 'IN';
  const lines: Row[] = Form.useWatch('lines') ?? [];
  const productOf = (index: number) => known[lines[index]?.productId];
  const stockOf = useStockOf();
  const last = useRef<number | null>(null);
  const scan = async (hit: Hit) => {
    const rows: Row[] = form.getFieldValue('lines') ?? [];
    if (hit.kind === 'LOCATION') {
      // 仓位算给刚扫的那一行
      const at = last.current ?? rows.length - 1;
      if (!rows[at]?.productId) return 'scanProductFirst';
      const key = kind === 'TRANSFER' ? 'toLocationId' : 'locationId';
      const moved = kind === 'OUT' ? moveTo(rows[at], await stockOf(rows[at].productId), hit.location.id) : { ...rows[at], [key]: hit.location.id };
      if (!moved) return 'scanNoStock';
      form.setFieldValue(['lines', at], moved);
      return null;
    }
    const result = addInto(rows, hit, kind === 'IN' ? null : await stockOf(hit.product.id));
    if ('error' in result) return result.error;
    onKnown(hit.product);
    form.setFieldValue('lines', result.rows);
    last.current = result.at;
    return null;
  };
  /** 换产品时清掉旧的仓位、批次和数量 */
  const pick = (index: number, p: StockProduct) => {
    onKnown(p);
    const { productId: _, ...rest } = form.getFieldValue(['lines', index]) ?? {};
    form.setFieldValue(['lines', index], {
      ...rest,
      productId: p.id,
      batchNo: undefined,
      serials: undefined,
      quantity: undefined,
      ...(kind !== 'IN' && { locationId: undefined }),
    });
  };
  const productCell = (index: number) => (
    <Form.Item name={[index, 'productId']}>
      <StockProductSelect aria-label={t('f.product')} known={known} onPick={(p) => pick(index, p)} />
    </Form.Item>
  );
  return (
    <Form.List name="lines">
      {(rows, { add, remove }, { errors }) => (
        <>
          <ScanBar onScan={scan} hint={t('scan.addHint')} />
          <div className="stock-lines">
            {rows.map((r, i) => {
              const p = productOf(r.name);
              const cell = (label: Key | string, node: React.ReactNode, grow = 1) => (
                <div className="cell" style={{ flex: `${grow} 1 ${grow * 130}px` }}>
                  <label>{label.includes('.') ? t(label as Key) : label}</label>
                  {node}
                </div>
              );
              return (
                <div className="stock-line" key={r.key}>
                  <span className="muted num index">{i + 1}</span>
                  <div className="cells">
                    {kind === 'IN' ? (
                      <>
                        {cell('f.product', productCell(r.name), 2)}
                        {cell(
                          'f.locationId',
                          <InboundPlace path={['lines', r.name]} name={[r.name, 'locationId']} productId={p?.id} />,
                        )}
                        {p?.trackBatch && cell('f.batchNo', <Form.Item name={[r.name, 'batchNo']}><Input aria-label={t('f.batchNo')} /></Form.Item>)}
                        {p?.trackSerial
                          ? cell('f.serials', <Form.Item name={[r.name, 'serials']}><SerialInput key={p.id} aria-label={t('f.serials')} /></Form.Item>, 1.6)
                          : cell(
                              'f.stockQuantity',
                              <Form.Item name={[r.name, 'quantity']}>
                                <InputNumber aria-label={t('f.stockQuantity')} stringMode controls={false} suffix={<span className="muted">{p?.unitCode}</span>} />
                              </Form.Item>,
                            )}
                        {showCost &&
                          cell(
                            `${t('f.stockUnitCost')} (${base})`,
                            <Form.Item name={[r.name, 'unitCost']}>
                              <InputNumber aria-label={t('f.stockUnitCost')} stringMode controls={false} />
                            </Form.Item>,
                          )}
                      </>
                    ) : (
                      <>
                        {cell('f.product', productCell(r.name), 2)}
                        <PickFields key={p?.id} path={['lines', r.name]} name={r.name} product={p}>
                          {(c) => (
                            <>
                              {cell('f.locationId', c.location)}
                              {p?.trackBatch && cell('f.batchNo', c.batch)}
                              {cell(p?.trackSerial ? 'f.serials' : 'f.stockQuantity', c.quantity, p?.trackSerial ? 1.6 : 1)}
                            </>
                          )}
                        </PickFields>
                        {kind === 'TRANSFER' &&
                          cell(
                            'f.toLocationId',
                            <Form.Item name={[r.name, 'toLocationId']}>
                              <LocationSelect aria-label={t('f.toLocationId')} />
                            </Form.Item>,
                          )}
                      </>
                    )}
                    {cell('f.remark', <Form.Item name={[r.name, 'remark']}><Input aria-label={t('f.remark')} /></Form.Item>)}
                  </div>
                  <Button type="text" icon={<DeleteOutlined />} aria-label={t('act.remove')} title={t('act.remove')} onClick={() => {
                    remove(r.name);
                    last.current = null;
                  }} />
                </div>
              );
            })}
          </div>
          <Form.ErrorList errors={errors} />
          <Button icon={<PlusOutlined />} onClick={() => add({})} style={{ marginBottom: 18 }}>
            {t('stock.addLine')}
          </Button>
        </>
      )}
    </Form.List>
  );
}

/** 入库放哪里:默认选已经放着这种产品的仓位 */
export function InboundPlace({
  path,
  name,
  productId,
}: {
  path: (string | number)[];
  name: (string | number)[];
  productId?: string;
}) {
  const { t } = useI18n();
  const form = Form.useFormInstance();
  const found = useBalances(productId ? { productId, place: 'own' } : null).data;
  const usual = found?.[0]?.locationId;
  useEffect(() => {
    if (usual && !form.getFieldValue([...path, 'locationId'])) form.setFieldValue([...path, 'locationId'], usual);
  }, [usual]);
  return (
    <Form.Item name={name}>
      <LocationSelect aria-label={t('f.locationId')} />
    </Form.Item>
  );
}

/** 盘点表里的一行换成接口要的明细。管序列号的,每个序列号一行 */
function countLines(rows: Row[]) {
  return rows.flatMap((r) => {
    const line = { productId: r.productId, locationId: r.locationId, batchNo: r.batchNo ?? '', remark: r.remark };
    if (!r.trackSerial) return [{ ...line, quantity: r.quantity, expected: r.expected }];
    const [before, now]: [string[], string[]] = [r.before ?? [], r.serials ?? []];
    return [...new Set([...before, ...now])]
      .filter((s) => before.includes(s) !== now.includes(s))
      .map((s) => ({ ...line, serials: [s], quantity: now.includes(s) ? '1' : '0', expected: before.includes(s) ? '1' : '0' }));
  });
}

function CountLines({ known, onKnown }: { known: Record<string, StockProduct>; onKnown: (p: StockProduct) => void }) {
  const { t, locale } = useI18n();
  const form = Form.useFormInstance();
  const place: string | undefined = Form.useWatch('place');
  // 产品、系统数量等没有对应的输入框,要加 preserve 才读得到
  const lines: Row[] = Form.useWatch('lines', { form, preserve: true }) ?? [];
  const balances = useBalances(place ? { locationId: place } : null).data;
  const [loaded, setLoaded] = useState('');
  // 这次盘点扫过的行:第一次扫从 1 开始数,后面每扫一次加 1
  const counted = useRef(new Set<string>());
  useEffect(() => {
    if (!balances || !place || loaded === place) return;
    setLoaded(place);
    counted.current.clear();
    form.setFieldValue(
      'lines',
      groupBalances(balances).map((b) => {
        onKnown(b.product);
        return {
          productId: b.productId,
          locationId: place,
          batchNo: b.batchNo,
          status: b.status,
          trackSerial: b.product.trackSerial,
          quantity: b.quantity,
          expected: b.quantity,
          serials: b.serials,
          before: b.serials,
        };
      }),
    );
  }, [balances, place, loaded]);
  const different = (l?: Row) =>
    l && (l.trackSerial ? countLines([l]).length > 0 : l.quantity !== undefined && Number(l.quantity) !== Number(l.expected));
  const scan = (hit: Hit) => {
    if (hit.kind === 'LOCATION') {
      if (place && place !== hit.location.id && lines.some(different)) return 'scanSaveFirst';
      form.setFieldValue('place', hit.location.id);
      return null;
    }
    if (!place) return 'scanPlaceFirst';
    const { product: p, batchNo, serialNo } = hit;
    if (p.trackSerial && !serialNo) return 'scanNeedSerial';
    const rows: Row[] = form.getFieldValue('lines') ?? [];
    const mine = rows.flatMap((r, i) => (r?.productId === p.id && (serialNo ? (r.serials ?? []).concat(r.before ?? []).includes(serialNo) || !p.trackBatch || r.batchNo === batchNo : !batchNo || r.batchNo === batchNo) ? [i] : []));
    if (mine.length > 1) return 'scanNeedBatch';
    onKnown(p);
    const at = mine[0] ?? rows.length;
    const row: Row = rows[at] ?? { found: true, locationId: place, expected: '0', before: [], productId: p.id, batchNo: batchNo || undefined, trackSerial: p.trackSerial };
    const key = `${p.id}|${row.batchNo ?? ''}`;
    const first = !counted.current.has(key);
    const before: string[] = first ? [] : (row.serials ?? []);
    if (serialNo && before.includes(serialNo)) return 'scanTwice';
    counted.current.add(key);
    const next = serialNo ? { ...row, serials: [...before, serialNo] } : { ...row, quantity: plusOne(first ? null : row.quantity) };
    form.setFieldValue('lines', rows.length > at ? rows.map((r, i) => (i === at ? next : r)) : [...rows, next]);
    return null;
  };
  const table = (
    <Form.List name="lines">
      {(rows, { add, remove }, { errors }) => (
        <>
          <p className="muted">
            {t('stock.countFill')} · {t('stock.differences', { n: lines.filter(different).length })}
          </p>
          <Table
            className="edit-table"
            size="small"
            rowKey="key"
            pagination={false}
            dataSource={rows}
            locale={{ emptyText: t('stock.noBalances') }}
            rowClassName={(r) => (different(lines[r.name]) ? 'row-changed' : '')}
            columns={[
              {
                title: t('f.product'),
                render: (_, r) => {
                  const line = lines[r.name];
                  const p = known[line?.productId];
                  return line?.found ? (
                    <Form.Item name={[r.name, 'productId']}>
                      <StockProductSelect
                        aria-label={t('f.product')}
                        known={known}
                        onPick={(x) => {
                          onKnown(x);
                          form.setFieldValue(['lines', r.name, 'trackSerial'], x.trackSerial);
                        }}
                      />
                    </Form.Item>
                  ) : (
                    p && (
                      <span className="cell-text">
                        <TitleCell title={localName(locale, p)} sub={[p.code, p.spec].filter(Boolean).join(' · ')} />
                      </span>
                    )
                  );
                },
              },
              {
                title: t('f.batchNo'),
                width: 170,
                render: (_, r) => {
                  const line = lines[r.name];
                  if (line?.found)
                    return known[line.productId]?.trackBatch ? (
                      <Form.Item name={[r.name, 'batchNo']}>
                        <Input aria-label={t('f.batchNo')} />
                      </Form.Item>
                    ) : null;
                  return (
                    <span className="cell-text">
                      {line?.batchNo} {line?.status && line.status !== 'PASSED' && <BatchStatusTag status={line.status} />}
                    </span>
                  );
                },
              },
              {
                title: t('stock.system'),
                width: 110,
                align: 'right',
                render: (_, r) => (
                  <span className="cell-text">
                    <Quantity value={lines[r.name]?.expected ?? '0'} unit={known[lines[r.name]?.productId]?.unitCode} />
                  </span>
                ),
              },
              {
                title: t('stock.counted'),
                width: 240,
                render: (_, r) =>
                  lines[r.name]?.trackSerial ? (
                    <Form.Item name={[r.name, 'serials']}>
                      <SerialInput key={lines[r.name]?.productId} aria-label={t('f.serials')} />
                    </Form.Item>
                  ) : (
                    <Form.Item name={[r.name, 'quantity']}>
                      <InputNumber aria-label={t('stock.counted')} stringMode controls={false} />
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
                render: (_, r) =>
                  lines[r.name]?.found && (
                    <Button type="text" icon={<DeleteOutlined />} aria-label={t('act.remove')} title={t('act.remove')} onClick={() => remove(r.name)} />
                  ),
              },
            ]}
          />
          <Form.ErrorList errors={errors} />
          <Button
            icon={<PlusOutlined />}
            onClick={() => add({ found: true, locationId: place, expected: '0', before: [] })}
            style={{ margin: '12px 0 18px' }}
          >
            {t('stock.countFound')}
          </Button>
        </>
      )}
    </Form.List>
  );
  return (
    <>
      <ScanBar onScan={scan} hint={t('scan.countHint')} />
      {place ? table : <p className="muted">{t('stock.countPick')}</p>}
    </>
  );
}
