import { Checkbox, Col, Form, Input, InputNumber, Radio, Row as GridRow, Spin, Table } from 'antd';
import { useQuery } from '@tanstack/react-query';
import { fromInteger, multiply, toInteger } from '@erp/shared';
import { api, newId, type Row } from '../api';
import { localName, useI18n } from '../i18n';
import { DateItem } from '../sales/common';
import { TotalsBox } from '../sales/SalesView';
import { grouped, TitleCell } from '../ui';
import { ShippedSelect } from './common';

const isNumber = (v: unknown): v is string => typeof v === 'string' && /^\d{1,14}(\.\d{1,4})?$/.test(v);

/** 先选已出货的发货单,再勾选有问题的货 */
export function ReturnForm({ doc, onChanged }: { doc?: Row; onChanged: () => void }) {
  const { t } = useI18n();
  const form = Form.useFormInstance();
  const shipmentId: string | undefined = Form.useWatch('shipmentId');
  const goodsBack: boolean | undefined = Form.useWatch('goodsBack');
  const replace: boolean | undefined = Form.useWatch('replace');
  return (
    <>
      <section className="form-card">
        <h2>{t('sec.basic')}</h2>
        <GridRow gutter={16}>
          <Col xs={24} md={16}>
            <Form.Item name="shipmentId" label={t('f.shipmentId')} required extra={doc ? undefined : t('return.shipmentHint')}>
              <ShippedSelect disabled={Boolean(doc)} onPick={() => form.setFieldValue('lines', [])} />
            </Form.Item>
          </Col>
          <Col xs={24} md={8}>
            <DateItem name="date" label="f.returnDate" required />
          </Col>
          <Col xs={24} md={12}>
            <Form.Item name="goodsBack" label={t('return.goods')}>
              <Radio.Group
                optionType="button"
                options={[
                  { value: true, label: t('return.goodsBack') },
                  { value: false, label: t('return.goodsKept') },
                ]}
              />
            </Form.Item>
          </Col>
          <Col xs={24} md={12}>
            <Form.Item name="replace" label={t('return.how')} extra={t(replace ? 'return.replaceHint' : 'return.creditHint')}>
              <Radio.Group
                optionType="button"
                options={[
                  { value: false, label: t('return.money') },
                  { value: true, label: t('return.replace') },
                ]}
              />
            </Form.Item>
          </Col>
          <Col xs={24} md={12}>
            <Form.Item name="reason" label={t('f.reason')} required>
              <Input.TextArea autoSize={{ minRows: 2, maxRows: 6 }} maxLength={500} />
            </Form.Item>
          </Col>
          <Col xs={24} md={12}>
            <Form.Item name="remark" label={t('f.creditRemark')}>
              <Input.TextArea autoSize={{ minRows: 2, maxRows: 6 }} maxLength={1000} />
            </Form.Item>
          </Col>
        </GridRow>
      </section>
      <section className="form-card">
        <h2>{t('return.lines')}</h2>
        {shipmentId ? (
          <Lines shipmentId={shipmentId} except={doc?.id} goodsBack={goodsBack !== false} replace={replace === true} onChanged={onChanged} />
        ) : (
          <p className="muted">{t('return.pickShipment')}</p>
        )}
      </section>
    </>
  );
}

function Lines({ shipmentId, except, goodsBack, replace, onChanged }: { shipmentId: string; except?: string; goodsBack: boolean; replace: boolean; onChanged: () => void }) {
  const { t, locale } = useI18n();
  const form = Form.useFormInstance();
  const lines: Row[] = Form.useWatch('lines', { form, preserve: true }) ?? [];
  const shipment = useQuery({
    queryKey: ['customer-returns', 'lines', shipmentId, except],
    queryFn: () => api('GET', `/customer-returns/options/shipments/${shipmentId}${except ? `?except=${except}` : ''}`),
    refetchOnWindowFocus: false,
  }).data;
  if (!shipment) return <Spin />;
  const digits: number = shipment.currencyDecimals;
  const at = (r: Row) => lines.findIndex((l) => l.shipmentLineId === r.id);
  const worth = (r: Row, quantity: unknown) => (isNumber(quantity) ? multiply(quantity, r.unitPrice, digits) : '0');
  const left = (r: Row) => fromInteger(toInteger(r.quantity, 4) - toInteger(r.returned, 4), 4);
  const toggle = (r: Row, on: boolean) => {
    const quantity = left(r);
    form.setFieldValue(
      'lines',
      on ? [...lines, { id: newId(), shipmentLineId: r.id, quantity, credit: goodsBack ? worth(r, quantity) : undefined }] : lines.filter((l) => l.shipmentLineId !== r.id),
    );
    onChanged();
  };
  const total = shipment.lines.reduce((s: bigint, r: Row) => {
    const l = lines[at(r)];
    const credit = !l ? '0' : replace ? worth(r, l.quantity) : isNumber(l.credit) ? l.credit : '0';
    return s + toInteger(credit, 4);
  }, 0n);
  return (
    <>
      <Table<Row>
        className="edit-table"
        size="small"
        rowKey="id"
        pagination={false}
        dataSource={shipment.lines}
        scroll={{ x: 800 }}
        columns={[
          {
            title: '',
            width: 40,
            render: (_, r) => (
              <span className="cell-text">
                <Checkbox aria-label={`${r.orderCode} ${r.productCode}`} checked={at(r) >= 0} onChange={(e) => toggle(r, e.target.checked)} />
              </span>
            ),
          },
          { title: t('f.product'), render: (_, r) => <TitleCell title={localName(locale, r)} sub={[r.productCode, r.orderCode].join(' · ')} /> },
          {
            title: t('shipping.status.SHIPPED'),
            width: 150,
            align: 'right',
            render: (_, r) => (
              <span className="num nowrap">
                {grouped(r.quantity)} <span className="muted">{r.unitCode}</span>
                {r.returned !== '0' && <small className="muted block">{t('return.already', { n: grouped(r.returned) })}</small>}
              </span>
            ),
          },
          { title: t('f.unitPrice'), width: 110, align: 'right', render: (_, r) => <span className="num">{grouped(r.unitPrice)}</span> },
          {
            title: t('return.quantity'),
            width: 130,
            render: (_, r) =>
              at(r) >= 0 && (
                <Form.Item name={['lines', at(r), 'quantity']}>
                  <InputNumber
                    aria-label={t('return.quantity')}
                    stringMode
                    controls={false}
                    onChange={(v) => {
                      // 货退回来的,默认按原价全扣,可以再改
                      if (goodsBack && isNumber(v)) form.setFieldValue(['lines', at(r), 'credit'], worth(r, v));
                    }}
                  />
                </Form.Item>
              ),
          },
          {
            title: `${t('f.credit')} (${shipment.currencyCode})`,
            width: 150,
            render: (_, r) =>
              at(r) >= 0 &&
              (replace ? (
                <span className="num cell-text">{grouped(worth(r, lines[at(r)]!.quantity))}</span>
              ) : (
                <Form.Item name={['lines', at(r), 'credit']}>
                  <InputNumber aria-label={t('f.credit')} stringMode controls={false} />
                </Form.Item>
              )),
          },
        ]}
      />
      <TotalsBox rows={[]} total={<span className="num">{`${grouped(fromInteger(total, 4))} ${shipment.currencyCode}`}</span>} />
    </>
  );
}
