import { describe, expect, it } from 'vitest';
import {
  can,
  completePermissions,
  dependents,
  isSensitive,
  PERMISSION_MODULES,
  PERMISSIONS,
  roleSchema,
  visibleAuditEntities,
} from '../src/index.js';

describe('权限清单', () => {
  it('连带需要的权限都存在,而且能补全', () => {
    for (const rules of Object.values(PERMISSION_MODULES)) {
      for (const [permission, rule] of Object.entries(rules)) {
        for (const needed of 'needs' in rule ? rule.needs : []) expect(PERMISSIONS, permission).toContain(needed);
      }
    }
    expect(completePermissions(['customer.credit'])).toEqual(['customer.view', 'customer.edit', 'customer.credit']);
    expect(completePermissions([])).toEqual([]);
  });

  it('凡是新建和修改,都要同时能查看', () => {
    for (const p of PERMISSIONS.filter((x) => x.endsWith('.edit'))) {
      expect(completePermissions([p])).toContain(p.replace('.edit', '.view'));
    }
  });

  it('取消查看时,连带的权限一起取消', () => {
    expect(dependents('bom.view')).toEqual(['bom.edit', 'bom.cost', 'production.edit']);
    expect(dependents('bom.cost')).toEqual([]);
  });

  it('成本、审批、全部客户和分配权限都算敏感', () => {
    expect(PERMISSIONS.filter(isSensitive)).toEqual([
      'order.complete',
      'order.receipt',
      'sales.approve',
      'sales.target',
      'sales.commission',
      'sales.price',
      'sales.margin',
      'quality.viewAll',
      'inspection.accept',
      'customer.viewDept',
      'customer.viewAll',
      'customer.credit',
      'stock.cost',
      'purchase.approve',
      'return.approve',
      'refund.view',
      'refund.edit',
      'payment.edit',
      'payment.approve',
      'claim.viewAll',
      'claim.approve',
      'period.lock',
      'bom.cost',
      'wage.view',
      'wage.edit',
      'user.edit',
      'role.edit',
      'data.export',
    ]);
    expect(isSensitive('*')).toBe(true);
  });

  it('保存角色时补全并排好顺序,不接受清单以外的权限', () => {
    const role = { code: 'X', nameZh: 'x', nameEn: 'x' };
    expect(roleSchema.parse({ ...role, permissions: ['bom.edit', 'order.edit', 'bom.edit'] }).permissions).toEqual([
      'order.view',
      'order.edit',
      'bom.view',
      'bom.edit',
    ]);
    expect(roleSchema.safeParse({ ...role, permissions: ['*'] }).success).toBe(false);
  });

  it('操作记录只列出有权限看的资料', () => {
    const visible = (...granted: string[]) => visibleAuditEntities((p) => can(granted, p));
    expect(visible()).toEqual([]);
    expect(visible('customer.view', 'order.view')).toEqual([]);
    expect(visible('customer.view', 'customer.viewAll')).toEqual(['customers']);
    expect(visible('bom.view')).toEqual(['boms', 'substitutes']);
    expect(visible('quality.view')).toEqual([]);
    expect(visible('quality.view', 'quality.viewAll')).toEqual(['quality-cases']);
    expect(visible('*')).toContain('bom-fees');
  });
});
