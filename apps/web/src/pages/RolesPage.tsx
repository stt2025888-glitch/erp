import { useState } from 'react';
import { PlusOutlined } from '@ant-design/icons';
import { App, Button, Checkbox, Form, Input, Modal, Result, Table, Tag } from 'antd';
import { useQuery } from '@tanstack/react-query';
import { BOSS_ROLE, PERMISSIONS, roleSchema } from '@erp/shared';
import { api, newId, useCan, type Row } from '../api';
import { FailureAlert, useAction, useSubmit } from '../forms';
import { errorText, localName, useI18n, type Key } from '../i18n';
import { StatusTag } from '../master/MasterPage';

// 'customer.view' → 分组 'customer'、动作 'view'
const GROUPS = Object.entries(Object.groupBy(PERMISSIONS, (p) => p.split('.')[0]!)) as [string, string[]][];

/** 勾选任何权限都自动带上“查看”,否则能改却看不到 */
function PermissionPicker({ value = [], onChange }: { value?: string[]; onChange?: (v: string[]) => void }) {
  const { t } = useI18n();
  const toggle = (permission: string, checked: boolean) => {
    const view = `${permission.split('.')[0]}.view`;
    const next = new Set(value);
    if (checked) next.add(permission).add(view);
    else if (permission === view) for (const p of value) p.startsWith(view.slice(0, -4)) && next.delete(p);
    else next.delete(permission);
    onChange?.(PERMISSIONS.filter((p) => next.has(p)));
  };
  return (
    <div>
      {GROUPS.map(([group, permissions]) => (
        <div className="step" key={group} style={{ alignItems: 'flex-start' }}>
          <span style={{ width: 190, flex: 'none' }}>{t(`perm.${group}` as Key)}</span>
          <span>
            {permissions.map((p) => (
              <Checkbox key={p} checked={value.includes(p)} onChange={(e) => toggle(p, e.target.checked)}>
                {t(`perm.${p.split('.')[1]}` as Key)}
              </Checkbox>
            ))}
          </span>
        </div>
      ))}
    </div>
  );
}

export function RolesPage() {
  const { t, locale } = useI18n();
  const { modal } = App.useApp();
  const canEdit = useCan()('role.edit');
  const act = useAction();
  const roles = useQuery({ queryKey: ['roles'], queryFn: () => api<Row[]>('GET', '/roles') });
  const [editing, setEditing] = useState<Row | 'new' | null>(null);

  const toggle = (r: Row) => {
    const run = () => act(() => api('POST', `/roles/${r.id}/active`, { version: r.version, active: !r.active }));
    if (!r.active) return void run();
    modal.confirm({
      title: t('ui.deactivateTitle', { name: localName(locale, r) }),
      okText: t('act.deactivate'),
      okButtonProps: { danger: true },
      onOk: run,
    });
  };
  const summary = (permissions: string[]) =>
    [...new Set(permissions.map((p) => p.split('.')[0]!))].map((g) => {
      const actions = permissions.filter((p) => p.startsWith(`${g}.`)).map((p) => t(`perm.${p.split('.')[1]}` as Key));
      return (
        <Tag key={g} title={actions.join(', ')} color={permissions.includes(`${g}.edit`) ? 'blue' : undefined}>
          {t(`perm.${g}` as Key)}
        </Tag>
      );
    });

  if (roles.error) return <Result status="warning" title={errorText(t, roles.error.message)} />;
  return (
    <>
      <div className="page-head">
        <h1>{t('roles')}</h1>
        {canEdit && (
          <Button type="primary" icon={<PlusOutlined />} onClick={() => setEditing('new')}>
            {t('act.new')}
          </Button>
        )}
      </div>
      <div className="panel">
        <Table<Row>
          size="small"
          rowKey="id"
          loading={roles.isFetching}
          dataSource={roles.data}
          pagination={false}
          scroll={{ x: 900 }}
          columns={[
            { title: t('f.name'), width: 150, render: (_, r) => <strong>{localName(locale, r)}</strong> },
            { title: t('f.userCount'), width: 100, align: 'right', dataIndex: 'userCount' },
            {
              title: t('f.permissions'),
              render: (_, r) =>
                r.code === BOSS_ROLE ? <span title={t('roles.boss')}>{t('roles.allPermissions')}</span> : summary(r.permissions),
            },
            { title: t('ui.status'), width: 100, render: (_, r) => <StatusTag active={r.active} /> },
            {
              key: 'actions',
              width: 150,
              align: 'right',
              render: (_, r) =>
                canEdit &&
                r.code !== BOSS_ROLE && (
                  <>
                    <Button type="link" size="small" onClick={() => setEditing(r)}>
                      {t('act.edit')}
                    </Button>
                    <Button type="link" size="small" danger={r.active} onClick={() => toggle(r)}>
                      {t(r.active ? 'act.deactivate' : 'act.activate')}
                    </Button>
                  </>
                ),
            },
          ]}
        />
      </div>
      {editing && <RoleModal role={editing === 'new' ? null : editing} onClose={() => setEditing(null)} />}
    </>
  );
}

function RoleModal({ role, onClose }: { role: Row | null; onClose: () => void }) {
  const { t } = useI18n();
  const [form] = Form.useForm();
  const [id] = useState(newId);
  const { submit, busy, failure } = useSubmit(form);
  const save = async (values: Row) => {
    const saved = await submit(roleSchema, values, () =>
      role
        ? api('PATCH', `/roles/${role.id}`, { ...values, version: role.version })
        : api('POST', '/roles', { ...values, id }),
    );
    if (saved) onClose();
  };
  return (
    <Modal
      open
      width={680}
      title={`${t(role ? 'act.edit' : 'act.new')} · ${t('roles')}`}
      okText={t('act.save')}
      confirmLoading={busy}
      onOk={() => form.submit()}
      onCancel={onClose}
      mask={{ closable: false }}
    >
      <FailureAlert code={failure} />
      <Form form={form} layout="vertical" onFinish={save} initialValues={role ?? { permissions: [] }}>
        <Form.Item name="code" label={t('f.code')} required extra={role ? t('hint.immutableCode') : undefined}>
          <Input disabled={role !== null} />
        </Form.Item>
        <Form.Item name="nameZh" label={t('f.nameZh')} required>
          <Input />
        </Form.Item>
        <Form.Item name="nameEn" label={t('f.nameEn')} required>
          <Input />
        </Form.Item>
        <Form.Item name="permissions" label={t('f.permissions')}>
          <PermissionPicker />
        </Form.Item>
      </Form>
    </Modal>
  );
}
