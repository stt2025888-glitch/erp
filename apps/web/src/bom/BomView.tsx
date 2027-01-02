import { Fragment } from 'react';
import { ArrowRightOutlined } from '@ant-design/icons';
import { Table } from 'antd';
import type { Row } from '../api';
import { localName, useI18n } from '../i18n';
import { grouped, Info, ProductMark, TitleCell } from '../ui';

/** 已生效、历史和作废的 BOM 只能看,所以排成资料卡,不用表单 */
export function BomView({ bom }: { bom: Row }) {
  const { t, locale } = useI18n();
  const operations: Row[] = bom.operations;
  const label = (id: string | null) => {
    const i = operations.findIndex((o) => o.id === id);
    return i < 0 ? '' : `${i + 1}. ${operations[i]!.name}`;
  };
  return (
    <>
      <section className="form-card">
        <h2>{t('sec.basic')}</h2>
        <dl className="infos">
          <Info label={t('f.product')}>{localName(locale, bom.product)}</Info>
          <Info label={t('f.spec')}>{bom.product.spec}</Info>
          <Info label={t('f.outputQty')}>
            <span className="num">{`${grouped(bom.outputQty)} ${bom.unitCode}`}</span>
          </Info>
          <Info label={t('f.remark')} wide>
            {bom.remark}
          </Info>
        </dl>
      </section>
      <section className="form-card">
        <h2>{t('bom.lines')}</h2>
        <Table<Row>
          size="small"
          rowKey="id"
          className="read-table"
          pagination={false}
          dataSource={bom.lines}
          scroll={{ x: 'max-content' }}
          columns={[
            {
              title: t('f.component'),
              render: (_, l) => (
                <TitleCell
                  mark={<ProductMark type={l.product.type} imageId={l.product.imageId} />}
                  title={localName(locale, l.product)}
                  sub={[l.product.code, l.product.spec].filter(Boolean).join(' · ')}
                />
              ),
            },
            {
              title: t('f.quantity'),
              width: 150,
              align: 'right',
              render: (_, l) => (
                <span className="num">
                  <b>{grouped(l.quantity)}</b> {l.product.unitCode}
                </span>
              ),
            },
            {
              title: t('f.scrapPercent'),
              width: 120,
              align: 'right',
              render: (_, l) => <span className={l.scrapPercent === '0' ? 'num muted' : 'num'}>{l.scrapPercent}</span>,
            },
            { title: t('f.operationId'), width: 170, render: (_, l) => label(l.operationId) },
            ...(bom.lines.some((l: Row) => l.remark) ? [{ title: t('f.remark'), dataIndex: 'remark' }] : []),
          ]}
        />
      </section>
      {operations.length > 0 && (
        <section className="form-card">
          <h2>{t('bom.operations')}</h2>
          <div className="flow">
            {operations.map((o, i) => (
              <Fragment key={o.id}>
                {i > 0 && <ArrowRightOutlined className="flow-arrow" />}
                <div className={`flow-step${o.type === 'OUTSOURCED' ? ' out' : ''}`}>
                  <span className="flow-no">{i + 1}</span>
                  <span>
                    <b>{o.name}</b>
                    <small>
                      {t(o.type === 'OUTSOURCED' ? 'operation.OUTSOURCED' : 'operation.INHOUSE')}
                      {o.supplier && ` · ${o.supplier.name}`}
                    </small>
                    {o.remark && <small>{o.remark}</small>}
                  </span>
                </div>
              </Fragment>
            ))}
          </div>
        </section>
      )}
    </>
  );
}
