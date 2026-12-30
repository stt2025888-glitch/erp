import { Checkbox, Tag } from 'antd';
import {
  completePermissions,
  dependents,
  isSensitive,
  PERMISSION_MODULES,
  type Permission,
  type PermissionModule,
} from '@erp/shared';
import { permissionAction, useI18n, type Key } from '../i18n';

// 'customer.view' → 资料 'customer'、动作 'view'。新模块在 shared/permissions.ts 登记后,这里自动出现
const MODULES = (Object.keys(PERMISSION_MODULES) as PermissionModule[]).map((module) => ({
  module,
  subjects: Object.entries(
    Object.groupBy(Object.keys(PERMISSION_MODULES[module]) as Permission[], (p) => p.split('.')[0]!),
  ) as [string, Permission[]][],
}));

const Sensitive = () => {
  const { t } = useI18n();
  return (
    <Tag color="gold" className="sensitive">
      {t('roles.sensitive')}
    </Tag>
  );
};

function Modules({ row, shown }: { row: (permissions: Permission[]) => React.ReactNode; shown?: (p: Permission) => boolean }) {
  const { t } = useI18n();
  return MODULES.map(({ module, subjects }) => {
    const rows = subjects.filter(([, permissions]) => !shown || permissions.some(shown));
    if (rows.length === 0) return null;
    return (
      <section className="permission-module" key={module}>
        <h3>{t(`nav.${module}` as Key)}</h3>
        {rows.map(([subject, permissions]) => (
          <div className="permission-row" key={subject} role="group" aria-label={t(`perm.${subject}` as Key)}>
            <span>{t(`perm.${subject}` as Key)}</span>
            <span>{row(permissions)}</span>
          </div>
        ))}
      </section>
    );
  });
}

/** 勾选时自动带上连带需要的权限(能改就一定能看),取消“查看”时连带的也取消 */
export function PermissionPicker({
  value = [],
  onChange,
  isBoss,
}: {
  value?: Permission[];
  onChange?: (v: Permission[]) => void;
  isBoss: boolean;
}) {
  const { t } = useI18n();
  const toggle = (permission: Permission, checked: boolean) => {
    const dropped = [permission, ...dependents(permission)];
    onChange?.(completePermissions(checked ? [...value, permission] : value.filter((p) => !dropped.includes(p))));
  };
  return (
    <Modules
      row={(permissions) =>
        permissions.map((p) => (
          <Checkbox
            key={p}
            checked={value.includes(p)}
            disabled={isSensitive(p) && !isBoss}
            onChange={(e) => toggle(p, e.target.checked)}
          >
            {permissionAction(t, p)}
            {isSensitive(p) && <Sensitive />}
          </Checkbox>
        ))
      }
    />
  );
}

/** 只看不改。source 说明每个权限来自哪个角色 */
export function PermissionView({ permissions, source }: { permissions: string[]; source?: (p: string) => string }) {
  const { t } = useI18n();
  if (permissions.includes('*')) return <p className="permission-note">{t('roles.boss')}</p>;
  if (permissions.length === 0) return <p className="permission-note">{t('roles.noPermissions')}</p>;
  const has = (p: Permission) => permissions.includes(p);
  return (
    <Modules
      shown={has}
      row={(all) =>
        all.filter(has).map((p) => (
          <span key={p} className="permission-has" title={source?.(p)}>
            {permissionAction(t, p)}
            {isSensitive(p) && <Sensitive />}
          </span>
        ))
      }
    />
  );
}
