import { Alert, Button, Checkbox, Tag } from 'antd';
import {
  completePermissions,
  dependents,
  isSensitive,
  PERMISSION_MODULES,
  type Permission,
  type PermissionModule,
} from '@erp/shared';
import type { Row } from '../api';
import { localName, permissionAction, permissionText, useI18n, type Key } from '../i18n';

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

/** 每个敏感权限现在有哪些人、从哪个角色来的。老板什么都有,只在上面写一次 */
export function SensitiveAccess({ roles }: { roles: Row[] }) {
  const { t, locale } = useI18n();
  const active = roles.filter((r) => r.active);
  const names = (r: Row) => (r.users as Row[]).filter((u) => u.active);
  const bosses = [...new Set(active.filter((r) => r.permissions.includes('*')).flatMap(names).map((u) => u.name as string))];
  const holders = (p: Permission) => {
    const found = new Map<string, { name: string; roles: string[] }>();
    for (const r of active.filter((x) => x.permissions.includes(p)))
      for (const u of names(r)) found.set(u.id, { name: u.name, roles: [...(found.get(u.id)?.roles ?? []), localName(locale, r as never)] });
    for (const u of active.flatMap(names).filter((x) => x.temporary?.includes(p)))
      if (!found.get(u.id)?.roles.includes(t('grant.short'))) found.set(u.id, { name: u.name, roles: [...(found.get(u.id)?.roles ?? []), t('grant.short')] });
    return [...found.values()];
  };
  return (
    <>
      <p className="muted">{t('perm.whoHint')}</p>
      <p>{t('perm.boss', { names: bosses.join(t('ui.comma')) })}</p>
      {MODULES.map(({ module, subjects }) => {
        const list = subjects.flatMap(([, permissions]) => permissions).filter(isSensitive);
        if (!list.length) return null;
        return (
          <section className="permission-module" key={module}>
            <h3>{t(`nav.${module}` as Key)}</h3>
            {list.map((p) => {
              const people = holders(p);
              return (
                <div className="permission-row who-row" key={p}>
                  <span>{permissionText(t, p)}</span>
                  <span>
                    {people.length === 0 && <span className="muted">{t('perm.onlyBoss')}</span>}
                    {people.map((u, i) => (
                      <Tag key={i} title={u.roles.join(t('ui.comma'))}>{`${u.name} · ${u.roles.join(t('ui.comma'))}`}</Tag>
                    ))}
                  </span>
                </div>
              );
            })}
          </section>
        );
      })}
    </>
  );
}

/** 系统自带的角色。升级时新功能的权限只会自动加给它们 */
const PRESETS = ['SALES', 'PURCHASE', 'PRODUCTION', 'WAREHOUSE', 'SHIPPING', 'FINANCE', 'ADMIN', 'ENGINEER'];

/** 自己建的角色和哪个预设角色最像、比它少了什么。大半权限都一样才算像 */
export function compareWithPreset<R extends { code: string; permissions: string[] }>(role: R, roles: R[]): { preset: R; missing: Permission[] } | null {
  if (PRESETS.includes(role.code) || role.permissions.includes('*')) return null;
  const likely = roles
    .filter((r) => PRESETS.includes(r.code))
    .map((preset) => ({ preset, common: preset.permissions.filter((p) => role.permissions.includes(p)).length }))
    .filter((x) => x.common >= Math.max(3, role.permissions.length * 0.6))
    .sort((a, b) => b.common - a.common || a.preset.permissions.length - b.preset.permissions.length)[0];
  if (!likely) return null;
  const missing = likely.preset.permissions.filter((p) => !role.permissions.includes(p)) as Permission[];
  return missing.length ? { preset: likely.preset, missing } : null;
}

/** 少了哪些权限。onAdd 是编辑时一次勾上 */
export function PresetGap({ gap, onAdd }: { gap: { preset: { nameZh: string; nameEn: string }; missing: Permission[] } | null; onAdd?: (missing: Permission[]) => void }) {
  const { t, locale } = useI18n();
  if (!gap) return null;
  return (
    <Alert
      type="info"
      showIcon
      style={{ marginBottom: 16 }}
      title={t('roles.compare', { name: localName(locale, gap.preset), n: gap.missing.length })}
      description={
        <>
          {gap.missing.map((p) => `${t(`perm.${p.split('.')[0]}` as Key)} · ${permissionAction(t, p)}`).join(locale === 'zh' ? '；' : '; ')}
          {onAdd && (
            <div style={{ marginTop: 8 }}>
              <Button size="small" onClick={() => onAdd(gap.missing)}>
                {t('roles.addThese')}
              </Button>
            </div>
          )}
        </>
      }
    />
  );
}
