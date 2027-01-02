-- 生产单、报工和外加工

-- AlterTable
ALTER TABLE "Expense" ADD COLUMN     "operationId" UUID;

-- CreateTable
CREATE TABLE "ProductionOrder" (
    "id" UUID NOT NULL,
    "code" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'DRAFT',
    "date" DATE NOT NULL,
    "dueDate" DATE,
    "productId" UUID NOT NULL,
    "productCode" TEXT NOT NULL,
    "nameZh" TEXT NOT NULL,
    "nameEn" TEXT NOT NULL DEFAULT '',
    "spec" TEXT NOT NULL DEFAULT '',
    "unitCode" TEXT NOT NULL,
    "quantity" DECIMAL(18,4) NOT NULL,
    "salesLineId" UUID,
    "salesOrderCode" TEXT NOT NULL DEFAULT '',
    "bomId" UUID,
    "bomRevision" INTEGER,
    "remark" TEXT NOT NULL DEFAULT '',
    "statusNote" TEXT NOT NULL DEFAULT '',
    "finishedOn" DATE,
    "version" INTEGER NOT NULL DEFAULT 1,
    "createdById" UUID,
    "createdByName" TEXT NOT NULL,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "ProductionOrder_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ProductionMaterial" (
    "id" UUID NOT NULL,
    "orderId" UUID NOT NULL,
    "position" INTEGER NOT NULL,
    "productId" UUID NOT NULL,
    "productCode" TEXT NOT NULL,
    "nameZh" TEXT NOT NULL,
    "nameEn" TEXT NOT NULL DEFAULT '',
    "spec" TEXT NOT NULL DEFAULT '',
    "unitCode" TEXT NOT NULL,
    "required" DECIMAL(18,4) NOT NULL,
    "operationId" UUID,
    "remark" TEXT NOT NULL DEFAULT '',

    CONSTRAINT "ProductionMaterial_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ProductionOperation" (
    "id" UUID NOT NULL,
    "orderId" UUID NOT NULL,
    "position" INTEGER NOT NULL,
    "name" TEXT NOT NULL,
    "type" TEXT NOT NULL,
    "supplierId" UUID,
    "supplierName" TEXT NOT NULL DEFAULT '',
    "dueDate" DATE,
    "remark" TEXT NOT NULL DEFAULT '',
    "bomOperationId" UUID,
    "unitFee" DECIMAL(18,6),
    "currencyCode" TEXT,
    "rate" DECIMAL(18,8),

    CONSTRAINT "ProductionOperation_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ProductionReport" (
    "id" UUID NOT NULL,
    "orderId" UUID NOT NULL,
    "operationId" UUID NOT NULL,
    "kind" TEXT NOT NULL,
    "date" DATE NOT NULL,
    "quantity" DECIMAL(18,4) NOT NULL,
    "scrap" DECIMAL(18,4) NOT NULL DEFAULT 0,
    "worker" TEXT NOT NULL DEFAULT '',
    "remark" TEXT NOT NULL DEFAULT '',
    "status" TEXT NOT NULL DEFAULT 'VALID',
    "createdById" UUID,
    "createdByName" TEXT NOT NULL,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "voidReason" TEXT NOT NULL DEFAULT '',
    "voidedByName" TEXT NOT NULL DEFAULT '',
    "voidedAt" TIMESTAMPTZ(3),

    CONSTRAINT "ProductionReport_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "ProductionOrder_code_key" ON "ProductionOrder"("code");

-- CreateIndex
CREATE INDEX "ProductionOrder_status_dueDate_idx" ON "ProductionOrder"("status", "dueDate");

-- CreateIndex
CREATE INDEX "ProductionOrder_productId_idx" ON "ProductionOrder"("productId");

-- CreateIndex
CREATE INDEX "ProductionOrder_salesLineId_idx" ON "ProductionOrder"("salesLineId");

-- CreateIndex
CREATE INDEX "ProductionMaterial_orderId_idx" ON "ProductionMaterial"("orderId");

-- CreateIndex
CREATE INDEX "ProductionMaterial_productId_idx" ON "ProductionMaterial"("productId");

-- CreateIndex
CREATE INDEX "ProductionOperation_supplierId_idx" ON "ProductionOperation"("supplierId");

-- CreateIndex
CREATE UNIQUE INDEX "ProductionOperation_orderId_position_key" ON "ProductionOperation"("orderId", "position");

-- CreateIndex
CREATE INDEX "ProductionReport_orderId_idx" ON "ProductionReport"("orderId");

-- CreateIndex
CREATE INDEX "ProductionReport_operationId_idx" ON "ProductionReport"("operationId");

-- CreateIndex
CREATE INDEX "Expense_operationId_idx" ON "Expense"("operationId");

-- AddForeignKey
ALTER TABLE "Expense" ADD CONSTRAINT "Expense_operationId_fkey" FOREIGN KEY ("operationId") REFERENCES "ProductionOperation"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ProductionOrder" ADD CONSTRAINT "ProductionOrder_productId_fkey" FOREIGN KEY ("productId") REFERENCES "Product"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ProductionOrder" ADD CONSTRAINT "ProductionOrder_salesLineId_fkey" FOREIGN KEY ("salesLineId") REFERENCES "SalesLine"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ProductionMaterial" ADD CONSTRAINT "ProductionMaterial_orderId_fkey" FOREIGN KEY ("orderId") REFERENCES "ProductionOrder"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ProductionMaterial" ADD CONSTRAINT "ProductionMaterial_productId_fkey" FOREIGN KEY ("productId") REFERENCES "Product"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ProductionMaterial" ADD CONSTRAINT "ProductionMaterial_operationId_fkey" FOREIGN KEY ("operationId") REFERENCES "ProductionOperation"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ProductionOperation" ADD CONSTRAINT "ProductionOperation_orderId_fkey" FOREIGN KEY ("orderId") REFERENCES "ProductionOrder"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ProductionOperation" ADD CONSTRAINT "ProductionOperation_supplierId_fkey" FOREIGN KEY ("supplierId") REFERENCES "Supplier"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ProductionReport" ADD CONSTRAINT "ProductionReport_orderId_fkey" FOREIGN KEY ("orderId") REFERENCES "ProductionOrder"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ProductionReport" ADD CONSTRAINT "ProductionReport_operationId_fkey" FOREIGN KEY ("operationId") REFERENCES "ProductionOperation"("id") ON DELETE RESTRICT ON UPDATE CASCADE;


-- ───────────── 手写部分 ─────────────

ALTER TABLE "ProductionOrder" ADD CONSTRAINT "ProductionOrder_status" CHECK (status IN ('DRAFT','EFFECTIVE','DONE','VOID') AND (status = 'DONE') = ("finishedOn" IS NOT NULL));
ALTER TABLE "ProductionOrder" ADD CONSTRAINT "ProductionOrder_quantity" CHECK (quantity > 0);
ALTER TABLE "ProductionMaterial" ADD CONSTRAINT "ProductionMaterial_required" CHECK (required > 0);
ALTER TABLE "ProductionOperation" ADD CONSTRAINT "ProductionOperation_type" CHECK (type IN ('INHOUSE','OUTSOURCED') AND "unitFee" >= 0 AND rate > 0);
ALTER TABLE "ProductionReport" ADD CONSTRAINT "ProductionReport_amounts" CHECK (
  kind IN ('REPORT','SEND','RECEIVE') AND status IN ('VALID','VOID') AND quantity >= 0 AND scrap >= 0 AND quantity + scrap > 0 AND (kind <> 'SEND' OR scrap = 0)
);
-- 一笔费用只能算到一个地方
ALTER TABLE "Expense" ADD CONSTRAINT "Expense_target" CHECK (num_nonnulls("shipmentId", "orderId", "operationId") <= 1);

-- 下达以后内容锁住,只有状态能变
CREATE FUNCTION protect_production() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  workflow text[] := ARRAY['status','statusNote','finishedOn','version','updatedAt'];
BEGIN
  IF TG_OP = 'DELETE' OR OLD.status = 'VOID' THEN
    RAISE EXCEPTION 'production order cannot be changed';
  END IF;
  IF NEW.code <> OLD.code THEN
    RAISE EXCEPTION 'production order identity is fixed';
  END IF;
  IF NEW.status <> OLD.status AND (OLD.status || '>' || NEW.status) NOT IN (
    'DRAFT>EFFECTIVE','DRAFT>VOID','EFFECTIVE>DRAFT','EFFECTIVE>DONE','DONE>EFFECTIVE'
  ) THEN
    RAISE EXCEPTION 'production status % cannot become %', OLD.status, NEW.status;
  END IF;
  IF OLD.status <> 'DRAFT' AND to_jsonb(NEW) - workflow <> to_jsonb(OLD) - workflow THEN
    RAISE EXCEPTION 'production order is locked';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER "ProductionOrder_protect" BEFORE UPDATE OR DELETE ON "ProductionOrder"
  FOR EACH ROW EXECUTE FUNCTION protect_production();

CREATE FUNCTION protect_production_line() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  order_status text;
BEGIN
  IF TG_OP = 'UPDATE' AND NEW."orderId" <> OLD."orderId" THEN
    RAISE EXCEPTION 'production line cannot move';
  END IF;
  SELECT status INTO order_status FROM "ProductionOrder" WHERE id = CASE WHEN TG_OP = 'DELETE' THEN OLD."orderId" ELSE NEW."orderId" END;
  IF order_status <> 'DRAFT' THEN
    RAISE EXCEPTION 'production order is locked';
  END IF;
  RETURN CASE WHEN TG_OP = 'DELETE' THEN OLD ELSE NEW END;
END $$;
CREATE TRIGGER "ProductionMaterial_protect" BEFORE INSERT OR UPDATE OR DELETE ON "ProductionMaterial"
  FOR EACH ROW EXECUTE FUNCTION protect_production_line();
CREATE TRIGGER "ProductionOperation_protect" BEFORE INSERT OR UPDATE OR DELETE ON "ProductionOperation"
  FOR EACH ROW EXECUTE FUNCTION protect_production_line();

-- 报工记录不能改,只能作废一次
CREATE FUNCTION protect_production_report() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  voiding text[] := ARRAY['status','voidReason','voidedByName','voidedAt'];
BEGIN
  IF TG_OP = 'DELETE' OR OLD.status = 'VOID' OR NEW.status <> 'VOID' OR to_jsonb(NEW) - voiding <> to_jsonb(OLD) - voiding THEN
    RAISE EXCEPTION 'production report cannot be changed';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER "ProductionReport_protect" BEFORE UPDATE OR DELETE ON "ProductionReport"
  FOR EACH ROW EXECUTE FUNCTION protect_production_report();

-- ───────────── 新权限(只加不减,并留下操作记录) ─────────────

WITH grants (code, added) AS (
  VALUES
    ('PRODUCTION', ARRAY['production.view','production.edit','production.report']),
    ('WAREHOUSE', ARRAY['production.view','production.stock']),
    ('PURCHASE', ARRAY['production.view']),
    ('FINANCE', ARRAY['production.view'])
), before AS (
  SELECT r.id, r.code, r.permissions, g.added FROM "Role" r JOIN grants g USING (code)
), updated AS (
  UPDATE "Role" r SET permissions = r.permissions || b.added, version = r.version + 1, "updatedAt" = now()
  FROM before b WHERE r.id = b.id
  RETURNING r.id, r.permissions
)
INSERT INTO "AuditLog" ("userName", entity, "entityId", label, action, changes)
SELECT '系统升级', 'roles', b.id::text, b.code, 'UPDATE',
  jsonb_build_object('permissions', jsonb_build_array(to_jsonb(b.permissions), to_jsonb(u.permissions)))
FROM before b JOIN updated u USING (id);
