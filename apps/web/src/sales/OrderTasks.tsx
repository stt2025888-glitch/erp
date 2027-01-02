import { useState } from 'react';
import { Button, Form, Input, Result, Skeleton } from 'antd';
import dayjs from 'dayjs';
import { useQuery } from '@tanstack/react-query';
import { COMMON_TASKS, orderTaskSchema } from '@erp/shared';
import { api, newId, useCan, type Row } from '../api';
import { FailureAlert, useAction, useSubmit } from '../forms';
import { errorText, useI18n } from '../i18n';
import { DaysLeft } from '../ui';
import { DateItem, localToday } from './common';

/** 订单的跟单事项:要做什么、哪天前做好。业务员和单证都能记 */
export function OrderTasks({ order }: { order: Row }) {
  const { t } = useI18n();
  const can = useCan();
  const act = useAction();
  const editable = order.status === 'EFFECTIVE' && (can('order.edit') || can('shipment.edit'));
  const [editing, setEditing] = useState<string | null>(null);
  const list = useQuery({ queryKey: ['order-tasks', order.id], queryFn: () => api<Row[]>('GET', `/order-tasks/order/${order.id}`) });
  if (list.error) return <Result status="warning" title={errorText(t, list.error.message)} />;
  if (!list.data) return <Skeleton active />;
  const send = (task: Row, action: string) => act(() => api('POST', `/order-tasks/${task.id}/status`, { version: task.version, action, ...(action === 'DONE' && { doneDate: localToday() }) }));
  return (
    <section className="form-card">
      <h2>{t('task.tab')}</h2>
      {editable && <p className="muted">{t('task.hint')}</p>}
      {list.data.length === 0 && !editable && <p className="muted">{t('task.none')}</p>}
      <ul className="tasks">
        {list.data.toSorted((a, b) => Number(a.status === 'DONE') - Number(b.status === 'DONE')).map((task) =>
          editing === task.id ? (
            <li key={task.id}>
              <TaskForm order={order} task={task} onClose={() => setEditing(null)} />
            </li>
          ) : (
            <li key={task.id} className={task.status === 'DONE' ? 'done' : undefined}>
              <div>
                <b>{task.title}</b>
                {task.note && <small className="muted block">{task.note}</small>}
              </div>
              {task.status === 'DONE' ? (
                <small className="muted num">{t('task.doneBy', { name: task.doneByName, date: task.doneDate })}</small>
              ) : (
                <span>
                  <span className="num muted">{task.dueDate}</span> <DaysLeft date={task.dueDate} />
                </span>
              )}
              {editable && (
                <span className="tags">
                  {task.status === 'DONE' ? (
                    <Button size="small" type="link" onClick={() => void send(task, 'REOPEN')}>
                      {t('task.reopen')}
                    </Button>
                  ) : (
                    <>
                      <Button size="small" type="primary" ghost onClick={() => void send(task, 'DONE')}>
                        {t('task.done')}
                      </Button>
                      <Button size="small" type="link" onClick={() => setEditing(task.id)}>
                        {t('act.edit')}
                      </Button>
                      <Button size="small" type="link" danger onClick={() => void send(task, 'VOID')}>
                        {t('task.void')}
                      </Button>
                    </>
                  )}
                </span>
              )}
            </li>
          ),
        )}
      </ul>
      {editable && <TaskForm key={list.data.length} order={order} used={list.data.map((x) => x.title)} />}
    </section>
  );
}

function TaskForm({ order, task, used = [], onClose }: { order: Row; task?: Row; used?: string[]; onClose?: () => void }) {
  const { t } = useI18n();
  const [form] = Form.useForm();
  const [id] = useState(newId);
  const { submit, busy, failure, clearErrors } = useSubmit(form);
  const common = task ? [] : COMMON_TASKS.map(([key, before]) => ({ title: t(`task.common.${key}`), before })).filter((c) => !used.includes(c.title));
  const fill = (title: string, before: number) => {
    const wanted = dayjs(order.deliveryDate ?? undefined).subtract(before, 'day').format('YYYY-MM-DD');
    form.setFieldsValue({ title, dueDate: wanted < localToday() ? localToday() : wanted });
    clearErrors({ title, dueDate: wanted });
  };
  const save = async (v: Row) => {
    const done = await submit(orderTaskSchema, v, () =>
      task ? api('PATCH', `/order-tasks/${task.id}`, { ...v, version: task.version }) : api('POST', '/order-tasks', { ...v, id, documentId: order.id }),
    );
    if (done) onClose?.();
  };
  return (
    <Form form={form} layout="vertical" className="task-form" initialValues={task ?? {}} onValuesChange={clearErrors} onFinish={save}>
      <FailureAlert code={failure === 'validation' ? null : failure} />
      {common.length > 0 && (
        <div className="tags">
          {common.map((c) => (
            <Button key={c.title} size="small" onClick={() => fill(c.title, c.before)}>
              {c.title}
            </Button>
          ))}
        </div>
      )}
      <div className="task-row">
        <Form.Item name="title" label={t('f.taskTitle')} required>
          <Input maxLength={100} />
        </Form.Item>
        <DateItem name="dueDate" label="f.dueDate" required />
        <Form.Item name="note" label={t('f.note')}>
          <Input maxLength={500} />
        </Form.Item>
        <Form.Item label=" ">
          <span className="tags">
            <Button type="primary" htmlType="submit" loading={busy}>
              {t(task ? 'act.save' : 'task.add')}
            </Button>
            {task && <Button onClick={onClose}>{t('act.cancel')}</Button>}
          </span>
        </Form.Item>
      </div>
    </Form>
  );
}
