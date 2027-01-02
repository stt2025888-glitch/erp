import { PlusOutlined } from '@ant-design/icons';
import { Button, Table } from 'antd';
import { useQuery } from '@tanstack/react-query';
import { Link, useNavigate } from 'react-router';
import { api, useCan, type Row } from '../api';
import { Money } from '../finance/common';
import { useI18n } from '../i18n';
import { TitleCell } from '../ui';
import { returnKind, ReturnStatusTag } from './common';

/** 发货单上的退货和扣款 */
export function ShipmentReturns({ id }: { id: string }) {
  const { t } = useI18n();
  const can = useCan();
  const navigate = useNavigate();
  const list = useQuery({ queryKey: ['customer-returns', 'of', id], queryFn: () => api<{ items: Row[] }>('GET', `/customer-returns?shipmentId=${id}&status=all&pageSize=100`) });
  return (
    <>
      {can('shipment.edit') && (
        <div className="tab-tools">
          <span className="muted">{t('return.creditHint')}</span>
          <Button type="primary" icon={<PlusOutlined />} onClick={() => void navigate(`/customer-returns?open=new&shipmentId=${id}`)}>
            {t('return.new')}
          </Button>
        </div>
      )}
      <div className="panel">
        <Table<Row>
          size="small"
          rowKey="id"
          pagination={false}
          loading={list.isPending}
          dataSource={list.data?.items}
          locale={{ emptyText: t('return.noneOfShipment') }}
          rowClassName={(r) => (r.status === 'VOID' ? 'voided' : '')}
          columns={[
            { title: t('f.documentCode'), width: 150, render: (_, r) => <Link to={`/customer-returns?open=${r.id}&status=all`}>{r.code}</Link> },
            { title: t('f.reason'), render: (_, r) => <TitleCell title={returnKind(t, r)} sub={r.reason} /> },
            { title: t('f.returnDate'), width: 120, render: (_, r) => <span className="num nowrap">{r.doneOn ?? r.date}</span> },
            { title: t('f.credit'), align: 'right', render: (_, r) => <Money strong value={r.total} currency={r.currencyCode} /> },
            { title: t('ui.status'), width: 130, render: (_, r) => <ReturnStatusTag status={r.status} /> },
          ]}
        />
      </div>
    </>
  );
}
