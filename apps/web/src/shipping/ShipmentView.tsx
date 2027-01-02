import { useState } from 'react';
import { EditOutlined } from '@ant-design/icons';
import { Button, Col, Form, Input, Modal, Row as GridRow, Table } from 'antd';
import { fromInteger, logisticsSchema, toInteger } from '@erp/shared';
import { api, type Row } from '../api';
import { FailureAlert, useSubmit } from '../forms';
import { localName, useI18n, type Key } from '../i18n';
import { DateItem } from '../sales/common';
import { TotalsBox } from '../sales/SalesView';
import { Quantity } from '../stock/common';
import { grouped, Info, TitleCell } from '../ui';

/** 逐行相加。空的不算 */
export const sumOf = (lines: Row[], field: string, scale: number) =>
  fromInteger(lines.reduce((s, l) => s + (l[field] === null ? 0n : toInteger(String(l[field]), scale)), 0n), scale);

/** 只看不改的发货单内容 */
export function ShipmentView({ doc }: { doc: Row }) {
  const { t, locale } = useI18n();
  const money = (v: string) => <span className="num">{`${grouped(v)} ${doc.currencyCode}`}</span>;
  const measure = (field: string, scale: number, unit: string) => {
    const total = sumOf(doc.lines, field, scale);
    return total === '0' ? '' : `${grouped(total)} ${unit}`.trim();
  };
  return (
    <>
      <section className="form-card">
        <h2>{t('sec.basic')}</h2>
        <dl className="infos">
          <Info label={t('f.customer')}>{`${doc.customerCode} ${doc.customerName}`}</Info>
          <Info label={t('f.shipDate')}>{doc.date}</Info>
          <Info label={t('f.shippedOn')}>{doc.shippedOn}</Info>
          <Info label={t('f.tradeTerm')}>{doc.tradeTerm}</Info>
          <Info label={t('f.loadingPortId')}>{doc.loadingPort}</Info>
          <Info label={t('f.destinationPortId')}>{doc.destinationPort}</Info>
          <Info label={t('f.paymentTermId')}>{doc.paymentTerm && localName(locale, doc.paymentTerm)}</Info>
          <Info label={t('f.cartons')}>{measure('cartons', 0, '')}</Info>
          <Info label={t('f.grossWeight')}>{measure('grossWeight', 4, 'kg')}</Info>
          <Info label={t('f.volume')}>{measure('volume', 6, 'm³')}</Info>
          <Info label={t('f.shipTo')} wide>
            {doc.shipTo}
          </Info>
          <Info label={t('f.notifyParty')} wide>
            {doc.notifyParty}
          </Info>
          <Info label={t('f.marks')} wide>
            {doc.marks}
          </Info>
        </dl>
      </section>
      <section className="form-card">
        <h2>{t('sales.lines')}</h2>
        <Table<Row>
          size="small"
          rowKey="id"
          className="read-table"
          pagination={false}
          dataSource={doc.lines}
          scroll={{ x: 'max-content' }}
          columns={[
            { title: '', width: 40, render: (_, __, i) => <span className="muted num">{i + 1}</span> },
            { title: t('f.orderCode'), dataIndex: 'orderCode', width: 130 },
            { title: t('f.product'), render: (_, l) => <TitleCell title={localName(locale, l)} sub={[l.productCode, l.spec, l.remark].filter(Boolean).join(' · ')} /> },
            { title: t('shipping.quantity'), align: 'right', render: (_, l) => <Quantity value={l.quantity} unit={l.unitCode} strong /> },
            { title: t('f.cartons'), align: 'right', render: (_, l) => l.cartons !== null && <span className="num">{grouped(String(l.cartons))}</span> },
            { title: t('f.grossWeight'), align: 'right', render: (_, l) => l.grossWeight !== null && <span className="num">{grouped(l.grossWeight)}</span> },
            { title: t('f.volume'), align: 'right', render: (_, l) => l.volume !== null && <span className="num">{grouped(l.volume)}</span> },
            { title: t('f.unitPrice'), align: 'right', render: (_, l) => <span className="num">{grouped(l.unitPrice)}</span> },
            { title: t('f.amount'), align: 'right', render: (_, l) => <b className="num">{grouped(l.amount)}</b> },
          ]}
        />
        <TotalsBox
          rows={[
            [t('sales.goods'), money(doc.goodsAmount)],
            ...(doc.discount === '0' ? [] : ([[t('f.discount'), <>−{money(doc.discount)}</>]] as const)),
            ...doc.charges.map((c: Row) => [c.name, money(c.amount)] as const),
          ]}
          total={money(doc.total)}
          note={doc.currencyCode === doc.baseCurrencyCode ? undefined : `${t('sales.inBase')} ${grouped(doc.baseTotal)} ${doc.baseCurrencyCode} · ${t('shipping.rateNote')}`}
        />
      </section>
      {(doc.remark || doc.internalNote) && (
        <section className="form-card">
          <h2>{t('sales.notes')}</h2>
          <dl className="infos">
            <Info label={t('f.printRemark')} wide>
              {doc.remark}
            </Info>
            <Info label={t('f.internalNote')} wide>
              {doc.internalNote}
            </Info>
          </dl>
        </section>
      )}
    </>
  );
}

const TEXTS = ['forwarder', 'bookingNo', 'vessel', 'blNo', 'containerNo', 'sealNo', 'customsNo'] as const;
const DATES = ['etd', 'eta', 'docsReleasedOn'] as const;

/** 船务资料。出货后也能补 */
export function LogisticsCard({ doc, editable }: { doc: Row; editable: boolean }) {
  const { t } = useI18n();
  const [editing, setEditing] = useState(false);
  const empty = [...TEXTS, ...DATES].every((f) => !doc[f]);
  return (
    <section className="form-card">
      <h2 style={{ display: 'flex', justifyContent: 'space-between' }}>
        {t('shipping.logistics')}
        {editable && (
          <Button size="small" icon={<EditOutlined />} onClick={() => setEditing(true)}>
            {t('shipping.editLogistics')}
          </Button>
        )}
      </h2>
      {empty ? (
        <p className="muted">{t('shipping.noLogistics')}</p>
      ) : (
        <dl className="infos">
          {[...TEXTS, ...DATES].map((f) => (
            <Info key={f} label={t(`f.${f}` as Key)}>
              {doc[f]}
            </Info>
          ))}
        </dl>
      )}
      {editing && <LogisticsModal doc={doc} onClose={() => setEditing(false)} />}
    </section>
  );
}

function LogisticsModal({ doc, onClose }: { doc: Row; onClose: () => void }) {
  const { t } = useI18n();
  const [form] = Form.useForm();
  const [version] = useState(doc.version);
  const { submit, busy, failure, clearErrors } = useSubmit(form);
  return (
    <Modal
      open
      width={720}
      title={`${t('shipping.logistics')} ${doc.code}`}
      okText={t('act.save')}
      okButtonProps={{ loading: busy }}
      onOk={() => form.submit()}
      onCancel={onClose}
    >
      <FailureAlert code={failure} />
      <Form
        form={form}
        layout="vertical"
        initialValues={Object.fromEntries([...TEXTS, ...DATES].map((f) => [f, doc[f]]))}
        onValuesChange={clearErrors}
        onFinish={async (v: Row) => {
          if (await submit(logisticsSchema, v, () => api('PATCH', `/shipments/${doc.id}/logistics`, { ...v, version }))) onClose();
        }}
      >
        <GridRow gutter={16}>
          {TEXTS.map((f) => (
            <Col xs={24} md={12} key={f}>
              <Form.Item name={f} label={t(`f.${f}` as Key)}>
                <Input />
              </Form.Item>
            </Col>
          ))}
          {DATES.map((f) => (
            <Col xs={12} md={8} key={f}>
              <DateItem name={f} label={`f.${f}` as Key} disabled={f === 'docsReleasedOn' && doc.status !== 'SHIPPED'} />
            </Col>
          ))}
        </GridRow>
      </Form>
    </Modal>
  );
}
