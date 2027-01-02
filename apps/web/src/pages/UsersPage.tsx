import { useState } from 'react';
import { DownOutlined, EditOutlined, PlusOutlined, SearchOutlined } from '@ant-design/icons';
import {
  Alert,
  App,
  Button,
  Col,
  DatePicker,
  Drawer,
  Dropdown,
  Form,
  Input,
  Modal,
  Result,
  Row as GridRow,
  Segmented,
  Select,
  Skeleton,
  Table,
  Tabs,
  Tag,
} from 'antd';
import dayjs from 'dayjs';
import { useQuery } from '@tanstack/react-query';
import { useSearchParams } from 'react-router';
import { GRANT_DAYS, GRANTABLE, grantSchema, handoverSchema, temporaryPasswordSchema, userSchema, type Permission } from '@erp/shared';
import { api, newId, useCan, useLookups, useMe, type Row } from '../api';
import { FailureAlert, useAction, useSubmit } from '../forms';
import { errorText, localName, permissionText, useI18n } from '../i18n';
import { SourceSelect } from '../master/fields';
import { EmptyList, Info, PageHead, StatusTag, TitleCell } from '../ui';
import { PermissionView } from './permissions';
import { History } from './RolesPage';

const newUserSchema = userSchema.extend(temporaryPasswordSchema.shape);
const isLocked = (u: Row) => u.lockedUntil !== null && Date.parse(u.lockedUntil) > Date.now();
const time = (at: string) => dayjs(at).format('YYYY-MM-DD HH:mm');

function UserStatus({ user }: { user: Row }) {
  const { t } = useI18n();
  return (
    <span className="tags">
      <StatusTag active={user.active} />
      {user.active && user.mustChangePassword && <Tag color="gold">{t('users.temporary')}</Tag>}
      {isLocked(user) && <Tag color="error">{t('users.locked')}</Tag>}
    </span>
  );
}

function RoleTags({ roles }: { roles: Row[] }) {
  const { locale } = useI18n();
  return (
    <span className="tags">
      {roles.map((r) => (
        <Tag key={r.id}>{localName(locale, r)}</Tag>
      ))}
    </span>
  );
}

export function UsersPage() {
  const { t, locale } = useI18n();
  const canEdit = useCan()('user.edit');
  const lookups = useLookups().data;
  const users = useQuery({ queryKey: ['users'], queryFn: () => api<Row[]>('GET', '/users') });
  const [params, setParams] = useSearchParams();
  const change = (values: Record<string, string | null | undefined>) =>
    setParams((previous) => {
      const next = new URLSearchParams(previous);
      for (const [name, value] of Object.entries(values)) {
        if (value) next.set(name, value);
        else next.delete(name);
      }
      return next;
    });

  const open = params.get('open');
  const q = (params.get('q') ?? '').trim().toLowerCase();
  const department = params.get('departmentId');
  const role = params.get('role');
  const active = params.get('active') ?? 'true';
  const shown = users.data?.filter(
    (u) =>
      (active === 'all' || String(u.active) === active) &&
      (!department || u.departmentId === department) &&
      (!role || u.roles.some((r: Row) => r.id === role)) &&
      [u.name, u.username, u.phone, u.email].some((x: string) => x.toLowerCase().includes(q)),
  );

  if (users.error) return <Result status="warning" title={errorText(t, users.error.message)} />;
  return (
    <>
      <PageHead title={t('users')} note={shown && t('ui.total', { n: shown.length })}>
        {canEdit && (
          <Button type="primary" icon={<PlusOutlined />} onClick={() => change({ open: 'new' })}>
            {t('act.new')}
          </Button>
        )}
      </PageHead>
      <div className="panel">
        <div className="panel-tools">
          <Input
            allowClear
            prefix={<SearchOutlined style={{ color: '#a3b0be' }} />}
            placeholder={t('users.search')}
            aria-label={t('ui.search')}
            style={{ width: 280 }}
            value={params.get('q') ?? ''}
            onChange={(e) => change({ q: e.target.value })}
          />
          <SourceSelect
            source={{ lookup: 'departments', by: 'id' }}
            includeInactive
            allowClear
            placeholder={t('f.departmentId')}
            style={{ minWidth: 150 }}
            value={department}
            onChange={(v) => change({ departmentId: v })}
          />
          <Select
            allowClear
            placeholder={t('f.roles')}
            style={{ minWidth: 150 }}
            value={role ?? undefined}
            onChange={(v?: string) => change({ role: v })}
            options={lookups?.roles.map((r) => ({ value: r.id, label: localName(locale, r) }))}
          />
          <Segmented
            className="push"
            aria-label={t('ui.status')}
            value={active}
            onChange={(v) => change({ active: v === 'true' ? null : v })}
            options={[
              { value: 'true', label: t('ui.active') },
              { value: 'false', label: t('ui.inactive') },
              { value: 'all', label: t('ui.all') },
            ]}
          />
        </div>
        <Table<Row>
          className="clickable"
          rowKey="id"
          loading={users.isPending}
          dataSource={shown}
          pagination={{ pageSize: 20, hideOnSinglePage: true, showSizeChanger: false }}
          scroll={{ x: 'max-content' }}
          onRow={(u) => ({ onClick: () => change({ open: u.id }) })}
          locale={{ emptyText: shown && <EmptyList name={t('users')} filtered onClear={() => setParams({})} /> }}
          columns={[
            {
              title: t('f.personName'),
              render: (_, u) => (
                <a
                  href={`?open=${u.id}`}
                  onClick={(e) => {
                    if (e.metaKey || e.ctrlKey) return e.stopPropagation();
                    e.preventDefault();
                  }}
                >
                  <TitleCell title={u.name} sub={u.username} mark />
                </a>
              ),
            },
            { title: t('f.departmentId'), render: (_, u) => u.department && localName(locale, u.department) },
            { title: t('f.roles'), render: (_, u) => <RoleTags roles={u.roles} /> },
            {
              title: t('f.customerCount'),
              align: 'right',
              render: (_, u) => u.customerCount > 0 && <span className="num">{u.customerCount}</span>,
            },
            {
              title: t('f.lastLoginAt'),
              render: (_, u) =>
                u.lastLoginAt ? (
                  <span className="num nowrap">{time(u.lastLoginAt)}</span>
                ) : (
                  <span className="muted">{t('users.neverLoggedIn')}</span>
                ),
            },
            { title: t('ui.status'), render: (_, u) => <UserStatus user={u} /> },
          ]}
        />
      </div>
      {open && (
        <UserDrawer
          key={open}
          user={open === 'new' ? null : (users.data?.find((u) => u.id === open) ?? undefined)}
          loading={users.isPending}
          refetch={users.refetch}
          onClose={() => change({ open: null })}
        />
      )}
    </>
  );
}

/** user:null 是新建,undefined 是还没载入或找不到 */
function UserDrawer({
  user,
  loading,
  refetch,
  onClose,
}: {
  user: Row | null | undefined;
  loading: boolean;
  refetch: () => Promise<{ data?: Row[] }>;
  onClose: () => void;
}) {
  const { t, locale } = useI18n();
  const { modal } = App.useApp();
  const me = useMe().data!;
  const can = useCan();
  const act = useAction();
  const roles = useLookups().data?.roles ?? [];
  const [form] = Form.useForm();
  const [id] = useState(newId);
  const { submit, busy, failure, clearFailure, clearErrors } = useSubmit(form);
  // 正在编辑的那一版。别人在这期间改过,保存时会提示,不会覆盖
  const [editing, setEditing] = useState<Row | null>(user === null ? {} : null);
  const [dirty, setDirty] = useState(false);
  const [dialog, setDialog] = useState<'password' | 'handover' | 'grant' | null>(null);

  const self = user?.id === me.id;
  const editable = user && can('user.edit') && (me.isBoss || self || !user.restricted);
  const current: string[] = editing?.roles?.map((r: Row) => r.id) ?? [];
  const formValues = (u: Row) => ({ ...u, roleIds: u.roles?.map((r: Row) => r.id) });

  const save = async (values: Row) => {
    const saved = await submit(user ? userSchema : newUserSchema, values, () =>
      user
        ? api('PATCH', `/users/${user.id}`, { ...values, version: editing!.version })
        : api('POST', '/users', { ...values, id }),
    );
    if (!saved) return;
    if (user) stop();
    else onClose();
  };
  const stop = () => {
    clearFailure();
    setDirty(false);
    setEditing(null);
  };
  const reload = async () => {
    const fresh = (await refetch()).data?.find((x) => x.id === user!.id);
    if (!fresh) return;
    clearFailure();
    setDirty(false);
    form.setFieldsValue(formValues(fresh));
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
  const toggle = (u: Row) => {
    const run = () => act(() => api('POST', `/users/${u.id}/active`, { version: u.version, active: !u.active }));
    if (!u.active) return void run();
    modal.confirm({
      title: t('ui.deactivateTitle', { name: u.name }),
      content: u.customerCount || u.inquiryCount ? t('users.deactivateCustomers', { n: u.customerCount, m: u.inquiryCount }) : t('users.deactivateText'),
      okText: t('act.deactivate'),
      okButtonProps: { danger: true },
      onOk: run,
    });
  };
  const forceLogout = (u: Row) =>
    modal.confirm({
      title: t('users.forceLogoutTitle', { name: u.name }),
      content: t('users.forceLogoutText'),
      okText: t('users.forceLogout'),
      onOk: () => act(() => api('POST', `/users/${u.id}/logout`)),
    });

  const more = !user
    ? []
    : [
        ...((user.customerCount > 0 || user.inquiryCount > 0) && can('customer.edit') && can('customer.viewAll')
          ? [{ key: 'handover', label: t('users.handover'), onClick: () => setDialog('handover') }]
          : []),
        ...(me.isBoss && !self && user.active && !user.roles.some((r: Row) => r.permissions.includes('*')) ? [{ key: 'grant', label: t('grant.title'), onClick: () => setDialog('grant') }] : []),
        ...(editable && !self
          ? [
              ...(isLocked(user)
                ? [{ key: 'unlock', label: t('users.unlock'), onClick: () => void act(() => api('POST', `/users/${user.id}/unlock`)) }]
                : []),
              { key: 'password', label: t('act.resetPassword'), onClick: () => setDialog('password') },
              { key: 'logout', label: t('users.forceLogout'), onClick: () => forceLogout(user) },
            ]
          : []),
      ];

  const edit = editing && (
    <>
      <FailureAlert code={failure} onReload={user ? () => void reload() : undefined} />
      <Form
        form={form}
        layout="vertical"
        onFinish={save}
        initialValues={formValues(editing)}
        onValuesChange={(changed: Row) => {
          setDirty(true);
          clearErrors(changed);
        }}
      >
        <section className="form-card">
          <h2>{t('sec.basic')}</h2>
          <GridRow gutter={16}>
            <Col xs={24} md={12}>
              <Form.Item name="name" label={t('f.personName')} required>
                <Input autoFocus />
              </Form.Item>
            </Col>
            <Col xs={24} md={12}>
              <Form.Item name="username" label={t('f.username')} required>
                <Input autoComplete="off" />
              </Form.Item>
            </Col>
            <Col xs={24} md={12}>
              <Form.Item name="departmentId" label={t('f.departmentId')}>
                <SourceSelect source={{ lookup: 'departments', by: 'id' }} allowClear disabled={self && !me.isBoss} />
              </Form.Item>
            </Col>
            <Col xs={24} md={12}>
              <Form.Item name="phone" label={t('f.phone')}>
                <Input autoComplete="off" />
              </Form.Item>
            </Col>
            <Col xs={24} md={12}>
              <Form.Item name="email" label={t('f.email')}>
                <Input autoComplete="off" />
              </Form.Item>
            </Col>
            {!user && (
              <Col xs={24} md={12}>
                <Form.Item name="password" label={t('f.temporaryPassword')} required extra={t('hint.temporaryPassword')}>
                  <Input autoComplete="off" />
                </Form.Item>
              </Col>
            )}
            <Col span={24}>
              <Form.Item name="roleIds" label={t('f.roleIds')} required>
                <Select
                  mode="multiple"
                  disabled={self}
                  options={roles
                    .filter((r) => (r.active && (me.isBoss || !r.restricted)) || current.includes(r.id))
                    .map((r) => ({ value: r.id, label: localName(locale, r) }))}
                  showSearch={{ optionFilterProp: 'label' }}
                />
              </Form.Item>
            </Col>
          </GridRow>
        </section>
      </Form>
    </>
  );

  const inForce = (g: Row) => Date.parse(g.startsAt) <= Date.now();
  const grants: Row[] = user?.grants ?? [];
  const granted = [...new Set<string>([...(user?.roles ?? []), ...grants.filter(inForce)].flatMap((r: Row) => r.permissions))];
  const view = user && (
    <>
      {can('user.edit') && !editable && (
        <Alert type="info" showIcon title={t('users.restricted')} style={{ marginBottom: 16 }} />
      )}
      <section className="form-card">
        <h2>{t('sec.basic')}</h2>
        <dl className="infos">
          <Info label={t('f.username')}>{user.username}</Info>
          <Info label={t('f.departmentId')}>{user.department && localName(locale, user.department)}</Info>
          <Info label={t('f.phone')}>{user.phone}</Info>
          <Info label={t('f.email')}>{user.email}</Info>
          <Info label={t('f.customerCount')}>{user.customerCount || null}</Info>
          <Info label={t('f.inquiryCount')}>{user.inquiryCount || null}</Info>
          <Info label={t('f.lastLoginAt')}>{user.lastLoginAt ? time(user.lastLoginAt) : t('users.neverLoggedIn')}</Info>
          <Info label={t('f.roles')} wide>
            <RoleTags roles={user.roles} />
          </Info>
        </dl>
      </section>
      {grants.length > 0 && (
        <section className="form-card">
          <h2>{t('grant.title')}</h2>
          {grants.map((g) => (
            <div className="permission-row who-row" key={g.id}>
              <span>
                <span className="num">{`${time(g.startsAt)} – ${time(g.endsAt)}`}</span>
                <small className="block muted">{[inForce(g) ? t('grant.now') : t('grant.later'), g.createdByName, g.note].filter(Boolean).join(' · ')}</small>
              </span>
              <span>
                {g.permissions.map((p: Permission) => (
                  <Tag key={p}>{permissionText(t, p)}</Tag>
                ))}
                {me.isBoss && (
                  <Button type="link" size="small" danger onClick={() => modal.confirm({ title: t('grant.stopAsk', { name: user.name }), okText: t('grant.stop'), okButtonProps: { danger: true }, onOk: () => act(() => api('POST', `/users/${user.id}/grants/${g.id}/stop`)) })}>
                    {t('grant.stop')}
                  </Button>
                )}
              </span>
            </div>
          ))}
        </section>
      )}
      <section className="form-card">
        <h2>{t('users.effective')}</h2>
        <p className="permission-note">{t('users.effectiveText')}</p>
        <PermissionView
          permissions={granted}
          source={(p) =>
            t('roles.fromRoles', {
              names: [...user.roles.filter((r: Row) => r.permissions.includes(p)).map((r: Row) => localName(locale, r)), ...(grants.some((g) => inForce(g) && g.permissions.includes(p)) ? [t('grant.title')] : [])]
                .join(t('ui.comma')),
            })
          }
        />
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
      title={user ? user.name : user === null ? `${t('act.new')} · ${t('users')}` : t('users')}
      extra={user && <UserStatus user={user} />}
      footer={
        editing ? (
          <div className="drawer-foot">
            <Button onClick={() => leave(user ? stop : onClose)}>{t('act.cancel')}</Button>
            <Button type="primary" loading={busy} onClick={() => form.submit()}>
              {t('act.save')}
            </Button>
          </div>
        ) : (
          user &&
          (editable || more.length > 0) && (
            <div className="drawer-foot">
              {editable && !self && (
                <Button className="first" danger={user.active} onClick={() => toggle(user)}>
                  {t(user.active ? 'act.deactivate' : 'act.activate')}
                </Button>
              )}
              {more.length > 0 && (
                <Dropdown trigger={['click']} menu={{ items: more }}>
                  <Button icon={<DownOutlined />} iconPlacement="end">
                    {t('users.more')}
                  </Button>
                </Dropdown>
              )}
              {editable && (
                <Button type="primary" icon={<EditOutlined />} onClick={() => setEditing(user)}>
                  {t('act.edit')}
                </Button>
              )}
            </div>
          )
        )
      }
    >
      {user === undefined ? (
        loading ? <Skeleton active /> : <Result status="warning" title={errorText(t, 'notFound')} />
      ) : editing ? (
        edit
      ) : (
        <Tabs
          items={[
            { key: 'details', label: t('ui.details'), children: view },
            { key: 'logins', label: t('users.logins'), children: <Logins id={user!.id} /> },
            { key: 'history', label: t('ui.history'), children: <History path={`/users/${user!.id}/history`} /> },
          ]}
        />
      )}
      {dialog === 'grant' && <GrantModal user={user!} onClose={() => setDialog(null)} />}
      {dialog === 'password' && <ResetModal user={user!} onClose={() => setDialog(null)} />}
      {dialog === 'handover' && <HandoverModal user={user!} onClose={() => setDialog(null)} />}
    </Drawer>
  );
}

/** 浏览器自报的名称很长,只写人看得懂的部分 */
const device = (agent: string) => {
  const pick = (names: [RegExp, string][]) => names.find(([pattern]) => pattern.test(agent))?.[1];
  const browser = pick([[/Edg/, 'Edge'], [/Firefox/, 'Firefox'], [/Chrome/, 'Chrome'], [/Safari/, 'Safari']]);
  const system = pick([[/Windows/, 'Windows'], [/Android/, 'Android'], [/iPhone|iPad/, 'iOS'], [/Mac OS/, 'macOS'], [/Linux/, 'Linux']]);
  return [browser, system].filter(Boolean).join(' · ') || agent.slice(0, 40);
};

function Logins({ id }: { id: string }) {
  const { t } = useI18n();
  const logins = useQuery({
    queryKey: ['users', id, 'logins'],
    queryFn: () => api<{ online: number; items: Row[] }>('GET', `/users/${id}/logins`),
  });
  return (
    <>
      <p className="permission-note">{logins.data && t('users.online', { n: logins.data.online })}</p>
      <div className="panel">
        <Table<Row>
          size="small"
          rowKey="id"
          loading={logins.isPending}
          dataSource={logins.data?.items}
          pagination={false}
          columns={[
            { title: t('f.at'), width: 160, render: (_, r) => <span className="num nowrap">{time(r.at)}</span> },
            {
              title: t('f.result'),
              width: 120,
              render: (_, r) => (
                <span className={`act ${r.success ? 'act-ACTIVATE' : 'act-LOCKED'}`}>
                  {t(r.success ? 'users.loginOk' : 'users.loginFailed')}
                </span>
              ),
            },
            { title: t('f.device'), render: (_, r) => <span title={r.userAgent}>{device(r.userAgent)}</span> },
            { title: t('f.ip'), width: 180, render: (_, r) => <span className="num">{r.ip.replace(/^::ffff:/, '')}</span> },
          ]}
        />
      </div>
    </>
  );
}

/** 临时授权:选几项权限和到哪天为止。到时间自动失效,不用记得收回 */
function GrantModal({ user, onClose }: { user: Row; onClose: () => void }) {
  const { t } = useI18n();
  const [form] = Form.useForm();
  const [id] = useState(newId);
  const { submit, busy, failure, clearErrors } = useSubmit(form);
  const has = new Set<string>([...user.roles, ...user.grants].flatMap((r: Row) => r.permissions));
  const options = GRANTABLE.filter((p) => !has.has(p)).map((p) => ({ value: p, label: permissionText(t, p) }));
  const save = async (v: Row) => {
    const body = {
      id,
      permissions: v.permissions,
      note: v.note,
      startsAt: v.from && v.from.isAfter(dayjs()) ? v.from.startOf('day').toISOString() : new Date().toISOString(),
      endsAt: v.endsAt?.endOf('day').toISOString(),
    };
    if (await submit(grantSchema, body, () => api('POST', `/users/${user.id}/grants`, body))) onClose();
  };
  return (
    <Modal open title={`${t('grant.title')} · ${user.name}`} okText={t('grant.give')} confirmLoading={busy} onOk={() => form.submit()} onCancel={onClose}>
      <FailureAlert code={failure === 'validation' ? null : failure} />
      <p className="muted">{t('grant.hint')}</p>
      <Form form={form} layout="vertical" onFinish={save} onValuesChange={clearErrors} initialValues={{ from: dayjs(), permissions: [] }}>
        <Form.Item name="permissions" label={t('grant.what')} required>
          <Select mode="multiple" options={options} showSearch={{ optionFilterProp: 'label' }} />
        </Form.Item>
        <GridRow gutter={16}>
          <Col span={12}>
            <Form.Item name="from" label={t('grant.from')}>
              <DatePicker allowClear={false} style={{ width: '100%' }} disabledDate={(d) => d.isBefore(dayjs(), 'day')} />
            </Form.Item>
          </Col>
          <Col span={12}>
            <Form.Item name="endsAt" label={t('grant.to')} required extra={t('grant.toHint')}>
              <DatePicker style={{ width: '100%' }} disabledDate={(d) => d.isBefore(dayjs(), 'day') || d.isAfter(dayjs().add(GRANT_DAYS, 'day'))} />
            </Form.Item>
          </Col>
        </GridRow>
        <Form.Item name="note" label={t('f.note')}>
          <Input maxLength={500} placeholder={t('grant.noteExample')} />
        </Form.Item>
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

function HandoverModal({ user, onClose }: { user: Row; onClose: () => void }) {
  const { t } = useI18n();
  const [form] = Form.useForm();
  const { submit, busy, failure } = useSubmit(form);
  const save = async (values: Row) => {
    if (await submit(handoverSchema, values, () => api('POST', `/users/${user.id}/handover`, values))) onClose();
  };
  return (
    <Modal
      open
      title={`${t('users.handover')} · ${user.name}`}
      okText={t('users.handover')}
      confirmLoading={busy}
      onOk={() => form.submit()}
      onCancel={onClose}
    >
      <FailureAlert code={failure} />
      <p>{t('users.handoverText', { name: user.name, n: user.customerCount, m: user.inquiryCount })}</p>
      <Form form={form} layout="vertical" onFinish={save}>
        <Form.Item name="toUserId" label={t('f.toUserId')} required>
          <SourceSelect source={{ lookup: 'users', by: 'id', filter: (o) => o.id !== user.id && o.canOwnCustomers === true }} />
        </Form.Item>
      </Form>
    </Modal>
  );
}
