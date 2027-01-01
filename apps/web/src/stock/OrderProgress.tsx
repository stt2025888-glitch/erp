import { useState } from 'react';
import { Button, Input, Result, Skeleton, Table } from 'antd';
import { useQuery } from '@tanstack/react-query';
import { api, useCan, type Row } from '../api';
import { useAction } from '../forms';
import { errorText, localName, useI18n } from '../i18n';
import { DueDate, FinishProgress, ProductionStatusTag } from '../production/common';
import { TitleCell } from '../ui';
import { Quantity } from './common';

/** 订单抽屉里的“执行进度”:每一行订了多少、出了多少、留了多少货 */
export function OrderProgress({ id, canReserve }: { id: string; canReserve: boolean }) {
  const { t, locale } = useI18n();
  const canStock = useCan()('stock.edit');
  const act = useAction();
  const [busy, setBusy] = useState(false);
  const found = useQuery({ queryKey: ['stock', 'order', id], queryFn: () => api('GET', `/stock/orders/${id}`) });
  if (found.error) return <Result status="warning" title={errorText(t, found.error.message)} />;
  if (!found.data) return <Skeleton active />;
  const { lines, status, production }: { lines: Row[]; status: string; production: Row[] } = found.data as never;
  const editable = status === 'EFFECTIVE' && (canReserve || canStock);
  const reserve = (salesLineId: string, quantity: string) => api('POST', '/stock/reservations', { salesLineId, quantity });
  /** 还缺多少、能补多少。只决定按钮要不要显示和默认填多少,够不够由后端判断 */
  const more = (l: Row) => Math.max(0, Math.min(Number(l.remaining) - Number(l.reserved), Number(l.available)));
  const all = async () => {
    setBusy(true);
    await act(async () => {
      for (const l of lines) {
        // 同一个产品有几行时,前面的留完后面的可能就不够了,所以每行都重新看
        const fresh = ((await api('GET', `/stock/orders/${id}`)) as { lines: Row[] }).lines.find((x) => x.salesLineId === l.salesLineId)!;
        if (more(fresh) > 0) await reserve(l.salesLineId, String(Number((Number(fresh.reserved) + more(fresh)).toFixed(4))));
      }
    });
    setBusy(false);
  };
  return (
    <>
      {editable && (
        <div className="tab-tools">
          <span className="muted">{t('stock.reserveHint')}</span>
          <Button type="primary" loading={busy} disabled={!lines.some((l) => more(l) > 0)} onClick={() => void all()}>
            {t('stock.reserveAll')}
          </Button>
        </div>
      )}
      <div className="panel">
        <Table<Row>
          size="small"
          rowKey="salesLineId"
          pagination={false}
          dataSource={lines}
          scroll={{ x: 'max-content' }}
          columns={[
            { title: t('f.product'), render: (_, l) => <TitleCell title={localName(locale, l)} sub={[l.productCode, l.spec].filter(Boolean).join(' · ')} /> },
            { title: t('stock.ordered'), align: 'right', render: (_, l) => <Quantity value={l.ordered} unit={l.unitCode} /> },
            { title: t('stock.shipped'), align: 'right', render: (_, l) => <Quantity value={l.shipped} /> },
            { title: t('stock.remaining'), align: 'right', render: (_, l) => <Quantity value={l.remaining} strong /> },
            {
              title: t('stock.incomingFor'),
              align: 'right',
              render: (_, l) =>
                l.incoming !== '0' && (
                  <>
                    <Quantity value={l.incoming} />
                    {l.incomingDate && <small className="muted num block">{t('stock.arriveBy', { date: l.incomingDate })}</small>}
                  </>
                ),
            },
            { title: t('stock.available'), align: 'right', render: (_, l) => <Quantity value={l.available} /> },
            {
              title: t('f.reservedQuantity'),
              align: 'right',
              width: 170,
              render: (_, l) =>
                editable ? (
                  <ReserveCell key={l.reserved} line={l} save={(quantity) => act(() => reserve(l.salesLineId, quantity))} />
                ) : (
                  <Quantity value={l.reserved} strong />
                ),
            },
          ]}
        />
      </div>
      {production.length > 0 && (
        <div className="panel" style={{ marginTop: 16 }}>
          <Table<Row>
            size="small"
            rowKey="id"
            pagination={false}
            dataSource={production}
            columns={[
              { title: t('production-orders'), render: (_, p) => <TitleCell title={localName(locale, p)} sub={`${p.code} · ${p.productCode}`} /> },
              { title: t('production.finished'), width: 200, render: (_, p) => <FinishProgress row={p} /> },
              { title: t('f.finishBy'), width: 180, render: (_, p) => <DueDate row={p} /> },
              { title: t('ui.status'), width: 110, render: (_, p) => <ProductionStatusTag status={p.status} /> },
            ]}
          />
        </div>
      )}
    </>
  );
}

function ReserveCell({ line, save }: { line: Row; save: (quantity: string) => Promise<boolean> }) {
  const { t } = useI18n();
  const [value, setValue] = useState<string>(line.reserved);
  const commit = async () => {
    const next = value.trim() || '0';
    if (next !== line.reserved && !(await save(next))) setValue(line.reserved);
  };
  return (
    <Input
      className="num"
      style={{ textAlign: 'right' }}
      aria-label={t('f.reservedQuantity')}
      value={value}
      suffix={<span className="muted">{line.unitCode}</span>}
      onChange={(e) => setValue(e.target.value)}
      onPressEnter={(e) => e.currentTarget.blur()}
      onBlur={() => void commit()}
    />
  );
}
