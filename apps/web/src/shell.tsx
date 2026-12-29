import { useEffect, useMemo, useState } from 'react';
import {
  AppstoreOutlined,
  GlobalOutlined,
  HomeOutlined,
  MenuOutlined,
  SettingOutlined,
  TeamOutlined,
  ToolOutlined,
  UserOutlined,
} from '@ant-design/icons';
import { Button, Dropdown, Grid, Layout, Menu, Result, Spin } from 'antd';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Link, Route, Routes, useLocation, useNavigate } from 'react-router';
import { can, RESOURCE_KEYS, RESOURCES, type Permission } from '@erp/shared';
import { api, ApiFailure, useMe, type Row } from './api';
import { errorText, localName, useI18n, type Key } from './i18n';
import { MasterPage } from './master/MasterPage';
import { ChangePassword, Login, Setup } from './pages/gate';
import { AuditPage } from './pages/AuditPage';
import { CompanyPage } from './pages/CompanyPage';
import { HomePage } from './pages/HomePage';
import { RolesPage } from './pages/RolesPage';
import { UsersPage } from './pages/UsersPage';

interface Page {
  key: Key;
  permission: Permission;
  element: React.ReactNode;
}

const master = (key: (typeof RESOURCE_KEYS)[number]): Page => ({
  key,
  permission: `${RESOURCES[key].permission}.view`,
  element: <MasterPage key={key} resource={key} />,
});

/** 菜单和页面的唯一清单。新模块在这里加一组 */
const MENU: { group: Key; icon: React.ReactNode; pages: Page[] }[] = [
  { group: 'nav.partners', icon: <TeamOutlined />, pages: [master('customers'), master('suppliers')] },
  {
    group: 'nav.goods',
    icon: <AppstoreOutlined />,
    pages: [master('products'), master('warehouses'), master('locations')],
  },
  {
    group: 'nav.settings',
    icon: <ToolOutlined />,
    pages: [
      master('exchange-rates'),
      master('currencies'),
      master('units'),
      master('ports'),
      master('payment-terms'),
      master('bank-accounts'),
      { key: 'company', permission: 'company.view', element: <CompanyPage /> },
    ],
  },
  {
    group: 'nav.system',
    icon: <SettingOutlined />,
    pages: [
      { key: 'users', permission: 'user.view', element: <UsersPage /> },
      { key: 'roles', permission: 'role.view', element: <RolesPage /> },
      { key: 'audit', permission: 'audit.view', element: <AuditPage /> },
    ],
  },
];

const Centered = ({ children }: { children: React.ReactNode }) => (
  <div style={{ height: '100%', display: 'grid', placeItems: 'center' }}>{children}</div>
);

/** 依次判断:要不要首次设置 → 有没有登录 → 是不是临时密码 → 进入系统 */
export function Root() {
  const { t, setLocale } = useI18n();
  const setup = useQuery({
    queryKey: ['setup'],
    queryFn: () => api<{ needed: boolean; currencies: Row[] }>('GET', '/setup'),
  });
  const me = useMe();
  const savedLocale = me.data?.locale;
  useEffect(() => {
    if (savedLocale) setLocale(savedLocale);
  }, [savedLocale, setLocale]);

  const error = setup.error ?? (me.error instanceof ApiFailure && me.error.status !== 401 ? me.error : null);
  if (error) {
    return (
      <Centered>
        <Result
          status="warning"
          title={errorText(t, error.message)}
          extra={
            <Button type="primary" onClick={() => void Promise.all([setup.refetch(), me.refetch()])}>
              {t('act.retry')}
            </Button>
          }
        />
      </Centered>
    );
  }
  if (!setup.data || me.isPending) return <Centered><Spin size="large" /></Centered>;
  if (setup.data?.needed) return <Setup currencies={setup.data.currencies} />;
  if (!me.data) return <Login />;
  if (me.data.mustChangePassword) return <ChangePassword forced />;
  return <Shell />;
}

function Shell() {
  const { t, locale, setLocale } = useI18n();
  const me = useMe().data!;
  const queryClient = useQueryClient();
  const navigate = useNavigate();
  const { pathname } = useLocation();
  const wide = Grid.useBreakpoint().lg ?? true;
  const [collapsed, setCollapsed] = useState(false);
  const [passwordOpen, setPasswordOpen] = useState(false);
  useEffect(() => setCollapsed(!wide), [wide]);

  const groups = useMemo(
    () =>
      MENU.map((g) => ({ ...g, pages: g.pages.filter((p) => can(me.permissions, p.permission)) })).filter(
        (g) => g.pages.length > 0,
      ),
    [me.permissions],
  );
  const pages = groups.flatMap((g) => g.pages);
  const current = pages.find((p) => pathname === `/${p.key}`);
  useEffect(() => {
    document.title = `${t(current?.key ?? 'nav.home')} · ${t('app.name')}`;
  }, [current, t]);

  const changeLocale = async () => {
    const next = locale === 'zh' ? 'en' : 'zh';
    setLocale(next);
    await api('POST', '/auth/locale', { locale: next }).catch(() => undefined);
    await queryClient.invalidateQueries({ queryKey: ['me'] });
  };
  const logout = async () => {
    await api('POST', '/auth/logout').catch(() => undefined);
    void queryClient.resetQueries();
    void navigate('/');
  };

  return (
    <Layout className="shell">
      <Layout.Sider
        className="shell-sider"
        width={216}
        collapsedWidth={wide ? 64 : 0}
        collapsed={collapsed}
        trigger={null}
      >
        <div className="shell-brand">
          <img src="/icon.svg" alt="" />
          {!collapsed && <span>{t('app.name')}</span>}
        </div>
        <Menu
          theme="dark"
          mode="inline"
          selectedKeys={[pathname]}
          defaultOpenKeys={collapsed ? [] : groups.map((g) => g.group)}
          onClick={() => !wide && setCollapsed(true)}
          items={[
            { key: '/', icon: <HomeOutlined />, label: <Link to="/">{t('nav.home')}</Link> },
            ...groups.map((g) => ({
              key: g.group,
              icon: g.icon,
              label: t(g.group),
              children: g.pages.map((p) => ({ key: `/${p.key}`, label: <Link to={`/${p.key}`}>{t(p.key)}</Link> })),
            })),
          ]}
        />
      </Layout.Sider>
      <Layout>
        <Layout.Header className="shell-header">
          <div style={{ display: 'flex', alignItems: 'center', gap: 8, minWidth: 0 }}>
            <Button type="text" icon={<MenuOutlined />} aria-label="Menu" onClick={() => setCollapsed(!collapsed)} />
            <span className="shell-company">{localName(locale, me.company)}</span>
          </div>
          <div style={{ display: 'flex', gap: 4 }}>
            <Button type="text" icon={<GlobalOutlined />} onClick={() => void changeLocale()}>
              {t('act.language')}
            </Button>
            <Dropdown
              trigger={['click']}
              menu={{
                items: [
                  { key: 'password', label: t('act.changePassword'), onClick: () => setPasswordOpen(true) },
                  { key: 'logout', label: t('act.logout'), onClick: () => void logout() },
                ],
              }}
            >
              <Button type="text" icon={<UserOutlined />}>
                {me.name}
              </Button>
            </Dropdown>
          </div>
        </Layout.Header>
        <Layout.Content className="shell-content">
          <Routes>
            <Route path="/" element={<HomePage />} />
            {pages.map((p) => (
              <Route key={p.key} path={`/${p.key}`} element={p.element} />
            ))}
            <Route
              path="*"
              element={
                <Result
                  status="404"
                  title={t('ui.notFound')}
                  extra={<Link to="/">{t('ui.backHome')}</Link>}
                />
              }
            />
          </Routes>
        </Layout.Content>
      </Layout>
      {passwordOpen && <ChangePassword onClose={() => setPasswordOpen(false)} />}
    </Layout>
  );
}
