import { useEffect } from 'react';
import { Form, InputNumber, Select } from 'antd';
import { shortSerials } from '@erp/shared';
import { useI18n } from '../i18n';
import { grouped } from '../ui';
import { groupBalances, useBalances } from './common';

/**
 * 出库时选货:先选仓位(只列有货的),管批次的再选批次,管序列号的再选序列号。
 * 只有一种选择时自动选好。path 是这一行在表单里的位置。
 */
export function PickFields({
  path,
  name,
  product,
  place = 'own',
  usableOnly,
  children,
}: {
  /** 完整路径,例如 ['lines', 0] */
  path: (string | number)[];
  /** Form.List 里的相对路径 */
  name: number;
  product?: { id: string; unitCode: string; trackBatch: boolean; trackSerial: boolean };
  place?: 'own' | 'outside';
  /** 只列检验合格的 */
  usableOnly?: boolean;
  children: (cells: { location: React.ReactNode; batch: React.ReactNode; quantity: React.ReactNode }) => React.ReactNode;
}) {
  const { t } = useI18n();
  const form = Form.useFormInstance();
  const found = useBalances(product ? { productId: product.id, place } : null);
  const all = groupBalances((found.data ?? []).filter((b) => !usableOnly || b.status === 'PASSED'));
  const locationId: string | undefined = Form.useWatch([...path, 'locationId']);
  const batchNo: string | undefined = Form.useWatch([...path, 'batchNo']);
  const here = all.filter((b) => b.locationId === locationId);
  const chosen = here.find((b) => b.batchNo === (batchNo ?? ''));

  const only = all.length === 1 ? all[0] : undefined;
  const onlyBatch = here.length === 1 ? here[0]!.batchNo : undefined;
  useEffect(() => {
    if (only && !locationId) {
      form.setFieldValue([...path, 'locationId'], only.locationId);
      form.setFieldValue([...path, 'batchNo'], only.batchNo);
    } else if (onlyBatch !== undefined && (batchNo ?? '') !== onlyBatch) form.setFieldValue([...path, 'batchNo'], onlyBatch);
    // 只在可选的货变化时自动选
  }, [only?.key, onlyBatch, locationId]);

  const places = [...new Map(all.map((b) => [b.locationId, b.location])).values()];
  const total = (id: string) => all.filter((b) => b.locationId === id).reduce((s, b) => s + b.count, 0);
  return children({
    location: (
      <Form.Item name={[name, 'locationId']}>
        <Select
          aria-label={t('f.locationId')}
          placeholder={product && found.data && all.length === 0 ? t('stock.noBalances') : t('ui.select')}
          loading={found.isFetching}
          disabled={!product}
          popupMatchSelectWidth={false}
          onChange={() => form.setFieldsValue(nest(path, { batchNo: '', serials: [] }))}
          options={places.map((l) => ({
            value: l.id,
            label: `${l.warehouse.code} / ${l.code} · ${grouped(String(Number(total(l.id).toFixed(4))))}`,
          }))}
        />
      </Form.Item>
    ),
    batch: product?.trackBatch ? (
      <Form.Item name={[name, 'batchNo']}>
        <Select
          aria-label={t('f.batchNo')}
          placeholder={t('ui.select')}
          popupMatchSelectWidth={false}
          onChange={() => form.setFieldValue([...path, 'serials'], [])}
          options={here.map((b) => ({
            value: b.batchNo,
            label: `${b.batchNo} · ${grouped(b.quantity)}${b.status === 'PASSED' ? '' : ` (${t(`stock.batch.${b.status}`)})`}`,
          }))}
        />
      </Form.Item>
    ) : (
      <span className="cell-text muted">–</span>
    ),
    quantity: product?.trackSerial ? (
      <Form.Item name={[name, 'serials']} extra={<SerialSummary path={path} />}>
        <Select
          mode="multiple"
          aria-label={t('f.serials')}
          placeholder={t('stock.pickSerials')}
          maxTagCount={2}
          options={(chosen?.serials ?? []).map((s) => ({ value: s, label: s }))}
        />
      </Form.Item>
    ) : (
      <Form.Item name={[name, 'quantity']}>
        <InputNumber
          aria-label={t('f.stockQuantity')}
          stringMode
          controls={false}
          suffix={product && <span className="muted">{product.unitCode}</span>}
          placeholder={chosen && `≤ ${grouped(chosen.quantity)}`}
        />
      </Form.Item>
    ),
  });
}

function SerialSummary({ path }: { path: (string | number)[] }) {
  const { t } = useI18n();
  const serials: string[] = Form.useWatch([...path, 'serials']) ?? [];
  if (!Array.isArray(serials) || serials.length === 0) return null;
  return <span title={shortSerials(serials).join(', ')}>{t('stock.serialCount', { n: serials.length })}</span>;
}

/** ['lines', 0] + { a: 1 } → { lines: [{ a: 1 }] },只改这几格,其他不动 */
export function nest(path: (string | number)[], values: Record<string, unknown>): Record<string, unknown> {
  return path.reduceRight<unknown>((inner, key) => {
    if (typeof key === 'string') return { [key]: inner };
    const list: unknown[] = [];
    list[key] = inner;
    return list;
  }, values) as Record<string, unknown>;
}
