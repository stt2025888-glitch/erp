import { useState } from 'react';
import { Button, Form, Input } from 'antd';
import dayjs from 'dayjs';
import { qualityTaskSchema } from '@erp/shared';
import { api, newId, type Row } from '../api';
import { FailureAlert, useAction, useSubmit } from '../forms';
import { useI18n } from '../i18n';
import { DateItem } from '../sales/common';
import { DaysLeft } from '../ui';
import { localToday, SolverSelect } from './common';

/** 整改事项:方案里要落实的每件事,谁做、哪天前做好 */
export function Tasks({ row, editable, me }: { row: Row; editable: boolean; me: string }) {
  const { t } = useI18n();
  const act = useAction();
  const [editing, setEditing] = useState<string | null>(null);
  const tasks: Row[] = row.tasks;
  if (!editable && tasks.length === 0) return null;
  const done = tasks.filter((k) => k.status === 'DONE').length;
  const send = (k: Row, action: string) =>
    act(() => api('POST', `/quality/cases/${row.id}/tasks/${k.id}/status`, { version: k.version, action, ...(action === 'DONE' && { doneDate: localToday() }) }));
  return (
    <section className="form-card quality-tasks">
      <div className="card-head">
        <h2>{t('qtask.title')}</h2>
        {tasks.length > 0 && <span className="num">{t('qtask.progress', { done, total: tasks.length })}</span>}
      </div>
      {editable && tasks.length === 0 && <p className="muted">{t('qtask.hint')}</p>}
      <ul className="tasks">
        {tasks.toSorted((a, b) => Number(a.status === 'DONE') - Number(b.status === 'DONE')).map((k) =>
          editing === k.id ? (
            <li key={k.id}>
              <TaskForm row={row} task={k} onClose={() => setEditing(null)} />
            </li>
          ) : (
            <li key={k.id} className={k.status === 'DONE' ? 'done' : undefined}>
              <div>
                <b>{k.title}</b>
                <small className="muted block">{k.status === 'DONE' ? t('task.doneBy', { name: k.doneByName, date: k.doneDate }) : `${k.assigneeName} · ${k.dueDate}`}</small>
              </div>
              {k.status === 'TODO' && <DaysLeft date={k.dueDate} />}
              {row.status !== 'VOID' && (editable || k.assigneeId === me) && (
                <span className="tags">
                  {k.status === 'DONE' ? (
                    <Button size="small" type="link" onClick={() => void send(k, 'REOPEN')}>
                      {t('task.reopen')}
                    </Button>
                  ) : (
                    <>
                      <Button size="small" type="primary" ghost onClick={() => void send(k, 'DONE')}>
                        {t('task.done')}
                      </Button>
                      {editable && (
                        <>
                          <Button size="small" type="link" onClick={() => setEditing(k.id)}>
                            {t('act.edit')}
                          </Button>
                          <Button size="small" type="link" danger onClick={() => void send(k, 'VOID')}>
                            {t('task.void')}
                          </Button>
                        </>
                      )}
                    </>
                  )}
                </span>
              )}
            </li>
          ),
        )}
      </ul>
      {editable && <TaskForm key={tasks.length} row={row} />}
    </section>
  );
}

function TaskForm({ row, task, onClose }: { row: Row; task?: Row; onClose?: () => void }) {
  const { t } = useI18n();
  const [form] = Form.useForm();
  const [id] = useState(newId);
  const { submit, busy, failure, clearErrors } = useSubmit(form);
  const path = `/quality/cases/${row.id}/tasks`;
  const save = async (v: Row) => {
    const saved = await submit(qualityTaskSchema, v, () => (task ? api('PATCH', `${path}/${task.id}`, { ...v, version: task.version }) : api('POST', path, { ...v, id })));
    if (saved) onClose?.();
  };
  return (
    <Form
      form={form}
      layout="vertical"
      className="task-form"
      initialValues={task ?? { assigneeId: row.assigneeId, dueDate: dayjs().add(7, 'day').format('YYYY-MM-DD') }}
      onValuesChange={clearErrors}
      onFinish={save}
    >
      <FailureAlert code={failure === 'validation' ? null : failure} />
      <div className="task-row">
        <Form.Item name="title" label={t('f.taskTitle')} required>
          <Input maxLength={200} />
        </Form.Item>
        {/* 名称和指派里的分开,免得读屏软件和测试分不清 */}
        <Form.Item name="assigneeId" label={t('qtask.who')} required>
          <SolverSelect who="helpers" />
        </Form.Item>
        <DateItem name="dueDate" label="f.taskDue" required />
        <Form.Item label=" ">
          <span className="tags">
            <Button type="primary" ghost htmlType="submit" loading={busy}>
              {t(task ? 'act.save' : 'task.add')}
            </Button>
            {task && <Button onClick={onClose}>{t('act.cancel')}</Button>}
          </span>
        </Form.Item>
      </div>
    </Form>
  );
}
