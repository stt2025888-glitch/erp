import { useState } from 'react';
import { CopyOutlined, EditOutlined, PlusOutlined, SafetyOutlined } from '@ant-design/icons';
import { Alert, App, Button, Col, Drawer, Form, Input, Result, Row as GridRow, Skeleton, Table, Tabs, Tag } from 'antd';
import { useQuery } from '@tanstack/react-query';
import { useSearchParams } from 'react-router';
import { BOSS_ROLE, completePermissions, isSensitive, roleSchema, type Permission, type AuditEntry } from '@erp/shared';
import { api, newId, useCan, useMe, type Row } from '../api';
import { AuditTable } from '../AuditTable';
import { FailureAlert, useAction, useSubmit } from '../forms';
import { errorText, isKey, localName, useI18n } from '../i18n';
import { Info, PageHead, Person, StatusTag, TitleCell } from '../ui';
import { compareWithPreset, PermissionPicker, PermissionView, PresetGap, SensitiveAccess } from './permissions';

/** 列表里只写能用哪些资料,能修改的用蓝色 */
function Summary({ permissions }: { permissions: string[] }) {
  const { t } = useI18n();
  if (permissions.includes('*')) return t('roles.allPermissions');
  return (
    <span className="tags">
      {[...new Set(permissions.map((p) => p.split('.')[0]!))].map((subject) => {
        const key = `perm.${subject}`;
        return (
          <Tag key={subject} color={permissions.includes(`${subject}.edit`) ? 'blue' : undefined}>
            {isKey(key) ? t(key) : subject}
          </Tag>
        );
      })}
    </span>
  );
}

export function RolesPage() {
  const { t, locale } = useI18n();
  const canEdit = useCan()('role.edit');
  const [params, setParams] = useSearchParams();
  const roles = useQuery({ queryKey: ['roles'], queryFn: () => api<Row[]>('GET', '/roles') });
  const [copied, setCopied] = useState<Row | null>(null);
  const [who, setWho] = useState(false);
  const open = params.get('open');
  const show = (id: string | null, copy: Row | null = null) => {
    setCopied(copy);
    setParams(id ? { open: id } : {});
  };

  if (roles.error) return <Result status="warning" title={errorText(t, roles.error.message)} />;
  return (
    <>
      <PageHead title={t('roles')} note={roles.data && t('ui.total', { n: roles.data.length })}>
        <Button icon={<SafetyOutlined />} onClick={() => setWho(true)}>
          {t('perm.who')}
        </Button>
        {canEdit && (
          <Button type="primary" icon={<PlusOutlined />} onClick={() => show('new')}>
            {t('act.new')}
          </Button>
        )}
      </PageHead>
      <div className="panel">
        <Table<Row>
          className="clickable"
          rowKey="id"
          loading={roles.isPending}
          dataSource={roles.data}
          pagination={false}
          scroll={{ x: 900 }}
          onRow={(r) => ({ onClick: () => show(r.id) })}
          columns={[
            {
              title: t('f.name'),
              width: 300,
              render: (_, r) => (
                <a
                  href={`?open=${r.id}`}
                  onClick={(e) => {
                    if (e.metaKey || e.ctrlKey) return e.stopPropagation();
                    e.preventDefault();
                  }}
                >
                  <TitleCell title={localName(locale, r)} sub={r.description || r.code} />
                </a>
              ),
            },
            { title: t('f.permissions'), render: (_, r) => {
              const gap = canEdit && r.active && compareWithPreset(r as never, roles.data as never);
              return (
                <>
                  <Summary permissions={r.permissions} />
                  {gap && <small className="rate-stale block">{t('roles.fewer', { name: localName(locale, gap.preset as never), n: gap.missing.length })}</small>}
                </>
              );
            } },
            { title: t('f.userCount'), width: 100, align: 'right', dataIndex: 'userCount' },
            { title: t('ui.status'), width: 100, render: (_, r) => <StatusTag active={r.active} /> },
          ]}
        />
      </div>
      <Drawer open={who} size={820} title={t('perm.who')} onClose={() => setWho(false)}>
        {who && roles.data && <SensitiveAccess roles={roles.data} />}
      </Drawer>
      {open && (
        <RoleDrawer
          key={`${open}${copied?.id ?? ''}`}
          role={open === 'new' ? null : (roles.data?.find((r) => r.id === open) ?? undefined)}
          loading={roles.isPending}
          roles={roles.data ?? []}
          refetch={roles.refetch}
          copied={copied}
          onCopy={(r) => show('new', r)}
          onClose={() => show(null)}
        />
      )}
    </>
  );
}

/** role:null 是新建,undefined 是还没载入或找不到 */
function RoleDrawer({
  role,
  loading,
  roles,
  refetch,
  copied,
  onCopy,
  onClose,
}: {
  role: Row | null | undefined;
  loading: boolean;
  roles: Row[];
  refetch: () => Promise<{ data?: Row[] }>;
  copied: Row | null;
  onCopy: (role: Row) => void;
  onClose: () => void;
}) {
  const { t, locale } = useI18n();
  const { modal } = App.useApp();
  const me = useMe().data!;
  const can = useCan();
  const act = useAction();
  const [form] = Form.useForm();
  const [id] = useState(newId);
  const { submit, busy, failure, clearFailure, clearErrors } = useSubmit(form);
  // 正在编辑的那一版。别人在这期间改过,保存时会提示,不会覆盖
  const [editing, setEditing] = useState<Row | null>(role === null ? { permissions: [], ...copyOf(copied) } : null);
  const [dirty, setDirty] = useState(false);

  function copyOf(source: Row | null) {
    if (!source) return null;
    return {
      nameZh: t('roles.copyName', { name: source.nameZh }),
      nameEn: t('roles.copyName', { name: source.nameEn }),
      description: source.description,
      permissions: source.permissions,
    };
  }

  const own = role?.users.some((u: Row) => u.id === me.id) && !me.isBoss;
  const editable = role && can('role.edit') && role.code !== BOSS_ROLE && !own && (me.isBoss || !role.restricted);

  const save = async (values: Row) => {
    const saved = await submit(roleSchema, { ...values, code: values.code ?? editing!.code }, () =>
      role
        ? api('PATCH', `/roles/${role.id}`, { ...values, version: editing!.version })
        : api('POST', '/roles', { ...values, id }),
    );
    if (!saved) return;
    if (role) stop();
    else onClose();
  };
  const stop = () => {
    clearFailure();
    setDirty(false);
    setEditing(null);
  };
  const reload = async () => {
    const fresh = (await refetch()).data?.find((x) => x.id === role!.id);
    if (!fresh) return;
    clearFailure();
    setDirty(false);
    form.setFieldsValue(fresh);
    setEditing(fresh);
  };
  const leave = (then: () => void) => {
    if (!dirty) return then();
    modal.confirm({
      title: t('ui.unsavedTitle'),
      content: t('ui.unsavedText'),
      okText: t('act.discard'),
      cancelText: t('act.continue'),
      okButtonProps: { danger: true },
      onOk: then,
    });
  };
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

  const ticked: Permission[] | undefined = Form.useWatch('permissions', form);
  /** 不是老板的人勾不了敏感权限,就不列 */
  const gapOf = (r: Row) => {
    const gap = compareWithPreset(r as never, roles as never);
    const missing = gap?.missing.filter((p) => me.isBoss || !isSensitive(p)) ?? [];
    return gap && missing.length ? { preset: gap.preset as never, missing } : null;
  };

  const edit = editing && (
    <>
      <FailureAlert code={failure} onReload={role ? () => void reload() : undefined} />
      <Form
        form={form}
        layout="vertical"
        onFinish={save}
        initialValues={editing}
        onValuesChange={(changed: Row) => {
          setDirty(true);
          clearErrors(changed);
        }}
      >
        <section className="form-card">
          <h2>{t('sec.basic')}</h2>
          <GridRow gutter={16}>
            <Col xs={24} md={8}>
              <Form.Item name="code" label={t('f.code')} required>
                <Input disabled={role !== null} />
              </Form.Item>
            </Col>
            <Col xs={24} md={8}>
              <Form.Item name="nameZh" label={t('f.nameZh')} required>
                <Input />
              </Form.Item>
            </Col>
            <Col xs={24} md={8}>
              <Form.Item name="nameEn" label={t('f.nameEn')} required>
                <Input />
              </Form.Item>
            </Col>
            <Col span={24}>
              <Form.Item name="description" label={t('f.description')}>
                <Input />
              </Form.Item>
            </Col>
          </GridRow>
        </section>
        <section className="form-card">
          <h2>{t('f.permissions')}</h2>
          <p className="permission-note">{t('roles.sensitiveHint')}</p>
          {role && (
            <PresetGap
              gap={gapOf({ ...role, permissions: ticked ?? editing.permissions })}
              onAdd={(missing) => {
                const now: Permission[] = form.getFieldValue('permissions');
                form.setFieldValue('permissions', completePermissions([...now, ...missing]));
                setDirty(true);
              }}
            />
          )}
          <Form.Item name="permissions">
            <PermissionPicker isBoss={me.isBoss} />
          </Form.Item>
        </section>
      </Form>
    </>
  );

  const view = role && (
    <>
      {can('role.edit') && !editable && role.code !== BOSS_ROLE && (
        <Alert type="info" showIcon title={t(own ? 'roles.own' : 'roles.restricted')} style={{ marginBottom: 16 }} />
      )}
      <section className="form-card">
        <h2>{t('sec.basic')}</h2>
        <dl className="infos">
          <Info label={t('f.code')}>{role.code}</Info>
          <Info label={t('f.nameZh')}>{role.nameZh}</Info>
          <Info label={t('f.nameEn')}>{role.nameEn}</Info>
          <Info label={t('f.description')} wide>
            {role.description}
          </Info>
        </dl>
      </section>
      <section className="form-card">
        <h2>{t('f.permissions')}</h2>
        {can('role.edit') && <PresetGap gap={gapOf(role)} />}
        <PermissionView permissions={role.permissions} />
      </section>
    </>
  );

  return (
    <Drawer
      open
      size={820}
      className="record-drawer"
      onClose={() => leave(onClose)}
      mask={{ closable: !dirty }}
      title={role ? localName(locale, role) : role === null ? `${t('act.new')} · ${t('roles')}` : t('roles')}
      extra={role && <StatusTag active={role.active} />}
      footer={
        editing ? (
          <div className="drawer-foot">
            <Button onClick={() => leave(role ? stop : onClose)}>{t('act.cancel')}</Button>
            <Button type="primary" loading={busy} onClick={() => form.submit()}>
              {t('act.save')}
            </Button>
          </div>
        ) : (
          role &&
          can('role.edit') && (
            <div className="drawer-foot">
              {editable && (
                <Button className="first" danger={role.active} onClick={() => toggle(role)}>
                  {t(role.active ? 'act.deactivate' : 'act.activate')}
                </Button>
              )}
              {role.code !== BOSS_ROLE && (me.isBoss || !role.restricted) && (
                <Button icon={<CopyOutlined />} onClick={() => onCopy(role)}>
                  {t('roles.copy')}
                </Button>
              )}
              {editable && (
                <Button type="primary" icon={<EditOutlined />} onClick={() => setEditing(role)}>
                  {t('act.edit')}
                </Button>
              )}
            </div>
          )
        )
      }
    >
      {role === undefined ? (
        loading ? <Skeleton active /> : <Result status="warning" title={errorText(t, 'notFound')} />
      ) : editing ? (
        edit
      ) : (
        <Tabs
          items={[
            { key: 'details', label: t('ui.details'), children: view },
            {
              key: 'members',
              label: `${t('roles.members')} ${role!.userCount}`,
              children: (
                <section className="form-card">
                  <h2>{t('roles.members')}</h2>
                  {role!.userCount === 0 && <p className="permission-note">{t('roles.noMembers')}</p>}
                  <div className="members">
                    {role!.users.map((u: Row) => (
                      <span key={u.id}>
                        <Person name={u.name} />
                        <small className="muted">{u.username}</small>
                        {!u.active && <StatusTag active={false} />}
                      </span>
                    ))}
                  </div>
                </section>
              ),
            },
            { key: 'history', label: t('ui.history'), children: <History path={`/roles/${role!.id}/history`} /> },
          ]}
        />
      )}
    </Drawer>
  );
}

export function History({ path }: { path: string }) {
  const history = useQuery({ queryKey: ['history', path], queryFn: () => api<AuditEntry[]>('GET', path) });
  return (
    <div className="panel">
      <AuditTable entries={history.data} loading={history.isPending} single />
    </div>
  );
}
