import { useState } from 'react';
import { Button, Col, Form, Input, Popconfirm, Row as GridRow, Segmented, Skeleton } from 'antd';
import { useQuery } from '@tanstack/react-query';
import { FOLLOW_UP_KINDS, followUpSchema } from '@erp/shared';
import { api, newId, useCan, type Row } from '../api';
import { FailureAlert, useAction, useSubmit } from '../forms';
import { useI18n, type Key } from '../i18n';
import { DateItem, localToday } from '../sales/common';
import { Monogram } from '../ui';

/** 客户的跟进记录:上面写新的,下面按时间倒着列 */
export function FollowUps({ customerId }: { customerId: string }) {
  const { t } = useI18n();
  const canEdit = useCan()('customer.edit');
  const [entryId, setEntryId] = useState(newId);
  const act = useAction();
  const list = useQuery({
    queryKey: ['follow-ups', customerId],
    queryFn: () => api<Row[]>('GET', `/follow-ups/customer/${customerId}`),
  });
  return (
    <>
      {canEdit && <NewEntry key={entryId} id={entryId} customerId={customerId} onSaved={() => setEntryId(newId())} />}
      {!list.data ? (
        <Skeleton active />
      ) : list.data.length === 0 ? (
        <p className="muted">{t('follow.none')}</p>
      ) : (
        <section className="form-card follow-ups">
          {list.data.map((f, i) => (
            <article key={f.id} className={f.status === 'VOID' ? 'void' : undefined}>
              <Monogram text={f.createdByName} round />
              <div>
                <small className="muted num">{[f.date, t(`follow.${f.kind}` as Key), f.createdByName].join(' · ')}</small>
                <p>{f.content}</p>
                {f.status === 'VOID' ? (
                  <small className="muted">{t('follow.voided', { name: f.voidedByName })}</small>
                ) : (
                  f.nextDate && (
                    <span className={`code-chip num${i === 0 && f.nextDate <= localToday() ? ' warn' : ''}`}>{t('follow.next', { date: f.nextDate })}</span>
                  )
                )}
              </div>
              {canEdit && f.mine && f.status === 'VALID' && (
                <Popconfirm title={t('follow.voidTitle')} okText={t('act.void')} onConfirm={() => act(() => api('POST', `/follow-ups/${f.id}/void`, { version: f.version }))}>
                  <Button type="link" size="small" danger>
                    {t('act.void')}
                  </Button>
                </Popconfirm>
              )}
            </article>
          ))}
        </section>
      )}
    </>
  );
}

function NewEntry({ id, customerId, onSaved }: { id: string; customerId: string; onSaved: () => void }) {
  const { t } = useI18n();
  const [form] = Form.useForm();
  const { submit, busy, failure, clearErrors } = useSubmit(form);
  return (
    <section className="form-card">
      <FailureAlert code={failure === 'validation' ? null : failure} />
      <Form
        form={form}
        layout="vertical"
        initialValues={{ date: localToday(), kind: 'EMAIL' }}
        onValuesChange={clearErrors}
        onFinish={async (v: Row) => {
          if (await submit(followUpSchema, v, () => api('POST', '/follow-ups', { ...v, id, customerId }))) onSaved();
        }}
      >
        <Form.Item name="kind" label={t('follow.kind')}>
          <Segmented options={FOLLOW_UP_KINDS.map((k) => ({ value: k, label: t(`follow.${k}`) }))} />
        </Form.Item>
        <Form.Item name="content" label={t('f.content')} required>
          <Input.TextArea autoSize={{ minRows: 2, maxRows: 8 }} placeholder={t('follow.placeholder')} />
        </Form.Item>
        <GridRow gutter={16} align="bottom">
          <Col xs={24} md={9}>
            <DateItem name="date" label="f.date" required />
          </Col>
          <Col xs={24} md={9}>
            <DateItem name="nextDate" label="f.nextDate" />
          </Col>
          <Col xs={24} md={6}>
            <Form.Item>
              <Button type="primary" htmlType="submit" loading={busy} block>
                {t('follow.add')}
              </Button>
            </Form.Item>
          </Col>
        </GridRow>
      </Form>
    </section>
  );
}
