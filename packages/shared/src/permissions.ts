// 全部权限。新增模块时在这里加一行,并用数据库迁移把它加给相应角色。
export const PERMISSIONS = [
  'customer.view', // 查看客户(默认只看自己负责的)
  'customer.edit',
  'customer.viewAll', // 查看所有人的客户,并可以转移负责人
  'customer.credit', // 设置信用额度
  'supplier.view',
  'supplier.edit',
  'product.view',
  'product.edit',
  'bom.view',
  'bom.edit',
  'bom.cost', // 查看和设置加工费
  'warehouse.view',
  'warehouse.edit',
  'rate.view',
  'rate.edit',
  'basic.view', // 币种、单位、港口、付款条件
  'basic.edit',
  'company.view', // 公司资料、本位币、收款账户
  'company.edit',
  'user.view',
  'user.edit',
  'role.view',
  'role.edit',
  'audit.view',
] as const;

export type Permission = (typeof PERMISSIONS)[number];
export const BOSS_ROLE = 'BOSS';

export const can = (granted: readonly string[], needed: Permission) =>
  granted.includes('*') || granted.includes(needed);
