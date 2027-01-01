import { useState } from 'react';
import { Alert, Input, Modal, Table } from 'antd';
import { keepPreviousData, useQuery } from '@tanstack/react-query';
import type { BomProduct, SalesKind } from '@erp/shared';
import { api, newId, type Row } from '../api';
import { errorText, localName, useI18n } from '../i18n';
import { grouped, ProductMark, TitleCell } from '../ui';
import { pastedLines } from './pasted';

/** 把客户发来的 Excel 清单粘贴成明细。找不到的产品和看不懂的数量先标出来,只加找得到的 */
export function PasteLines({ kind, customerId, room, onAdd, onClose }: { kind: SalesKind; customerId?: string; /** 还能加几行 */ room: number; onAdd: (lines: Row[], products: BomProduct[]) => void; onClose: () => void }) {
  const { t, locale } = useI18n();
  const [text, setText] = useState('');
  const lines = pastedLines(text);
  const keys = [...new Set(lines.map((l) => l.key.slice(0, 100)))].slice(0, 200);
  const match = useQuery({
    queryKey: ['options', 'match', kind, customerId, keys],
    queryFn: () => api<{ key: string; product: BomProduct | null }[]>('POST', `/sales/${kind}/options/match`, { customerId, keys }),
    enabled: keys.length > 0,
    placeholderData: keepPreviousData,
  });
  const rows = lines.map((l, i) => ({ ...l, i, product: match.data?.find((m) => m.key === l.key)?.product ?? null }));
  const good = rows.filter((r) => r.product && r.quantity);
  const ready = !match.isFetching && good.length > 0 && good.length <= room;
  return (
    <Modal
      open
      width={760}
      title={t('paste.title')}
      okText={t('paste.add', { n: good.length })}
      okButtonProps={{ disabled: !ready }}
      onOk={() => {
        onAdd(
          // 客户用自己的货号找到的,货号也一起带进去
          good.map((r) => ({ id: newId(), productId: r.product!.id, quantity: r.quantity, ...(r.unitPrice && { unitPrice: r.unitPrice }), ...(r.key.toLowerCase() !== r.product!.code.toLowerCase() && { customerItemNo: r.key }) })),
          good.map((r) => r.product!),
        );
        onClose();
      }}
      onCancel={onClose}
    >
      <p className="muted">{t('paste.hint')}</p>
      <Input.TextArea aria-label={t('paste.title')} value={text} onChange={(e) => setText(e.target.value)} autoSize={{ minRows: 4, maxRows: 8 }} placeholder={'TB-500\t1,000\t3.20'} />
      {match.error && <Alert type="error" showIcon title={errorText(t, match.error.message)} style={{ marginTop: 12 }} />}
      {good.length > room && <Alert type="warning" showIcon title={t('paste.tooMany', { n: room })} style={{ marginTop: 12 }} />}
      {match.data && good.length < rows.length && <Alert type="warning" showIcon title={t('paste.skipped', { n: rows.length - good.length })} style={{ marginTop: 12 }} />}
      {rows.length > 0 && (
        <Table
          size="small"
          style={{ marginTop: 12 }}
          rowKey="i"
          loading={match.isFetching}
          pagination={false}
          scroll={{ x: 'max-content', y: 320 }}
          dataSource={rows}
          columns={[
            { title: t('paste.key'), render: (_, r) => r.key },
            { title: t('f.product'), render: (_, r) => (r.product ? <TitleCell title={localName(locale, r.product)} sub={r.product.code} mark={<ProductMark type={r.product.type} imageId={(r.product as unknown as Row).imageId} />} /> : match.data && <span className="negative">{t('paste.noProduct')}</span>) },
            { title: t('f.salesQuantity'), align: 'right', render: (_, r) => (r.quantity ? <span className="num">{`${grouped(r.quantity)} ${r.product?.unitCode ?? ''}`}</span> : <span className="negative">{t('paste.noQuantity')}</span>) },
            { title: t('f.unitPrice'), align: 'right', render: (_, r) => <span className="num">{r.unitPrice ? grouped(r.unitPrice) : '–'}</span> },
          ]}
        />
      )}
    </Modal>
  );
}
