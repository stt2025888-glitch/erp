import { PlusOutlined } from '@ant-design/icons';
import { Button, Table } from 'antd';
import { useQuery } from '@tanstack/react-query';
import { Link, useNavigate } from 'react-router';
import type { ExpenseType } from '@erp/shared';
import { api, useCan, type Row } from '../api';
import { useI18n } from '../i18n';
import { Money } from './common';

/** 发货单上的费用 */
export function ShipmentExpenses({ id }: { id: string }) {
  const { t } = useI18n();
  const can = useCan();
  const navigate = useNavigate();
  const list = useQuery({ queryKey: ['finance', 'expenses', id], queryFn: () => api<{ items: Row[] }>('GET', `/finance/expenses?shipmentId=${id}&pageSize=100`) });
  return (
    <>
      {can('expense.edit') && (
        <div className="tab-tools">
          <span className="muted">{t('expense.shareHint')}</span>
          <Button type="primary" icon={<PlusOutlined />} onClick={() => void navigate(`/expenses?open=new&shipmentId=${id}`)}>
            {t('expense.new')}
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
          locale={{ emptyText: t('expense.empty') }}
          columns={[
            { title: t('f.documentCode'), width: 150, render: (_, e) => <Link to={`/expenses?open=${e.id}`}>{e.code}</Link> },
            { title: t('f.expenseType'), render: (_, e) => t(`expense.type.${e.type as ExpenseType}`) },
            { title: t('f.payee'), dataIndex: 'payeeName' },
            { title: t('f.date'), width: 120, render: (_, e) => <span className="num nowrap">{e.date}</span> },
            { title: t('f.amount'), align: 'right', render: (_, e) => <Money strong value={e.amount} currency={e.currencyCode} /> },
          ]}
        />
      </div>
    </>
  );
}
