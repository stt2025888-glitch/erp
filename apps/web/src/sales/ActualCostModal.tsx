import { useState } from 'react';
import { Alert, App, Modal, Result, Table } from 'antd';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { api, useMe, type Row } from '../api';
import { useAction } from '../forms';
import { errorText, localName, useI18n } from '../i18n';
import { grouped, ProductMark, TitleCell } from '../ui';

/** 用库存的实际成本更新参考成本:先看新旧两个数,去掉不想改的,再一起保存 */
export function ActualCostModal({ onClose }: { onClose: () => void }) {
  const { t, locale } = useI18n();
  const { message } = App.useApp();
  const base = useMe().data!.company.baseCurrencyCode;
  const act = useAction();
  const client = useQueryClient();
  const [busy, setBusy] = useState(false);
  const [skipped, setSkipped] = useState<string[]>([]);
  const list = useQuery({ queryKey: ['sales-costs', 'actual'], queryFn: () => api<Row[]>('GET', '/sales-costs/actual'), staleTime: 0, gcTime: 0 });
  const rows = list.data ?? [];
  const chosen = rows.filter((r) => !skipped.includes(r.productId));
  const save = async () => {
    setBusy(true);
    const items = chosen.map((r) => ({ productId: r.productId, version: r.version, cost: r.actual }));
    const done = await act(() => api('POST', '/sales-costs/batch', { items }));
    setBusy(false);
    if (done) {
      void message.success(t('costs.actualDone', { n: items.length }));
      onClose();
    } else void client.invalidateQueries({ queryKey: ['sales-costs', 'actual'] });
  };
  return (
    <Modal
      open
      width={820}
      title={t('costs.actual')}
      okText={t('costs.actualGo', { n: chosen.length })}
      okButtonProps={{ loading: busy, disabled: chosen.length === 0 }}
      onOk={() => void save()}
      onCancel={onClose}
    >
      <p className="muted">{t('costs.actualText')}</p>
      {list.error ? (
        <Result status="warning" title={errorText(t, list.error.message)} />
      ) : (
        <Table<Row>
          rowKey="productId"
          size="small"
          loading={list.isPending}
          pagination={false}
          scroll={{ x: 'max-content', y: 380 }}
          dataSource={rows}
          locale={{ emptyText: list.data ? t('costs.actualNone') : ' ' }}
          rowSelection={{
            selectedRowKeys: chosen.map((r) => r.productId),
            onChange: (keys) => setSkipped(rows.filter((r) => !keys.includes(r.productId)).map((r) => r.productId)),
          }}
          columns={[
            { title: t('f.product'), render: (_, r) => <TitleCell mark={<ProductMark type={r.type} imageId={r.imageId} />} title={localName(locale, r)} sub={r.code} /> },
            { title: `${t('costs.now')} (${base})`, align: 'right', render: (_, r) => <span className="num muted">{r.cost === null ? t('costs.unset') : grouped(r.cost)}</span> },
            { title: `${t('costs.real')} (${base})`, align: 'right', render: (_, r) => <b className="num">{`${grouped(r.actual)} / ${r.unitCode}`}</b> },
            { title: t('costs.change'), align: 'right', render: (_, r) => <Change from={r.cost} to={r.actual} /> },
            { title: t('costs.source'), render: (_, r) => t(r.source === 'STOCK' ? 'costs.fromStock' : 'costs.fromPurchase') },
          ]}
        />
      )}
      {rows.length === 1000 && <Alert type="warning" showIcon title={t('costs.actualMore')} />}
    </Modal>
  );
}

/** 只给人看的百分比,不参与计算 */
function Change({ from, to }: { from: string | null; to: string }) {
  if (from === null || Number(from) === 0) return <span className="muted">–</span>;
  const percent = (Number(to) / Number(from) - 1) * 100;
  return <span className={`num${Math.abs(percent) >= 10 ? ' late' : ''}`}>{`${percent > 0 ? '+' : ''}${percent.toFixed(1)}%`}</span>;
}
