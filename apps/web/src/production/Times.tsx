import { useEffect, useState } from 'react';
import { Alert, Button, Checkbox, DatePicker, Form, Input, InputNumber, Segmented, Skeleton, Table } from 'antd';
import { useQuery } from '@tanstack/react-query';
import dayjs from 'dayjs';
import { PRIORITIES, productTimeSchema, scheduleSchema } from '@erp/shared';
import { api, useCan, type Row } from '../api';
import { FailureAlert, useSubmit } from '../forms';
import { useI18n, type Key } from '../i18n';
import { SourceSelect } from '../master/fields';
import type { Plan } from './SchedulePage';

/** 每道工序在哪里做、要多久。标准工时和一张生产单的排程都用它 */
function TimeTable({ operations, dated, planned }: { operations: Row[]; dated?: boolean; planned?: (id: string) => React.ReactNode }) {
  const { t } = useI18n();
  const number = (row: number, name: string, label: Key, suffix: string, placeholder?: string) => (
    <Form.Item name={[row, name]}>
      <InputNumber aria-label={t(label)} stringMode={name !== 'outsideDays'} controls={false} placeholder={placeholder} suffix={<span className="muted">{suffix}</span>} />
    </Form.Item>
  );
  return (
    <Form.List name="operations">
      {(rows) => (
        <Table
          className="edit-table"
          size="small"
          rowKey="key"
          pagination={false}
          dataSource={rows}
          scroll={{ x: dated ? 1040 : 820 }}
          columns={[
            {
              title: t('f.operationName'),
              render: (_, r) => {
                const o = operations[r.name];
                return (
                  <span className="cell-text">
                    {`${r.name + 1}. ${o?.name ?? ''}`} <small className="muted">{o?.type === 'OUTSOURCED' ? [t('operation.OUTSOURCED'), o.supplierName ?? o.supplier?.name].filter(Boolean).join(' · ') : ''}</small>
                    <Form.Item name={[r.name, 'operationId']} hidden noStyle>
                      <Input />
                    </Form.Item>
                  </span>
                );
              },
            },
            {
              title: t('f.workCenterId'),
              width: 210,
              render: (_, r) =>
                operations[r.name]?.type !== 'OUTSOURCED' && (
                  <Form.Item name={[r.name, 'workCenterId']}>
                    <SourceSelect aria-label={t('f.workCenterId')} source={{ lookup: 'workCenters', by: 'id' }} allowClear style={{ width: '100%' }} />
                  </Form.Item>
                ),
            },
            {
              title: t('f.unitMinutes'),
              width: 150,
              render: (_, r) =>
                operations[r.name]?.type === 'OUTSOURCED'
                  ? number(r.name, 'outsideDays', 'f.outsideDays', t('times.outsideUnit'), String(operations[r.name]?.usualDays ?? operations[r.name]?.supplier?.leadTimeDays ?? 7))
                  : number(r.name, 'unitMinutes', 'f.unitMinutes', t('times.minutes')),
            },
            {
              title: t('f.setupMinutes'),
              width: 140,
              render: (_, r) => operations[r.name]?.type !== 'OUTSOURCED' && number(r.name, 'setupMinutes', 'f.setupMinutes', t('times.minutes'), '0'),
            },
            ...(dated
              ? [
                  {
                    title: t('f.notBefore'),
                    width: 160,
                    render: (_: unknown, r: { name: number }) => (
                      <Form.Item
                        name={[r.name, 'notBefore']}
                        getValueProps={(v?: string) => ({ value: v ? dayjs(v) : undefined })}
                        normalize={(v: dayjs.Dayjs | null) => v?.format('YYYY-MM-DD') ?? null}
                      >
                        <DatePicker aria-label={t('f.notBefore')} style={{ width: '100%' }} />
                      </Form.Item>
                    ),
                  },
                ]
              : []),
            ...(planned ? [{ title: t('schedule.planned'), width: 130, render: (_: unknown, r: { name: number }) => <span className="cell-text num nowrap">{planned(operations[r.name]?.operationId)}</span> }] : []),
          ]}
        />
      )}
    </Form.List>
  );
}

const EMPTY = { workCenterId: null, unitMinutes: null, setupMinutes: null, outsideDays: null };
const shown = (o?: Row) => (o ? { ...o, setupMinutes: o.setupMinutes === '0' ? null : o.setupMinutes } : undefined);

/** BOM 里的“工时”:这个产品每道工序的标准工时 */
export function StandardTimes({ bom, onDirty }: { bom: Row; onDirty: (dirty: boolean) => void }) {
  const { t } = useI18n();
  const editable = useCan()('production.edit') && bom.status !== 'VOID';
  const [form] = Form.useForm();
  const [dirty, setDirty] = useState(false);
  const [loaded, setLoaded] = useState<Row | null>(null);
  const { submit, busy, failure, clearFailure, clearErrors } = useSubmit(form);
  const path = `/production/times/${bom.productId}`;
  const record = useQuery({ queryKey: ['production', 'times', bom.productId], queryFn: () => api('GET', path), staleTime: 0 });
  useEffect(() => onDirty(dirty), [dirty, onDirty]);
  useEffect(() => {
    if (dirty || !record.data || record.data === loaded) return;
    const known = record.data.operations as Row[];
    form.resetFields();
    form.setFieldsValue({ operations: bom.operations.map((o: Row) => ({ ...EMPTY, ...shown(known.find((k) => k.operationId === o.id)), operationId: o.id })) });
    setLoaded(record.data);
  }, [record.data, dirty, loaded, form, bom]);

  if (bom.operations.length === 0) return <p className="muted">{t('bom.noOperations')}</p>;
  return (
    <>
      <FailureAlert
        code={failure}
        onReload={() => {
          clearFailure();
          setLoaded(null);
          setDirty(false);
          void record.refetch();
        }}
      />
      <Form
        form={form}
        disabled={!editable}
        onValuesChange={(changed: Row) => {
          setDirty(true);
          clearErrors(changed);
        }}
        onFinish={async (values: Row) => {
          if (await submit(productTimeSchema, values, () => api('POST', path, { ...values, version: loaded!.version }))) setDirty(false);
        }}
      >
        <section className="form-card">
          <h2>{t('times.title')}</h2>
          <p className="muted">{t('times.hint')}</p>
          {loaded ? <TimeTable operations={bom.operations} /> : <Skeleton active />}
          {editable && (
            <Button type="primary" htmlType="submit" loading={busy} disabled={!dirty} style={{ marginBottom: 18 }}>
              {t('act.save')}
            </Button>
          )}
        </section>
      </Form>
    </>
  );
}

/** 生产单里的“排程”:急不急、在哪里做、要多久、最早哪天开始 */
export function OrderSchedule({ doc, onDirty }: { doc: Row; onDirty: (dirty: boolean) => void }) {
  const { t } = useI18n();
  const editable = useCan()('production.edit') && ['DRAFT', 'EFFECTIVE'].includes(doc.status);
  const [form] = Form.useForm();
  const [dirty, setDirty] = useState(false);
  const [loaded, setLoaded] = useState<Row | null>(null);
  const { submit, busy, failure, clearFailure, clearErrors } = useSubmit(form);
  const path = `/production/orders/${doc.id}/schedule`;
  const record = useQuery({ queryKey: ['production', 'order-schedule', doc.id], queryFn: () => api('GET', path), staleTime: 0 });
  const plan = useQuery({ queryKey: ['production', 'schedule', doc.status === 'DRAFT' ? '1' : '0'], queryFn: () => api<Plan>('GET', `/production/schedule?draft=${doc.status === 'DRAFT' ? 1 : 0}`), staleTime: 0 });
  const planned = plan.data?.orders.find((o) => o.id === doc.id);
  useEffect(() => onDirty(dirty), [dirty, onDirty]);
  useEffect(() => {
    if (dirty || !record.data || record.data === loaded) return;
    form.resetFields();
    form.setFieldsValue({ priority: record.data.priority, asStandard: false, operations: record.data.operations.map((o: Row) => ({ ...EMPTY, ...shown(o) })) });
    setLoaded(record.data);
  }, [record.data, dirty, loaded, form]);

  if (!loaded) return <Skeleton active />;
  return (
    <>
      <FailureAlert
        code={failure}
        onReload={() => {
          clearFailure();
          setLoaded(null);
          setDirty(false);
          void record.refetch();
        }}
      />
      {planned && !dirty && (
        <Alert
          type={planned.late || planned.short.length ? 'warning' : 'info'}
          showIcon
          style={{ marginBottom: 16 }}
          title={planned.late ? t('schedule.expectedLate', { end: planned.end, n: planned.late }) : t('schedule.expected', { end: planned.end })}
          description={planned.short.length > 0 && `${t('schedule.shortTitle')}${planned.short.map((s) => `${s.nameZh} ${s.quantity} ${s.unitCode}`).join(t('ui.comma'))}`}
        />
      )}
      <Form
        form={form}
        disabled={!editable}
        onValuesChange={(changed: Row) => {
          setDirty(true);
          clearErrors(changed);
        }}
        onFinish={async (values: Row) => {
          if (await submit(scheduleSchema, values, () => api('POST', path, { ...values, version: loaded.version }))) setDirty(false);
        }}
      >
        <section className="form-card">
          <h2>{t('schedule.tab')}</h2>
          <p className="muted">{t('schedule.tabHint')}</p>
          <Form.Item name="priority" label={t('schedule.priority')}>
            <Segmented options={PRIORITIES.map((p) => ({ value: p, label: t(`schedule.priority.${p}` as Key) }))} />
          </Form.Item>
          {loaded.operations.length > 0 && (
            <TimeTable
              dated
              operations={loaded.operations}
              planned={(id) => {
                const at = planned?.operations.find((o) => o.id === id);
                if (!at) return null;
                return at.start ? `${at.start.slice(5)} – ${at.end!.slice(5)}` : t('schedule.done');
              }}
            />
          )}
          {editable && (
            <div style={{ display: 'flex', alignItems: 'center', gap: 20, marginBottom: 18 }}>
              <Button type="primary" htmlType="submit" loading={busy} disabled={!dirty}>
                {t('act.save')}
              </Button>
              {loaded.operations.length > 0 && (
                <Form.Item name="asStandard" valuePropName="checked" noStyle>
                  <Checkbox>{t('schedule.asStandard')}</Checkbox>
                </Form.Item>
              )}
            </div>
          )}
        </section>
      </Form>
    </>
  );
}
