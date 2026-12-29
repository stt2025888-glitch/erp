-- CreateSchema
CREATE SCHEMA IF NOT EXISTS "public";

-- CreateTable
CREATE TABLE "User" (
    "id" UUID NOT NULL,
    "username" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "passwordHash" TEXT NOT NULL,
    "mustChangePassword" BOOLEAN NOT NULL DEFAULT true,
    "locale" TEXT NOT NULL DEFAULT 'zh',
    "failedLogins" INTEGER NOT NULL DEFAULT 0,
    "lockedUntil" TIMESTAMPTZ(3),
    "active" BOOLEAN NOT NULL DEFAULT true,
    "version" INTEGER NOT NULL DEFAULT 1,
    "createdById" UUID,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "User_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Role" (
    "id" UUID NOT NULL,
    "code" TEXT NOT NULL,
    "nameZh" TEXT NOT NULL,
    "nameEn" TEXT NOT NULL,
    "permissions" TEXT[],
    "active" BOOLEAN NOT NULL DEFAULT true,
    "version" INTEGER NOT NULL DEFAULT 1,
    "createdById" UUID,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "Role_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "UserRole" (
    "userId" UUID NOT NULL,
    "roleId" UUID NOT NULL,

    CONSTRAINT "UserRole_pkey" PRIMARY KEY ("userId","roleId")
);

-- CreateTable
CREATE TABLE "Session" (
    "id" TEXT NOT NULL,
    "userId" UUID NOT NULL,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "expiresAt" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "Session_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "AuditLog" (
    "id" BIGSERIAL NOT NULL,
    "at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "userId" UUID,
    "userName" TEXT NOT NULL,
    "entity" TEXT NOT NULL,
    "entityId" TEXT NOT NULL,
    "label" TEXT NOT NULL,
    "action" TEXT NOT NULL,
    "changes" JSONB NOT NULL,

    CONSTRAINT "AuditLog_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "NumberSequence" (
    "key" TEXT NOT NULL,
    "last" INTEGER NOT NULL,

    CONSTRAINT "NumberSequence_pkey" PRIMARY KEY ("key")
);

-- CreateTable
CREATE TABLE "Company" (
    "id" INTEGER NOT NULL DEFAULT 1,
    "nameZh" TEXT NOT NULL,
    "nameEn" TEXT NOT NULL DEFAULT '',
    "addressZh" TEXT NOT NULL DEFAULT '',
    "addressEn" TEXT NOT NULL DEFAULT '',
    "phone" TEXT NOT NULL DEFAULT '',
    "email" TEXT NOT NULL DEFAULT '',
    "taxNo" TEXT NOT NULL DEFAULT '',
    "baseCurrencyCode" TEXT NOT NULL,
    "baseCurrencyLockedAt" TIMESTAMPTZ(3),
    "version" INTEGER NOT NULL DEFAULT 1,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "Company_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "CompanyBankAccount" (
    "id" UUID NOT NULL,
    "code" TEXT NOT NULL,
    "currencyCode" TEXT NOT NULL,
    "accountName" TEXT NOT NULL,
    "accountNo" TEXT NOT NULL,
    "bankName" TEXT NOT NULL,
    "bankAddress" TEXT NOT NULL DEFAULT '',
    "swift" TEXT NOT NULL DEFAULT '',
    "remark" TEXT NOT NULL DEFAULT '',
    "active" BOOLEAN NOT NULL DEFAULT true,
    "version" INTEGER NOT NULL DEFAULT 1,
    "createdById" UUID,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "CompanyBankAccount_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Currency" (
    "id" UUID NOT NULL,
    "code" TEXT NOT NULL,
    "nameZh" TEXT NOT NULL,
    "nameEn" TEXT NOT NULL,
    "symbol" TEXT NOT NULL DEFAULT '',
    "decimals" INTEGER NOT NULL,
    "active" BOOLEAN NOT NULL DEFAULT true,
    "version" INTEGER NOT NULL DEFAULT 1,
    "createdById" UUID,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "Currency_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ExchangeRate" (
    "id" UUID NOT NULL,
    "currencyCode" TEXT NOT NULL,
    "baseCurrencyCode" TEXT NOT NULL,
    "date" DATE NOT NULL,
    "rate" DECIMAL(18,8) NOT NULL,
    "remark" TEXT NOT NULL DEFAULT '',
    "active" BOOLEAN NOT NULL DEFAULT true,
    "version" INTEGER NOT NULL DEFAULT 1,
    "createdById" UUID,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "ExchangeRate_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Unit" (
    "id" UUID NOT NULL,
    "code" TEXT NOT NULL,
    "nameZh" TEXT NOT NULL,
    "nameEn" TEXT NOT NULL,
    "decimals" INTEGER NOT NULL DEFAULT 0,
    "active" BOOLEAN NOT NULL DEFAULT true,
    "version" INTEGER NOT NULL DEFAULT 1,
    "createdById" UUID,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "Unit_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Port" (
    "id" UUID NOT NULL,
    "code" TEXT NOT NULL,
    "nameZh" TEXT NOT NULL DEFAULT '',
    "nameEn" TEXT NOT NULL,
    "country" TEXT NOT NULL,
    "active" BOOLEAN NOT NULL DEFAULT true,
    "version" INTEGER NOT NULL DEFAULT 1,
    "createdById" UUID,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "Port_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "PaymentTerm" (
    "id" UUID NOT NULL,
    "code" TEXT NOT NULL,
    "nameZh" TEXT NOT NULL,
    "nameEn" TEXT NOT NULL,
    "depositPercent" DECIMAL(5,2) NOT NULL,
    "balanceTrigger" TEXT NOT NULL,
    "balanceDays" INTEGER NOT NULL DEFAULT 0,
    "active" BOOLEAN NOT NULL DEFAULT true,
    "version" INTEGER NOT NULL DEFAULT 1,
    "createdById" UUID,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "PaymentTerm_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Customer" (
    "id" UUID NOT NULL,
    "code" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "shortName" TEXT NOT NULL DEFAULT '',
    "country" TEXT NOT NULL,
    "currencyCode" TEXT NOT NULL,
    "paymentTermId" UUID,
    "tradeTerm" TEXT,
    "destinationPortId" UUID,
    "creditLimit" DECIMAL(18,2),
    "ownerId" UUID NOT NULL,
    "taxNo" TEXT NOT NULL DEFAULT '',
    "website" TEXT NOT NULL DEFAULT '',
    "contacts" JSONB NOT NULL DEFAULT '[]',
    "addresses" JSONB NOT NULL DEFAULT '[]',
    "remark" TEXT NOT NULL DEFAULT '',
    "active" BOOLEAN NOT NULL DEFAULT true,
    "version" INTEGER NOT NULL DEFAULT 1,
    "createdById" UUID,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "Customer_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Supplier" (
    "id" UUID NOT NULL,
    "code" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "nameEn" TEXT NOT NULL DEFAULT '',
    "shortName" TEXT NOT NULL DEFAULT '',
    "isMaterial" BOOLEAN NOT NULL DEFAULT true,
    "isSubcontract" BOOLEAN NOT NULL DEFAULT false,
    "country" TEXT NOT NULL,
    "currencyCode" TEXT NOT NULL,
    "paymentTermId" UUID,
    "leadTimeDays" INTEGER,
    "taxNo" TEXT NOT NULL DEFAULT '',
    "address" TEXT NOT NULL DEFAULT '',
    "contacts" JSONB NOT NULL DEFAULT '[]',
    "bankAccounts" JSONB NOT NULL DEFAULT '[]',
    "remark" TEXT NOT NULL DEFAULT '',
    "active" BOOLEAN NOT NULL DEFAULT true,
    "version" INTEGER NOT NULL DEFAULT 1,
    "createdById" UUID,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "Supplier_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Product" (
    "id" UUID NOT NULL,
    "code" TEXT NOT NULL,
    "type" TEXT NOT NULL,
    "nameZh" TEXT NOT NULL,
    "nameEn" TEXT NOT NULL DEFAULT '',
    "spec" TEXT NOT NULL DEFAULT '',
    "specEn" TEXT NOT NULL DEFAULT '',
    "unitCode" TEXT NOT NULL,
    "hsCode" TEXT NOT NULL DEFAULT '',
    "barcode" TEXT NOT NULL DEFAULT '',
    "qtyPerCarton" DECIMAL(18,4),
    "cartonGrossWeight" DECIMAL(18,4),
    "cartonNetWeight" DECIMAL(18,4),
    "cartonVolume" DECIMAL(18,6),
    "trackBatch" BOOLEAN NOT NULL DEFAULT false,
    "trackSerial" BOOLEAN NOT NULL DEFAULT false,
    "remark" TEXT NOT NULL DEFAULT '',
    "active" BOOLEAN NOT NULL DEFAULT true,
    "version" INTEGER NOT NULL DEFAULT 1,
    "createdById" UUID,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "Product_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Warehouse" (
    "id" UUID NOT NULL,
    "code" TEXT NOT NULL,
    "nameZh" TEXT NOT NULL,
    "nameEn" TEXT NOT NULL DEFAULT '',
    "type" TEXT NOT NULL DEFAULT 'OWN',
    "address" TEXT NOT NULL DEFAULT '',
    "remark" TEXT NOT NULL DEFAULT '',
    "active" BOOLEAN NOT NULL DEFAULT true,
    "version" INTEGER NOT NULL DEFAULT 1,
    "createdById" UUID,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "Warehouse_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Location" (
    "id" UUID NOT NULL,
    "warehouseId" UUID NOT NULL,
    "code" TEXT NOT NULL,
    "zone" TEXT NOT NULL DEFAULT '',
    "supplierId" UUID,
    "remark" TEXT NOT NULL DEFAULT '',
    "active" BOOLEAN NOT NULL DEFAULT true,
    "version" INTEGER NOT NULL DEFAULT 1,
    "createdById" UUID,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "Location_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "User_username_key" ON "User"("username");

-- CreateIndex
CREATE UNIQUE INDEX "Role_code_key" ON "Role"("code");

-- CreateIndex
CREATE INDEX "Session_userId_idx" ON "Session"("userId");

-- CreateIndex
CREATE INDEX "AuditLog_entity_entityId_id_idx" ON "AuditLog"("entity", "entityId", "id");

-- CreateIndex
CREATE INDEX "AuditLog_at_idx" ON "AuditLog"("at");

-- CreateIndex
CREATE UNIQUE INDEX "CompanyBankAccount_code_key" ON "CompanyBankAccount"("code");

-- CreateIndex
CREATE UNIQUE INDEX "Currency_code_key" ON "Currency"("code");

-- CreateIndex
CREATE INDEX "ExchangeRate_currencyCode_baseCurrencyCode_date_idx" ON "ExchangeRate"("currencyCode", "baseCurrencyCode", "date");

-- CreateIndex
CREATE UNIQUE INDEX "Unit_code_key" ON "Unit"("code");

-- CreateIndex
CREATE UNIQUE INDEX "Port_code_key" ON "Port"("code");

-- CreateIndex
CREATE UNIQUE INDEX "PaymentTerm_code_key" ON "PaymentTerm"("code");

-- CreateIndex
CREATE UNIQUE INDEX "Customer_code_key" ON "Customer"("code");

-- CreateIndex
CREATE INDEX "Customer_ownerId_idx" ON "Customer"("ownerId");

-- CreateIndex
CREATE UNIQUE INDEX "Supplier_code_key" ON "Supplier"("code");

-- CreateIndex
CREATE UNIQUE INDEX "Product_code_key" ON "Product"("code");

-- CreateIndex
CREATE UNIQUE INDEX "Warehouse_code_key" ON "Warehouse"("code");

-- CreateIndex
CREATE UNIQUE INDEX "Location_supplierId_key" ON "Location"("supplierId");

-- CreateIndex
CREATE UNIQUE INDEX "Location_warehouseId_code_key" ON "Location"("warehouseId", "code");

-- AddForeignKey
ALTER TABLE "UserRole" ADD CONSTRAINT "UserRole_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "UserRole" ADD CONSTRAINT "UserRole_roleId_fkey" FOREIGN KEY ("roleId") REFERENCES "Role"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Session" ADD CONSTRAINT "Session_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Company" ADD CONSTRAINT "Company_baseCurrencyCode_fkey" FOREIGN KEY ("baseCurrencyCode") REFERENCES "Currency"("code") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "CompanyBankAccount" ADD CONSTRAINT "CompanyBankAccount_currencyCode_fkey" FOREIGN KEY ("currencyCode") REFERENCES "Currency"("code") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "ExchangeRate" ADD CONSTRAINT "ExchangeRate_currencyCode_fkey" FOREIGN KEY ("currencyCode") REFERENCES "Currency"("code") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "ExchangeRate" ADD CONSTRAINT "ExchangeRate_baseCurrencyCode_fkey" FOREIGN KEY ("baseCurrencyCode") REFERENCES "Currency"("code") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "Customer" ADD CONSTRAINT "Customer_currencyCode_fkey" FOREIGN KEY ("currencyCode") REFERENCES "Currency"("code") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "Customer" ADD CONSTRAINT "Customer_paymentTermId_fkey" FOREIGN KEY ("paymentTermId") REFERENCES "PaymentTerm"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Customer" ADD CONSTRAINT "Customer_destinationPortId_fkey" FOREIGN KEY ("destinationPortId") REFERENCES "Port"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Customer" ADD CONSTRAINT "Customer_ownerId_fkey" FOREIGN KEY ("ownerId") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Supplier" ADD CONSTRAINT "Supplier_currencyCode_fkey" FOREIGN KEY ("currencyCode") REFERENCES "Currency"("code") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "Supplier" ADD CONSTRAINT "Supplier_paymentTermId_fkey" FOREIGN KEY ("paymentTermId") REFERENCES "PaymentTerm"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Product" ADD CONSTRAINT "Product_unitCode_fkey" FOREIGN KEY ("unitCode") REFERENCES "Unit"("code") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "Location" ADD CONSTRAINT "Location_warehouseId_fkey" FOREIGN KEY ("warehouseId") REFERENCES "Warehouse"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Location" ADD CONSTRAINT "Location_supplierId_fkey" FOREIGN KEY ("supplierId") REFERENCES "Supplier"("id") ON DELETE RESTRICT ON UPDATE CASCADE;


-- ───────────── 数据库层面的保护 ─────────────

-- 操作记录只能新增
CREATE FUNCTION forbid_change() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION '% is append-only', TG_TABLE_NAME;
END $$;
CREATE TRIGGER "AuditLog_append_only" BEFORE UPDATE OR DELETE ON "AuditLog"
  FOR EACH ROW EXECUTE FUNCTION forbid_change();
CREATE TRIGGER "AuditLog_no_truncate" BEFORE TRUNCATE ON "AuditLog"
  FOR EACH STATEMENT EXECUTE FUNCTION forbid_change();

-- 开始录单后不能改本位币,也不能解锁
CREATE FUNCTION protect_base_currency() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF OLD."baseCurrencyLockedAt" IS NOT NULL AND (
    NEW."baseCurrencyCode" <> OLD."baseCurrencyCode"
    OR NEW."baseCurrencyLockedAt" IS DISTINCT FROM OLD."baseCurrencyLockedAt"
  ) THEN
    RAISE EXCEPTION 'base currency is locked';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER "Company_base_currency" BEFORE UPDATE ON "Company"
  FOR EACH ROW EXECUTE FUNCTION protect_base_currency();
ALTER TABLE "Company" ADD CONSTRAINT "Company_single_row" CHECK (id = 1);

ALTER TABLE "Currency" ADD CONSTRAINT "Currency_decimals" CHECK (decimals BETWEEN 0 AND 4);
ALTER TABLE "Unit" ADD CONSTRAINT "Unit_decimals" CHECK (decimals BETWEEN 0 AND 4);
ALTER TABLE "ExchangeRate" ADD CONSTRAINT "ExchangeRate_rate" CHECK (rate > 0);
ALTER TABLE "ExchangeRate" ADD CONSTRAINT "ExchangeRate_not_base" CHECK ("currencyCode" <> "baseCurrencyCode");
ALTER TABLE "PaymentTerm" ADD CONSTRAINT "PaymentTerm_deposit" CHECK ("depositPercent" BETWEEN 0 AND 100);
ALTER TABLE "PaymentTerm" ADD CONSTRAINT "PaymentTerm_trigger" CHECK ("balanceTrigger" IN ('BEFORE_SHIPMENT','BL_COPY','BL_DATE','LC_SIGHT','DELIVERY','INVOICE_DATE'));
ALTER TABLE "Customer" ADD CONSTRAINT "Customer_credit" CHECK ("creditLimit" >= 0);
ALTER TABLE "Product" ADD CONSTRAINT "Product_type" CHECK (type IN ('FINISHED','SEMI','MATERIAL','PACKAGING'));
ALTER TABLE "Product" ADD CONSTRAINT "Product_weight" CHECK ("cartonGrossWeight" >= "cartonNetWeight");
ALTER TABLE "Warehouse" ADD CONSTRAINT "Warehouse_type" CHECK (type IN ('OWN','SUBCONTRACT'));

-- 同一天同一币种只能有一条有效汇率(作废的不算)
CREATE UNIQUE INDEX "ExchangeRate_active_day" ON "ExchangeRate" ("currencyCode", "baseCurrencyCode", "date") WHERE active;
-- 同一国家不能有两个同名客户或供应商,不分大小写
CREATE UNIQUE INDEX "Customer_name_country" ON "Customer" (lower(name), country);
CREATE UNIQUE INDEX "Supplier_name_country" ON "Supplier" (lower(name), country);

-- ───────────── 初始资料(之后都可以在界面上改) ─────────────

INSERT INTO "Currency" (id, code, "nameZh", "nameEn", symbol, decimals, "updatedAt") VALUES
  (gen_random_uuid(), 'CNY', '人民币', 'Chinese Yuan', '¥', 2, now()),
  (gen_random_uuid(), 'USD', '美元', 'US Dollar', '$', 2, now()),
  (gen_random_uuid(), 'EUR', '欧元', 'Euro', '€', 2, now()),
  (gen_random_uuid(), 'GBP', '英镑', 'Pound Sterling', '£', 2, now()),
  (gen_random_uuid(), 'JPY', '日元', 'Japanese Yen', 'JP¥', 0, now()),
  (gen_random_uuid(), 'HKD', '港币', 'Hong Kong Dollar', 'HK$', 2, now()),
  (gen_random_uuid(), 'THB', '泰铢', 'Thai Baht', '฿', 2, now()),
  (gen_random_uuid(), 'AUD', '澳元', 'Australian Dollar', 'A$', 2, now()),
  (gen_random_uuid(), 'CAD', '加元', 'Canadian Dollar', 'C$', 2, now()),
  (gen_random_uuid(), 'SGD', '新加坡元', 'Singapore Dollar', 'S$', 2, now()),
  (gen_random_uuid(), 'KRW', '韩元', 'South Korean Won', '₩', 0, now()),
  (gen_random_uuid(), 'VND', '越南盾', 'Vietnamese Dong', '₫', 0, now());

INSERT INTO "Unit" (id, code, "nameZh", "nameEn", decimals, "updatedAt") VALUES
  (gen_random_uuid(), 'PCS', '个', 'Pieces', 0, now()),
  (gen_random_uuid(), 'SET', '套', 'Sets', 0, now()),
  (gen_random_uuid(), 'PAIR', '双', 'Pairs', 0, now()),
  (gen_random_uuid(), 'CTN', '箱', 'Cartons', 0, now()),
  (gen_random_uuid(), 'ROLL', '卷', 'Rolls', 0, now()),
  (gen_random_uuid(), 'SHEET', '张', 'Sheets', 0, now()),
  (gen_random_uuid(), 'KG', '千克', 'Kilograms', 3, now()),
  (gen_random_uuid(), 'M', '米', 'Metres', 3, now()),
  (gen_random_uuid(), 'M2', '平方米', 'Square metres', 3, now()),
  (gen_random_uuid(), 'L', '升', 'Litres', 3, now());

INSERT INTO "Port" (id, code, "nameZh", "nameEn", country, "updatedAt") VALUES
  (gen_random_uuid(), 'CNSHA', '上海', 'Shanghai', 'CN', now()),
  (gen_random_uuid(), 'CNNGB', '宁波', 'Ningbo', 'CN', now()),
  (gen_random_uuid(), 'CNYTN', '盐田', 'Yantian', 'CN', now()),
  (gen_random_uuid(), 'CNXMN', '厦门', 'Xiamen', 'CN', now()),
  (gen_random_uuid(), 'HKHKG', '香港', 'Hong Kong', 'HK', now()),
  (gen_random_uuid(), 'SGSIN', '新加坡', 'Singapore', 'SG', now()),
  (gen_random_uuid(), 'THLCH', '林查班', 'Laem Chabang', 'TH', now()),
  (gen_random_uuid(), 'THBKK', '曼谷', 'Bangkok', 'TH', now()),
  (gen_random_uuid(), 'USLAX', '洛杉矶', 'Los Angeles', 'US', now()),
  (gen_random_uuid(), 'USNYC', '纽约', 'New York', 'US', now()),
  (gen_random_uuid(), 'DEHAM', '汉堡', 'Hamburg', 'DE', now()),
  (gen_random_uuid(), 'NLRTM', '鹿特丹', 'Rotterdam', 'NL', now()),
  (gen_random_uuid(), 'BEANR', '安特卫普', 'Antwerp', 'BE', now()),
  (gen_random_uuid(), 'GBFXT', '费利克斯托', 'Felixstowe', 'GB', now()),
  (gen_random_uuid(), 'AEJEA', '杰贝阿里', 'Jebel Ali', 'AE', now()),
  (gen_random_uuid(), 'AUSYD', '悉尼', 'Sydney', 'AU', now());

INSERT INTO "PaymentTerm" (id, code, "nameZh", "nameEn", "depositPercent", "balanceTrigger", "balanceDays", "updatedAt") VALUES
  (gen_random_uuid(), 'TT100', '100% 预付', 'T/T 100% in advance', 100, 'BEFORE_SHIPMENT', 0, now()),
  (gen_random_uuid(), 'TT30-SHIP', '30% 定金,余款发货前付清', '30% T/T deposit, balance before shipment', 30, 'BEFORE_SHIPMENT', 0, now()),
  (gen_random_uuid(), 'TT30-BL', '30% 定金,余款见提单副本付', '30% T/T deposit, balance against copy of B/L', 30, 'BL_COPY', 0, now()),
  (gen_random_uuid(), 'LC-SIGHT', '即期信用证', 'L/C at sight', 0, 'LC_SIGHT', 0, now()),
  (gen_random_uuid(), 'OA30', '提单日后 30 天', 'O/A 30 days after B/L date', 0, 'BL_DATE', 30, now()),
  (gen_random_uuid(), 'OA60', '提单日后 60 天', 'O/A 60 days after B/L date', 0, 'BL_DATE', 60, now()),
  (gen_random_uuid(), 'NET30', '收货后 30 天', 'Net 30 days after delivery', 0, 'DELIVERY', 30, now());

INSERT INTO "Warehouse" (id, code, "nameZh", "nameEn", type, "updatedAt") VALUES
  (gen_random_uuid(), 'SUBCON', '外加工厂', 'Subcontractors', 'SUBCONTRACT', now());

-- 角色按蓝图的分工。'*' 表示全部权限,只有老板角色有
INSERT INTO "Role" (id, code, "nameZh", "nameEn", permissions, "updatedAt") VALUES
  (gen_random_uuid(), 'BOSS', '老板', 'Owner', ARRAY['*'], now()),
  (gen_random_uuid(), 'SALES', '业务员', 'Sales', ARRAY['customer.view','customer.edit','product.view','rate.view','basic.view'], now()),
  (gen_random_uuid(), 'PURCHASE', '采购', 'Purchasing', ARRAY['supplier.view','supplier.edit','product.view','product.edit','rate.view','basic.view'], now()),
  (gen_random_uuid(), 'PRODUCTION', '生产', 'Production', ARRAY['product.view','product.edit','warehouse.view','basic.view'], now()),
  (gen_random_uuid(), 'WAREHOUSE', '仓库', 'Warehouse', ARRAY['product.view','warehouse.view','warehouse.edit','basic.view'], now()),
  (gen_random_uuid(), 'SHIPPING', '单证', 'Shipping documents', ARRAY['customer.view','customer.viewAll','product.view','basic.view','basic.edit','company.view'], now()),
  (gen_random_uuid(), 'FINANCE', '财务', 'Finance', ARRAY['customer.view','customer.viewAll','customer.edit','customer.credit','supplier.view','supplier.edit','product.view','warehouse.view','rate.view','rate.edit','basic.view','basic.edit','company.view','company.edit','audit.view'], now()),
  (gen_random_uuid(), 'ADMIN', '系统管理员', 'System administrator', ARRAY['user.view','user.edit','role.view','role.edit','basic.view','basic.edit','warehouse.view','warehouse.edit','company.view','company.edit','audit.view'], now());
