import { describe, expect, it } from 'vitest';
import { AUDIT_ACCESS, PERMISSION_MODULES, PERMISSIONS } from '@erp/shared';
import { isKey } from '../src/i18n';

// 新模块登记了权限或操作记录,却忘了写界面文字时,在这里拦住
describe('界面文字', () => {
  it('每个权限的模块、资料和动作都有文字', () => {
    const keys = [
      ...Object.keys(PERMISSION_MODULES).map((m) => `nav.${m}`),
      ...PERMISSIONS.flatMap((p) => p.split('.').map((part) => `perm.${part}`)),
    ];
    expect(keys.filter((k) => !isKey(k))).toEqual([]);
  });
  it('操作记录里的每种资料都有名称', () => {
    expect(Object.keys(AUDIT_ACCESS).filter((k) => !isKey(k))).toEqual([]);
  });
});
