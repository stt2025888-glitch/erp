import { useState } from 'react';
import { PlusOutlined } from '@ant-design/icons';
import { App, Button, Form, Input, Modal, Result, Select, Table, Tag } from 'antd';
import { useQuery } from '@tanstack/react-query';
import { BOSS_ROLE, temporaryPasswordSchema, userSchema } from '@erp/shared';
import { api, newId, useCan, useLookups, useMe, type Row } from '../api';
import { FailureAlert, useAction, useSubmit } from '../forms';
import { errorText, localName, useI18n } from '../i18n';
import { PageHead, StatusTag, TitleCell } from '../ui';

const newUserSchema = userSchema.extend(temporaryPasswordSchema.shape);

export function UsersPage() {
  const { t, locale } = useI18n();
  const { modal } = App.useApp();
  const me = useMe().data!;
  const canEdit = useCan()('user.edit');
  const act = useAction();
  const users = useQuery({ queryKey: ['users'], queryFn: () => api<Row[]>('GET', '/users') });
  const [editing, setEditing] = useState<Row | 'new' | null>(null);
  const [resetting, setResetting] = useState<Row | null>(null);
  // 老板账号只有老板能改
  const manageable = (u: Row) => canEdit && (me.isBoss || !u.roles.some((r: Row) => r.code === BOSS_ROLE));

  const toggle = (u: Row) => {
    const run = () => act(() => api('POST', `/users/${u.id}/active`, { version: u.version, active: !u.active }));
    if (!u.active) return void run();
    modal.confirm({
      title: t('ui.deactivateTitle', { name: u.name }),
      okText: t('act.deactivate'),
      okButtonProps: { danger: true },
      onOk: run,
    });
  };

  if (users.error) return <Result status="warning" title={errorText(t, users.error.message)} />;
  return (
    <>
      <PageHead title={t('users')}>
        {canEdit && (
          <Button type="primary" icon={<PlusOutlined />} onClick={() => setEditing('new')}>
            {t('act.new')}
          </Button>
        )}
      </PageHead>
      <div className="panel">
        <Table<Row>
          rowKey="id"
          loading={users.isPending}
          dataSource={users.data}
          pagination={{ pageSize: 20, hideOnSinglePage: true }}
          scroll={{ x: 'max-content' }}
          columns={[
            { title: t('f.personName'), render: (_, u) => <TitleCell title={u.name} sub={u.username} mark /> },
            {
              title: t('f.roles'),
              render: (_, u) => (
                <span className="tags">
                  {u.roles.map((r: Row) => (
                    <Tag key={r.id}>{localName(locale, r)}</Tag>
                  ))}
                </span>
              ),
            },
            {
              title: t('ui.status'),
              render: (_, u) => (
                <span className="tags">
                  <StatusTag active={u.active} />
                  {u.active && u.mustChangePassword && <Tag color="gold">{t('users.temporary')}</Tag>}
                  {u.lockedUntil && Date.parse(u.lockedUntil) > Date.now() && (
                    <Tag color="error">{t('users.locked')}</Tag>
                  )}
                </span>
              ),
            },
            {
              key: 'actions',
              align: 'right',
              render: (_, u) =>
                manageable(u) && (
                  <>
                    <Button type="link" size="small" onClick={() => setEditing(u)}>
                      {t('act.edit')}
                    </Button>
                    {u.id !== me.id && (
                      <>
                        <Button type="link" size="small" onClick={() => setResetting(u)}>
                          {t('act.resetPassword')}
                        </Button>
                        <Button type="link" size="small" danger={u.active} onClick={() => toggle(u)}>
                          {t(u.active ? 'act.deactivate' : 'act.activate')}
                        </Button>
                      </>
                    )}
                  </>
                ),
            },
          ]}
        />
      </div>
      {editing && <UserModal user={editing === 'new' ? null : editing} onClose={() => setEditing(null)} />}
      {resetting && <ResetModal user={resetting} onClose={() => setResetting(null)} />}
    </>
  );
}

function UserModal({ user, onClose }: { user: Row | null; onClose: () => void }) {
  const { t, locale } = useI18n();
  const me = useMe().data!;
  const roles = useLookups().data?.roles ?? [];
  const [form] = Form.useForm();
  const [id] = useState(newId);
  const { submit, busy, failure } = useSubmit(form);
  const current: string[] = user?.roles.map((r: Row) => r.id) ?? [];

  const save = async (values: Row) => {
    const saved = await submit(user ? userSchema : newUserSchema, values, () =>
      user
        ? api('PATCH', `/users/${user.id}`, { ...values, version: user.version })
        : api('POST', '/users', { ...values, id }),
    );
    if (saved) onClose();
  };
  return (
    <Modal
      open
      title={`${t(user ? 'act.edit' : 'act.new')} · ${t('users')}`}
      okText={t('act.save')}
      confirmLoading={busy}
      onOk={() => form.submit()}
      onCancel={onClose}
      mask={{ closable: false }}
    >
      <FailureAlert code={failure} />
      <Form
        form={form}
        layout="vertical"
        onFinish={save}
        initialValues={user ? { username: user.username, name: user.name, roleIds: current } : undefined}
      >
        <Form.Item name="name" label={t('f.personName')} required>
          <Input autoFocus />
        </Form.Item>
        <Form.Item name="username" label={t('f.username')} required>
          <Input autoComplete="off" />
        </Form.Item>
        <Form.Item name="roleIds" label={t('f.roleIds')} required>
          <Select
            mode="multiple"
            disabled={user?.id === me.id}
            options={roles
              .filter((r) => (r.active && (me.isBoss || r.code !== BOSS_ROLE)) || current.includes(r.id))
              .map((r) => ({ value: r.id, label: localName(locale, r) }))}
            showSearch={{ optionFilterProp: 'label' }}
          />
        </Form.Item>
        {!user && (
          <Form.Item name="password" label={t('f.temporaryPassword')} required extra={t('hint.temporaryPassword')}>
            <Input autoComplete="off" />
          </Form.Item>
        )}
      </Form>
    </Modal>
  );
}

function ResetModal({ user, onClose }: { user: Row; onClose: () => void }) {
  const { t } = useI18n();
  const [form] = Form.useForm();
  const { submit, busy, failure } = useSubmit(form);
  const save = async (values: Row) => {
    const saved = await submit(temporaryPasswordSchema, values, () =>
      api('POST', `/users/${user.id}/password`, { ...values, version: user.version }),
    );
    if (saved) onClose();
  };
  return (
    <Modal
      open
      title={`${t('act.resetPassword')} · ${user.name}`}
      okText={t('act.resetPassword')}
      confirmLoading={busy}
      onOk={() => form.submit()}
      onCancel={onClose}
    >
      <FailureAlert code={failure} />
      <Form form={form} layout="vertical" onFinish={save}>
        <Form.Item name="password" label={t('f.temporaryPassword')} required extra={t('hint.temporaryPassword')}>
          <Input autoFocus autoComplete="off" />
        </Form.Item>
      </Form>
    </Modal>
  );
}
