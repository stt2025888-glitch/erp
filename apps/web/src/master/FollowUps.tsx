import { useState } from 'react';
import { Button, Col, Form, Input, Popconfirm, Row as GridRow, Segmented, Skeleton } from 'antd';
import { useQuery } from '@tanstack/react-query';
import { Link } from 'react-router';
import { FOLLOW_UP_KINDS, followUpSchema } from '@erp/shared';
import { api, newId, useCan, type Row } from '../api';
import { FailureAlert, useAction, useSubmit } from '../forms';
import { useI18n, type Key } from '../i18n';
import { DateItem, localToday } from '../sales/common';
import { grouped, Monogram } from '../ui';

const PATHS: Record<string, string> = { inquiry: '/inquiries', sample: '/samples', quotation: '/quotations', order: '/orders', receipt: '/orders', shipment: '/shipments', return: '/customer-returns', quality: '/quality-cases' };

/** 和这个客户之间发生过的所有事,按时间倒着排在一起 */
function Timeline({ customerId }: { customerId: string }) {
  const { t } = useI18n();
  const list = useQuery({ queryKey: ['follow-ups', 'timeline', customerId], queryFn: () => api<Row[]>('GET', `/follow-ups/timeline/${customerId}`) });
  if (!list.data) return <Skeleton active />;
  if (list.data.length === 0) return <p className="muted">{t('line.none')}</p>;
  return (
    <section className="form-card follow-ups timeline">
      {list.data.map((e, i) => (
        <article key={i}>
          <span className="muted num">{e.date}</span>
          <div>
            <b>{t(`line.${e.kind}` as Key)}</b> {PATHS[e.kind] && <Link className="num" to={`${PATHS[e.kind]}?open=${e.id}`}>{e.code}</Link>}
            {e.text && <p>{e.text}</p>}
          </div>
          {e.amount && <b className="num nowrap">{`${grouped(e.amount)} ${e.currency}`}</b>}
        </article>
      ))}
    </section>
  );
}

/** 客户的跟进记录:上面写新的,下面按时间倒着列。可以换成连同单据一起看 */
export function FollowUps({ customerId }: { customerId: string }) {
  const { t } = useI18n();
  const canEdit = useCan()('customer.edit');
  const [entryId, setEntryId] = useState(newId);
  const [all, setAll] = useState(false);
  const act = useAction();
  const list = useQuery({
    queryKey: ['follow-ups', customerId],
    queryFn: () => api<Row[]>('GET', `/follow-ups/customer/${customerId}`),
  });
  return (
    <>
      {canEdit && <NewEntry key={entryId} id={entryId} customerId={customerId} onSaved={() => setEntryId(newId())} />}
      <Segmented style={{ marginBottom: 14 }} value={all} onChange={setAll} options={[{ value: false, label: t('line.only') }, { value: true, label: t('line.all') }]} />
      {!list.data ? (
        <Skeleton active />
      ) : all ? (
        <Timeline customerId={customerId} />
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
