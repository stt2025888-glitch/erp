import { BOM_PRODUCT_TYPES, can, cartonVolume, type ResourceKey } from '@erp/shared';
import { diff, writeAudit, type Actor } from '../audit.js';
import { ownerScope } from '../auth/scope.js';
import { lockAccess, type Tx } from '../db.js';
import { AppError, fieldError } from '../errors.js';

// 每种基础资料的后端特殊规则。通用流程(校验、权限、编号、并发、操作记录)在 master.service.ts。

export type Row = Record<string, any>;

/** 引用另一张表:校验对方存在且启用,并在操作记录里写名称而不是内部 id */
export interface Reference {
  model: string;
  key: 'id' | 'code';
  label: string;
}

export interface ResourceRules {
  model: string;
  /** 列表关键字搜索的字段 */
  search: string[];
  /** 有联系人的表:关键字也搜索联系人的姓名、邮箱和电话 */
  contactsIn?: 'Customer' | 'Supplier';
  /** 列表允许的精确筛选 */
  filters?: string[];
  orderBy: Record<string, 'asc' | 'desc'>[];
  include?: Row;
  references?: Record<string, Reference>;
  /** 建立后不能再改的字段 */
  immutable?: string[];
  /** 限制能看到哪些行 */
  scope?: (actor: Actor) => Row;
  /** 保存前的额外检查;返回值会一并写入 */
  beforeSave?: (ctx: { tx: Tx; actor: Actor; input: Row; existing: Row | null }) => Promise<Row | void>;
  /** 启用或停用前的额外检查 */
  beforeSetActive?: (ctx: { tx: Tx; existing: Row; active: boolean }) => Promise<void>;
  /** 保存、启用或停用之后,在同一事务里执行 */
  afterChange?: (ctx: { tx: Tx; actor: Actor; row: Row }) => Promise<void>;
  label: (row: Row) => string;
}

const currency: Reference = { model: 'currency', key: 'code', label: 'code' };
const paymentTerm: Reference = { model: 'paymentTerm', key: 'id', label: 'code' };
const byCode = [{ code: 'asc' as const }];
const codeAndName = (name: string) => (row: Row) => `${row.code} ${row[name]}`;

const rejectSubcontractWarehouse = async ({ existing }: { existing: Row | null }) => {
  if (existing?.type === 'SUBCONTRACT') throw new AppError(422, 'systemWarehouse');
};

const rejectSubcontractLocation = async (tx: Tx, warehouseId: string) => {
  const warehouse = await tx.warehouse.findUnique({ where: { id: warehouseId } });
  if (warehouse?.type === 'SUBCONTRACT') throw new AppError(422, 'systemWarehouse');
};

/** 有过进出库记录后,单位、批次和序列号设置都不能再改,否则旧流水对不上 */
const checkStockHistory = async (tx: Tx, input: Row, existing: Row) => {
  const changed = (['unitCode', 'trackBatch', 'trackSerial'] as const).find((f) => input[f] !== existing[f]);
  if (!changed) return;
  // 和库存过账的锁互斥
  await tx.$queryRaw`SELECT id FROM "Product" WHERE id = ${existing.id}::uuid FOR NO KEY UPDATE`;
  if (await tx.stockMove.findFirst({ where: { productId: existing.id } })) throw fieldError(changed, 'productHasStock');
};

/** 仓位里还有货时不能停用,否则这些货看不到也出不去 */
const rejectStocked = async (tx: Tx, { id }: Row) => {
  // id 是仓位或整个仓库。锁住仓位:正在往里面入库的(外键会加共享锁)要等它完成
  await tx.$queryRaw`SELECT id FROM "Location" WHERE ${id}::uuid IN (id, "warehouseId") ORDER BY id FOR UPDATE`;
  const stocked = await tx.stockBalance.findFirst({
    where: { quantity: { gt: 0 }, location: { OR: [{ id }, { warehouseId: id }] } },
  });
  if (stocked) throw new AppError(422, 'locationHasStock');
};

/** 产品在 BOM 或报价、订单里时(作废的不算),改单位会让数量变成错的;有 BOM 的也不能变成原料 */
const checkProductUse = async (tx: Tx, input: Row, existing: Row) => {
  const unitChanged = input.unitCode !== existing.unitCode;
  const notMakeable = input.type !== existing.type && !(BOM_PRODUCT_TYPES as readonly string[]).includes(input.type);
  if (!unitChanged && !notMakeable) return;
  // 和 BOM、报价、订单保存时的锁互斥,避免检查之后才有人用到它
  await tx.$queryRaw`SELECT id FROM "Product" WHERE id = ${existing.id}::uuid FOR NO KEY UPDATE`;
  const productId = existing.id as string;
  const live = { status: { not: 'VOID' } };
  const own = await tx.bom.count({ where: { productId, ...live } });
  if (own && notMakeable) throw fieldError('type', 'productInBom');
  if (!unitChanged) return;
  if (own || (await tx.bomLine.count({ where: { productId, bom: live } }))) throw fieldError('unitCode', 'productInBom');
  const pending = JSON.stringify({ lines: [{ productId }] });
  const [change] = await tx.$queryRaw<unknown[]>`
    SELECT 1 FROM "SalesChange" WHERE status = 'PENDING' AND content @> ${pending}::jsonb LIMIT 1`;
  if (change || (await tx.salesLine.count({ where: { productId, document: live } }))) {
    throw fieldError('unitCode', 'productInSales');
  }
};

/** 客户的负责人必须是业务人员:看得到客户,而且能做报价或订单。否则客户交给他之后没有人能跟进 */
export const canOwnCustomers = (user: { roles: { role: { active: boolean; permissions: string[] } }[] }) => {
  const permissions = user.roles.flatMap(({ role }) => (role.active ? role.permissions : []));
  return can(permissions, 'customer.view') && (can(permissions, 'quotation.edit') || can(permissions, 'order.edit'));
};
export const ownerRoles = { roles: { select: { role: { select: { active: true, permissions: true } } } } } as const;

export const RULES: Record<ResourceKey, ResourceRules> = {
  customers: {
    model: 'customer',
    search: ['code', 'name', 'shortName', 'website'],
    contactsIn: 'Customer',
    filters: ['country', 'ownerId', 'currencyCode', 'source', 'level'],
    orderBy: byCode,
    include: { owner: { select: { name: true } }, paymentTerm: { select: { code: true, nameZh: true, nameEn: true } } },
    references: {
      currencyCode: currency,
      paymentTermId: paymentTerm,
      destinationPortId: { model: 'port', key: 'id', label: 'code' },
      ownerId: { model: 'user', key: 'id', label: 'name' },
    },
    scope: (actor) => ownerScope(actor, 'customer'),
    async beforeSave({ tx, actor, input, existing }) {
      // 负责人只能选自己范围内的:业务员选自己,主管选本部门的人
      const scope = ownerScope(actor, 'customer');
      if (scope.ownerId && input.ownerId !== scope.ownerId) throw fieldError('ownerId', 'ownCustomersOnly');
      if (scope.owner && !(await tx.user.count({ where: { id: input.ownerId, ...scope.owner } }))) {
        throw fieldError('ownerId', 'departmentCustomersOnly');
      }
      if (input.ownerId !== existing?.ownerId) {
        const owner = await tx.user.findUniqueOrThrow({ where: { id: input.ownerId }, select: ownerRoles });
        if (!canOwnCustomers(owner)) throw fieldError('ownerId', 'ownerNoAccess');
      }
      const before = existing?.creditLimit ?? null;
      if (!can(actor.permissions, 'customer.credit') && input.creditLimit !== before) {
        throw fieldError('creditLimit', 'creditPermission');
      }
      if (!can(actor.permissions, 'customer.credit') && input.holdReason !== (existing?.holdReason ?? '')) throw fieldError('holdReason', 'creditPermission');
      // 额度按客户的币种算,改币种等于改额度:100 万日元会变成 100 万美元
      if (before !== null && input.currencyCode !== existing!.currencyCode && !can(actor.permissions, 'customer.credit')) {
        throw fieldError('currencyCode', 'creditCurrency');
      }
    },
    label: codeAndName('name'),
  },

  suppliers: {
    model: 'supplier',
    search: ['code', 'name', 'nameEn', 'shortName'],
    contactsIn: 'Supplier',
    filters: ['country', 'currencyCode', 'isMaterial', 'isSubcontract'],
    orderBy: byCode,
    include: { paymentTerm: { select: { code: true, nameZh: true, nameEn: true } } },
    references: { currencyCode: currency, paymentTermId: paymentTerm },
    async beforeSave({ tx, input }) {
      const codes: string[] = input.bankAccounts.map((a: Row) => a.currencyCode);
      const known = await tx.currency.findMany({ where: { code: { in: codes } }, select: { code: true } });
      codes.forEach((code, i) => {
        if (!known.some((c) => c.code === code)) throw fieldError(`bankAccounts.${i}.currencyCode`, 'reference');
      });
    },
    // 每家外加工厂对应“外加工厂”仓库里的一个仓位,发出去的料记在那里
    async afterChange({ tx, actor, row }) {
      const log = (entityId: string, action: string, changes = {}) =>
        writeAudit(tx, actor, { entity: 'locations', entityId, label: row.code, action, changes });
      const active = row.active && row.isSubcontract;
      const location = await tx.location.findUnique({ where: { supplierId: row.id } });
      if (location) {
        if (location.active !== active) {
          if (!active) await rejectStocked(tx, location);
          await tx.location.update({
            where: { id: location.id },
            data: { active, version: { increment: 1 } },
          });
          await log(location.id, active ? 'ACTIVATE' : 'DEACTIVATE');
        }
      } else if (active) {
        const warehouse = await tx.warehouse.findFirstOrThrow({ where: { type: 'SUBCONTRACT' } });
        const id = crypto.randomUUID();
        await tx.location.create({ data: { id, warehouseId: warehouse.id, code: row.code, supplierId: row.id } });
        await log(id, 'CREATE', diff(null, { warehouseId: warehouse.code, code: row.code }));
      }
    },
    label: codeAndName('name'),
  },

  products: {
    model: 'product',
    search: ['code', 'nameZh', 'nameEn', 'spec', 'barcode', 'hsCode'],
    filters: ['type', 'unitCode', 'categoryId'],
    orderBy: byCode,
    references: { unitCode: { model: 'unit', key: 'code', label: 'code' }, categoryId: { model: 'productCategory', key: 'id', label: 'nameZh' } },
    async beforeSave({ tx, input, existing }) {
      if (existing) {
        await checkProductUse(tx, input, existing);
        await checkStockHistory(tx, input, existing);
      }
      if (input.cartonVolume === null && input.cartonLength && input.cartonWidth && input.cartonHeight) {
        input.cartonVolume = cartonVolume(input.cartonLength, input.cartonWidth, input.cartonHeight);
      }
      if (!input.trackSerial) return;
      const unit = await tx.unit.findUnique({ where: { code: input.unitCode } });
      if (unit && unit.decimals > 0) throw fieldError('trackSerial', 'serialNeedsWholeUnit');
    },
    label: codeAndName('nameZh'),
  },

  warehouses: {
    model: 'warehouse',
    search: ['code', 'nameZh', 'nameEn'],
    orderBy: byCode,
    include: { _count: { select: { locations: { where: { active: true } } } } },
    beforeSave: rejectSubcontractWarehouse,
    async beforeSetActive({ tx, existing, active }) {
      await rejectSubcontractWarehouse({ existing });
      if (!active) await rejectStocked(tx, existing);
    },
    label: codeAndName('nameZh'),
  },

  locations: {
    model: 'location',
    search: ['code', 'zone'],
    filters: ['warehouseId'],
    orderBy: [{ warehouseId: 'asc' }, { code: 'asc' }],
    include: {
      warehouse: { select: { code: true, nameZh: true, nameEn: true, type: true } },
      supplier: { select: { name: true } },
    },
    references: { warehouseId: { model: 'warehouse', key: 'id', label: 'code' } },
    immutable: ['warehouseId'],
    beforeSave: ({ tx, input }) => rejectSubcontractLocation(tx, input.warehouseId),
    async beforeSetActive({ tx, existing, active }) {
      await rejectSubcontractLocation(tx, existing.warehouseId);
      if (!active) await rejectStocked(tx, existing);
    },
    label: (row) => row.code,
  },

  'exchange-rates': {
    model: 'exchangeRate',
    search: ['currencyCode', 'remark'],
    filters: ['currencyCode', 'baseCurrencyCode'],
    orderBy: [{ date: 'desc' }, { currencyCode: 'asc' }, { createdAt: 'desc' }],
    references: { currencyCode: currency },
    async beforeSave({ tx, input, existing }) {
      const { baseCurrencyCode } = await tx.company.findUniqueOrThrow({ where: { id: 1 } });
      if (existing && existing.baseCurrencyCode !== baseCurrencyCode) throw new AppError(422, 'rateOldBase');
      if (input.currencyCode === baseCurrencyCode) throw fieldError('currencyCode', 'rateIsBase');
      // 服务器用 UTC,留一天余量给东边的时区
      const latest = new Date(Date.now() + 86_400_000).toISOString().slice(0, 10);
      if (input.date > latest) throw fieldError('date', 'futureDate');
      return { baseCurrencyCode };
    },
    label: (row) => `${row.currencyCode}/${row.baseCurrencyCode} ${row.date}`,
  },

  'refund-rates': {
    model: 'refundRate',
    search: ['hsCode', 'nameZh', 'basis', 'remark'],
    orderBy: [{ hsCode: 'asc' }, { effectiveFrom: 'desc' }],
    label: (row) => `${row.hsCode} ${row.nameZh} ${row.effectiveFrom}`,
  },

  currencies: {
    model: 'currency',
    search: ['code', 'nameZh', 'nameEn'],
    orderBy: byCode,
    async beforeSave({ tx, input, existing }) {
      if (!existing || existing.decimals === input.decimals) return;
      const company = await tx.company.findUnique({ where: { id: 1 } });
      if (company?.baseCurrencyLockedAt) throw fieldError('decimals', 'lockedByDocuments');
    },
    async beforeSetActive({ tx, existing, active }) {
      const company = await tx.company.findUnique({ where: { id: 1 } });
      if (!active && company?.baseCurrencyCode === existing.code) throw new AppError(422, 'baseCurrencyInUse');
    },
    label: codeAndName('nameZh'),
  },

  units: {
    model: 'unit',
    search: ['code', 'nameZh', 'nameEn'],
    orderBy: byCode,
    async beforeSave({ tx, input, existing }) {
      if (!existing || existing.decimals === input.decimals) return;
      // 改小数位会改变已有产品的数量精度
      if (await tx.product.count({ where: { unitCode: existing.code } })) {
        throw fieldError('decimals', 'unitInUse');
      }
    },
    label: codeAndName('nameZh'),
  },

  ports: {
    model: 'port',
    search: ['code', 'nameZh', 'nameEn'],
    filters: ['country'],
    orderBy: byCode,
    label: codeAndName('nameEn'),
  },

  'payment-terms': {
    model: 'paymentTerm',
    search: ['code', 'nameZh', 'nameEn'],
    orderBy: byCode,
    label: codeAndName('nameZh'),
  },

  'bank-accounts': {
    model: 'companyBankAccount',
    search: ['code', 'accountName', 'accountNo', 'bankName'],
    filters: ['currencyCode'],
    orderBy: byCode,
    references: { currencyCode: currency },
    label: codeAndName('bankName'),
  },

  'product-categories': {
    model: 'productCategory',
    search: ['code', 'nameZh', 'nameEn'],
    orderBy: byCode,
    label: codeAndName('nameZh'),
  },

  'defect-types': {
    model: 'defectType',
    search: ['code', 'nameZh', 'nameEn'],
    orderBy: byCode,
    label: codeAndName('nameZh'),
  },

  'work-centers': {
    model: 'workCenter',
    search: ['code', 'nameZh', 'nameEn'],
    orderBy: byCode,
    label: codeAndName('nameZh'),
  },

  'calendar-days': {
    model: 'calendarDay',
    search: ['remark'],
    filters: ['kind'],
    orderBy: [{ date: 'desc' }, { createdAt: 'desc' }],
    label: (row) => row.date,
  },

  departments: {
    model: 'department',
    search: ['code', 'nameZh', 'nameEn'],
    orderBy: byCode,
    include: { _count: { select: { users: { where: { active: true } } } } },
    async beforeSetActive({ tx, existing, active }) {
      await lockAccess(tx);
      if (!active && (await tx.user.count({ where: { departmentId: existing.id, active: true } }))) {
        throw new AppError(422, 'departmentInUse');
      }
    },
    label: codeAndName('nameZh'),
  },
};
