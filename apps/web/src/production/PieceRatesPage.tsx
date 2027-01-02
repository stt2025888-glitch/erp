import { Button, Form, InputNumber, Segmented } from 'antd';
import { pieceRateSchema } from '@erp/shared';
import { api, useCan, useMe, type Row } from '../api';
import { useSubmit } from '../forms';
import { errorText, localName, useI18n } from '../i18n';
import { ListPage } from '../ListPage';
import { grouped, ProductMark, TitleCell } from '../ui';

/** 一道工序的单价。改了就出现“保存” */
export function Rate({ row }: { row: Row }) {
  const { t } = useI18n();
  const editable = useCan()('wage.edit');
  const [form] = Form.useForm();
  const { submit, busy, failure } = useSubmit(form);
  const rate = Form.useWatch('unitRate', form);
  const changed = rate !== undefined && (rate ?? '') !== (row.unitRate ?? '');
  if (!editable) return <span className="num">{row.unitRate === null ? <span className="muted">{t('rate.none')}</span> : grouped(row.unitRate)}</span>;
  return (
    <Form
      form={form}
      layout="inline"
      initialValues={{ unitRate: row.unitRate }}
      onFinish={(v: Row) => {
        const body = { rates: [{ productId: row.productId, operation: row.operation, unitRate: v.unitRate ?? null, version: row.version }] };
        void submit(pieceRateSchema, body, () => api('POST', '/wages/rates', body));
      }}
    >
      <Form.Item name="unitRate" help={failure ? errorText(t, failure === 'validation' ? 'number' : failure) : undefined} validateStatus={failure ? 'error' : undefined}>
        <InputNumber stringMode controls={false} min="0" aria-label={`${row.productCode || ''} ${row.operation} ${t('f.unitRate')}`.trim()} placeholder={row.commonRate ? t('rate.useCommon', { rate: row.commonRate }) : t('rate.none')} style={{ width: 130 }} />
      </Form.Item>
      {changed && (
        <Button type="primary" htmlType="submit" loading={busy}>
          {t('act.save')}
        </Button>
      )}
    </Form>
  );
}

/** 计件单价:每道工序做一件多少钱 */
export function PieceRatesPage() {
  const { t, locale } = useI18n();
  const base = useMe().data!.company.baseCurrencyCode;
  return (
    <ListPage
      title={t('piece-rates')}
      name={t('piece-rates')}
      emptyText={t('rate.empty')}
      url="/wages/rates"
      search={t('rate.search')}
      status={{ label: t('rate.all'), options: (['missing', 'set'] as const).map((s) => ({ value: s, label: t(`rate.${s}`) })) }}
      tools={() => <span className="muted hide-small">{t('rate.intro')}</span>}
      filters={({ params, change }) => <Segmented value={params.get('scope') ?? 'product'} onChange={(v) => change({ scope: v === 'common' ? v : null })} options={(['product', 'common'] as const).map((s) => ({ value: s, label: t(`rate.scope.${s}`) }))} />}
      columns={({ params }) => [
        ...(params.get('scope') === 'common'
          ? []
          : [{ title: t('f.product'), render: (_: unknown, r: Row) => <TitleCell mark={<ProductMark type={r.type} />} title={localName(locale, r as { nameZh: string; nameEn: string })} sub={r.productCode} /> }]),
        { title: t('f.operationName'), dataIndex: 'operation' },
        { title: `${t('f.unitRate')} (${base})`, width: 260, render: (_, r) => <Rate key={`${r.id}${r.version}`} row={r} /> },
      ]}
    />
  );
}
