interface Rule {
  /** 有这个权限就必须同时有的权限。保存角色时自动补上 */
  needs?: readonly string[];
  /** 敏感权限:看到公司的客户、成本,或能决定钱和权限。只有老板能给别人 */
  sensitive?: true;
}

/**
 * 全部权限,按模块分组。这是唯一的清单:后端检查、角色页面和操作记录都用它。
 *
 * 新增模块时在这里加一组,命名是“资料.动作”:view 查看、edit 新建和修改、approve 审批、cost 或 margin 看成本;
 * 需要分“自己的 / 本部门的 / 所有人的”时,再加 viewDept 和 viewAll(见 apps/api/src/auth/scope.ts)。
 * 然后在 i18n.ts 加文字,用数据库迁移把新权限加给相应角色(只加不减)。
 */
export const PERMISSION_MODULES = {
  sales: {
    'inquiry.view': {}, // 询盘。有客户的跟客户的范围走,还没有客户的看负责人
    'inquiry.edit': { needs: ['inquiry.view'] },
    'quotation.view': {}, // 报价单和订单的范围跟客户一样
    'quotation.edit': { needs: ['quotation.view'] },
    'order.view': {},
    'order.edit': { needs: ['order.view'] },
    'order.complete': { needs: ['order.view'], sensitive: true }, // 标记已完成。完成后释放客户的信用额度
    'order.receipt': { needs: ['order.view'], sensitive: true }, // 登记和作废收款。能看订单的人都看得到收了多少
    'sample.view': {}, // 样品单,范围跟客户一样
    'sample.edit': { needs: ['sample.view'] }, // 登记样品、寄出和客户反馈
    'sales.approve': { sensitive: true }, // 审批报价、订单和变更
    'sales.target': { needs: ['order.view', 'customer.view', 'customer.viewAll'], sensitive: true }, // 设置业务员每个月的销售目标
    'sales.price': { needs: ['quotation.view', 'product.view'], sensitive: true }, // 设置产品的标准售价。能看报价单和产品的人都看得到
    'sales.margin': { sensitive: true }, // 查看成本和利润,设置参考成本和最低利润率
  },
  quality: {
    'quality.view': {}, // 自己客户的质量反馈,加上指派给自己的
    'quality.edit': { needs: ['quality.view'] }, // 登记反馈,确认方案,结案
    'quality.solve': { needs: ['quality.view'] }, // 接受指派,写原因和解决方案
    'quality.viewAll': { needs: ['quality.view'], sensitive: true }, // 看所有客户的质量反馈
  },
  partners: {
    'customer.view': {}, // 只看自己负责的
    'customer.edit': { needs: ['customer.view'] },
    'customer.viewDept': { needs: ['customer.view'], sensitive: true }, // 本部门同事负责的也能看
    'customer.viewAll': { needs: ['customer.view'], sensitive: true }, // 看所有人的,并可以转移负责人
    'customer.credit': { needs: ['customer.view', 'customer.edit'], sensitive: true }, // 设置信用额度
    'supplier.view': {},
    'supplier.edit': { needs: ['supplier.view'] },
  },
  goods: {
    'product.view': {},
    'product.edit': { needs: ['product.view'] },
    'warehouse.view': {},
    'warehouse.edit': { needs: ['warehouse.view'] },
  },
  production: {
    'bom.view': {},
    'bom.edit': { needs: ['bom.view'] },
    'bom.cost': { needs: ['bom.view'], sensitive: true }, // 查看和设置加工费
  },
  settings: {
    'rate.view': {},
    'rate.edit': { needs: ['rate.view'] },
    'basic.view': {}, // 币种、单位、港口、付款条件
    'basic.edit': { needs: ['basic.view'] },
    'company.view': {}, // 公司资料、本位币、收款账户
    'company.edit': { needs: ['company.view'] },
  },
  system: {
    'user.view': {}, // 用户和部门
    'user.edit': { needs: ['user.view'], sensitive: true },
    'role.view': {},
    'role.edit': { needs: ['role.view'], sensitive: true },
    'data.export': { sensitive: true }, // 把看得到的列表导出成 Excel。默认只有老板有
    'audit.view': {}, // 只看得到自己有权限看的那些资料的记录
  },
} as const satisfies Record<string, Record<`${string}.${string}`, Rule>>;

type Modules = typeof PERMISSION_MODULES;
export type PermissionModule = keyof Modules;
export type Permission = { [M in PermissionModule]: keyof Modules[M] }[PermissionModule];

const RULES = Object.assign({}, ...Object.values(PERMISSION_MODULES)) as Record<Permission, Rule>;
export const PERMISSIONS = Object.keys(RULES) as [Permission, ...Permission[]];
export const BOSS_ROLE = 'BOSS';

export const can = (granted: readonly string[], needed: Permission) =>
  granted.includes('*') || granted.includes(needed);

/** 补上连带需要的权限,去掉重复,按固定顺序排列 */
export function completePermissions(permissions: readonly Permission[]): Permission[] {
  const all = new Set<string>(permissions);
  // Set 在遍历时加进去的也会被遍历到,所以多层连带也能补全
  for (const p of all) for (const needed of RULES[p as Permission]?.needs ?? []) all.add(needed);
  return PERMISSIONS.filter((p) => all.has(p));
}

/** 直接或间接需要 permission 的权限。取消“查看”时,这些也要一起取消 */
export const dependents = (permission: Permission) =>
  PERMISSIONS.filter((p) => p !== permission && completePermissions([p]).includes(permission));

export const isSensitive = (permission: string) =>
  permission === '*' || RULES[permission as Permission]?.sensitive === true;
