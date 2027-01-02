import { useState } from 'react';
import { InputNumber, Modal, Result, Table } from 'antd';
import { keepPreviousData, useQuery } from '@tanstack/react-query';
import { Link } from 'react-router';
import { api, useCan, useMe, type Row } from '../api';
import { errorText, localName, useI18n } from '../i18n';
import { grouped, ProductMark, TitleCell } from '../ui';

interface Impact {
  cost: string;
  after: string;
  unitCode: string;
  items: Row[];
}

/** 一种料涨价,哪些成品的成本和利润率会跟着变。只是试算 */
export function ImpactModal({ row, onClose }: { row: Row; onClose: () => void }) {
  const { t, locale } = useI18n();
  const base = useMe().data!.company.baseCurrencyCode;
  const canOrder = useCan()('order.view');
  const [percent, setPercent] = useState('5');
  const impact = useQuery({
    queryKey: ['sales-costs', 'impact', row.id, percent],
    queryFn: () => api<Impact>('GET', `/sales-costs/${row.id}/impact?percent=${percent}`),
    placeholderData: keepPreviousData,
  });
  const d = impact.data;
  const change = (from: string | null, to: string | null, unit = '') =>
    from === null || to === null ? <span className="muted">–</span> : <span className="num nowrap">{`${grouped(from)}${unit} → `}<b>{`${grouped(to)}${unit}`}</b></span>;
  return (
    <Modal open width={860} title={t('impact.title', { name: `${row.code} ${localName(locale, row)}` })} footer={null} onCancel={onClose}>
      <label style={{ display: 'flex', alignItems: 'center', gap: 10, marginBottom: 12 }}>
        {t('impact.percent')}
        <InputNumber stringMode min="-100" max="999" precision={2} value={percent} aria-label={t('impact.percent')} style={{ width: 120 }} onChange={(v) => /^-?\d/.test(String(v)) && setPercent(String(v))} />
      </label>
      {d && <p className="muted">{t('impact.note', { from: `${grouped(d.cost)} ${base}`, to: `${grouped(d.after)} ${base}` })}</p>}
      {impact.error ? (
        <Result status="warning" title={errorText(t, impact.error.message)} />
      ) : (
        <Table<Row>
          rowKey="id"
          size="small"
          loading={impact.isPending}
          pagination={{ pageSize: 50, hideOnSinglePage: true }}
          scroll={{ x: 'max-content', y: 420 }}
          dataSource={d?.items}
          locale={{ emptyText: d ? t('impact.none') : ' ' }}
          columns={[
            { title: t('f.product'), render: (_, r) => <TitleCell mark={<ProductMark type={r.type} imageId={r.imageId} />} title={localName(locale, r)} sub={r.code} /> },
            { title: t('impact.used'), align: 'right', render: (_, r) => <span className="num nowrap">{`${grouped(r.used)} ${d!.unitCode}`}</span> },
            { title: `${t('impact.extra')} (${base})`, align: 'right', render: (_, r) => <b className="num">{`${r.extra.startsWith('-') ? '' : '+'}${grouped(r.extra)}`}</b> },
            { title: `${t('impact.cost')} (${base})`, align: 'right', render: (_, r) => change(r.cost, r.after) },
            {
              title: t('impact.margin'),
              align: 'right',
              render: (_, r) => (
                <>
                  {change(r.margin, r.marginAfter, '%')}
                  {r.margin !== null && canOrder && (
                    <div>
                      <Link className="num" to={`/orders?open=${r.orderId}`} title={t('impact.marginHint')}>
                        {r.orderCode}
                      </Link>
                    </div>
                  )}
                </>
              ),
            },
          ]}
        />
      )}
    </Modal>
  );
}
