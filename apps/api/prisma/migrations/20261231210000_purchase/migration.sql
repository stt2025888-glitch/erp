-- 采购:采购单、变更和审批额度。规则见 docs/purchase.md

-- CreateTable
CREATE TABLE "PurchaseOrder" (
    "id" UUID NOT NULL,
    "code" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'DRAFT',
    "revision" INTEGER NOT NULL DEFAULT 1,
    "date" DATE NOT NULL,
    "supplierId" UUID NOT NULL,
    "supplierCode" TEXT NOT NULL,
    "supplierName" TEXT NOT NULL,
    "supplierNameEn" TEXT NOT NULL DEFAULT '',
    "supplierAddress" TEXT NOT NULL DEFAULT '',
    "contactName" TEXT NOT NULL DEFAULT '',
    "currencyCode" TEXT NOT NULL,
    "currencyDecimals" INTEGER NOT NULL,
    "baseCurrencyCode" TEXT NOT NULL,
    "rate" DECIMAL(18,8),
    "rateDate" DATE,
    "paymentTermId" UUID,
    "paymentTerm" JSONB,
    "deliveryDate" DATE,
    "deliverTo" TEXT NOT NULL DEFAULT '',
    "tolerancePercent" DECIMAL(5,2) NOT NULL DEFAULT 0,
    "buyer" JSONB NOT NULL,
    "total" DECIMAL(18,4) NOT NULL,
    "baseTotal" DECIMAL(18,4),
    "remark" TEXT NOT NULL DEFAULT '',
    "internalNote" TEXT NOT NULL DEFAULT '',
    "approvalReasons" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "statusNote" TEXT NOT NULL DEFAULT '',
    "version" INTEGER NOT NULL DEFAULT 1,
    "createdById" UUID,
    "createdByName" TEXT NOT NULL,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "PurchaseOrder_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "PurchaseLine" (
    "id" UUID NOT NULL,
    "orderId" UUID NOT NULL,
    "position" INTEGER NOT NULL,
    "productId" UUID NOT NULL,
    "productCode" TEXT NOT NULL,
    "nameZh" TEXT NOT NULL,
    "nameEn" TEXT NOT NULL DEFAULT '',
    "spec" TEXT NOT NULL DEFAULT '',
    "unitCode" TEXT NOT NULL,
    "quantity" DECIMAL(18,4) NOT NULL,
    "unitPrice" DECIMAL(18,6) NOT NULL,
    "amount" DECIMAL(18,4) NOT NULL,
    "remark" TEXT NOT NULL DEFAULT '',
    "salesLineId" UUID,
    "salesOrderCode" TEXT NOT NULL DEFAULT '',

    CONSTRAINT "PurchaseLine_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "PurchaseChange" (
    "id" UUID NOT NULL,
    "orderId" UUID NOT NULL,
    "status" TEXT NOT NULL,
    "revision" INTEGER,
    "reason" TEXT NOT NULL,
    "content" JSONB NOT NULL,
    "before" JSONB,
    "approvalReasons" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "note" TEXT NOT NULL DEFAULT '',
    "createdById" UUID,
    "createdByName" TEXT NOT NULL,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "decidedByName" TEXT,
    "decidedAt" TIMESTAMPTZ(3),

    CONSTRAINT "PurchaseChange_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "PurchaseSetting" (
    "id" INTEGER NOT NULL DEFAULT 1,
    "approvalLimit" DECIMAL(18,2),
    "version" INTEGER NOT NULL DEFAULT 1,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "PurchaseSetting_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "PurchaseOrder_code_key" ON "PurchaseOrder"("code");

-- CreateIndex
CREATE INDEX "PurchaseOrder_date_idx" ON "PurchaseOrder"("date");

-- CreateIndex
CREATE INDEX "PurchaseOrder_supplierId_idx" ON "PurchaseOrder"("supplierId");

-- CreateIndex
CREATE INDEX "PurchaseOrder_status_idx" ON "PurchaseOrder"("status");

-- CreateIndex
CREATE INDEX "PurchaseLine_orderId_idx" ON "PurchaseLine"("orderId");

-- CreateIndex
CREATE INDEX "PurchaseLine_productId_idx" ON "PurchaseLine"("productId");

-- CreateIndex
CREATE INDEX "PurchaseLine_salesLineId_idx" ON "PurchaseLine"("salesLineId");

-- CreateIndex
CREATE INDEX "PurchaseChange_orderId_idx" ON "PurchaseChange"("orderId");

-- AddForeignKey
ALTER TABLE "PurchaseOrder" ADD CONSTRAINT "PurchaseOrder_supplierId_fkey" FOREIGN KEY ("supplierId") REFERENCES "Supplier"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PurchaseOrder" ADD CONSTRAINT "PurchaseOrder_currencyCode_fkey" FOREIGN KEY ("currencyCode") REFERENCES "Currency"("code") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "PurchaseLine" ADD CONSTRAINT "PurchaseLine_orderId_fkey" FOREIGN KEY ("orderId") REFERENCES "PurchaseOrder"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PurchaseLine" ADD CONSTRAINT "PurchaseLine_productId_fkey" FOREIGN KEY ("productId") REFERENCES "Product"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PurchaseLine" ADD CONSTRAINT "PurchaseLine_unitCode_fkey" FOREIGN KEY ("unitCode") REFERENCES "Unit"("code") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "PurchaseChange" ADD CONSTRAINT "PurchaseChange_orderId_fkey" FOREIGN KEY ("orderId") REFERENCES "PurchaseOrder"("id") ON DELETE RESTRICT ON UPDATE CASCADE;


-- ───────────── 手写部分 ─────────────

ALTER TABLE "PurchaseOrder" ADD CONSTRAINT "PurchaseOrder_status" CHECK (status IN ('DRAFT','PENDING','EFFECTIVE','DONE','VOID'));
ALTER TABLE "PurchaseOrder" ADD CONSTRAINT "PurchaseOrder_amounts" CHECK (total >= 0 AND "baseTotal" >= 0 AND rate > 0);
ALTER TABLE "PurchaseOrder" ADD CONSTRAINT "PurchaseOrder_rate" CHECK (
  status IN ('DRAFT','VOID') OR (rate IS NOT NULL AND "baseTotal" IS NOT NULL AND "deliveryDate" IS NOT NULL)
);
ALTER TABLE "PurchaseOrder" ADD CONSTRAINT "PurchaseOrder_tolerance" CHECK ("tolerancePercent" BETWEEN 0 AND 100);
ALTER TABLE "PurchaseLine" ADD CONSTRAINT "PurchaseLine_amounts" CHECK (quantity > 0 AND "unitPrice" >= 0 AND amount >= 0);
ALTER TABLE "PurchaseChange" ADD CONSTRAINT "PurchaseChange_status" CHECK (status IN ('PENDING','APPLIED','REJECTED','WITHDRAWN'));
ALTER TABLE "PurchaseSetting" ADD CONSTRAINT "PurchaseSetting_single_row" CHECK (id = 1);
ALTER TABLE "PurchaseSetting" ADD CONSTRAINT "PurchaseSetting_limit" CHECK ("approvalLimit" >= 0);
-- 同一张采购单同时只能有一个变更在等审批
CREATE UNIQUE INDEX "PurchaseChange_one_pending" ON "PurchaseChange" ("orderId") WHERE status = 'PENDING';

-- 生效后内容锁住,只有执行变更时能改;供应商、币种、日期和汇率始终不变
CREATE FUNCTION protect_purchase_order() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  workflow text[] := ARRAY['status','statusNote','approvalReasons','version','updatedAt'];
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'purchase order cannot be deleted';
  END IF;
  IF NEW.code <> OLD.code THEN
    RAISE EXCEPTION 'purchase order identity is fixed';
  END IF;
  IF NEW.status <> OLD.status AND (OLD.status || '>' || NEW.status) NOT IN (
    'DRAFT>PENDING','DRAFT>EFFECTIVE','DRAFT>VOID','PENDING>DRAFT','PENDING>EFFECTIVE',
    'EFFECTIVE>DONE','EFFECTIVE>VOID','DONE>EFFECTIVE'
  ) THEN
    RAISE EXCEPTION 'purchase order status % cannot become %', OLD.status, NEW.status;
  END IF;
  IF OLD.status <> 'DRAFT' AND to_jsonb(NEW) - workflow <> to_jsonb(OLD) - workflow THEN
    IF OLD.status <> 'EFFECTIVE' OR current_setting('erp.purchase_change', true) IS DISTINCT FROM OLD.id::text
      OR NEW.revision <> OLD.revision + 1 OR NEW."supplierId" <> OLD."supplierId"
      OR NEW."currencyCode" <> OLD."currencyCode" OR NEW.date <> OLD.date OR NEW.rate <> OLD.rate THEN
      RAISE EXCEPTION 'purchase order is locked';
    END IF;
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER "PurchaseOrder_protect" BEFORE UPDATE OR DELETE ON "PurchaseOrder"
  FOR EACH ROW EXECUTE FUNCTION protect_purchase_order();

CREATE FUNCTION protect_purchase_line() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  order_id uuid := CASE WHEN TG_OP = 'DELETE' THEN OLD."orderId" ELSE NEW."orderId" END;
  order_status text;
BEGIN
  IF TG_OP = 'UPDATE' AND NEW."orderId" <> OLD."orderId" THEN
    RAISE EXCEPTION 'purchase line cannot move';
  END IF;
  SELECT status INTO order_status FROM "PurchaseOrder" WHERE id = order_id;
  IF order_status <> 'DRAFT' AND NOT (
    order_status = 'EFFECTIVE' AND current_setting('erp.purchase_change', true) IS NOT DISTINCT FROM order_id::text
  ) THEN
    RAISE EXCEPTION 'purchase order is locked';
  END IF;
  RETURN CASE WHEN TG_OP = 'DELETE' THEN OLD ELSE NEW END;
END $$;
CREATE TRIGGER "PurchaseLine_protect" BEFORE INSERT OR UPDATE OR DELETE ON "PurchaseLine"
  FOR EACH ROW EXECUTE FUNCTION protect_purchase_line();

CREATE FUNCTION protect_purchase_change() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' OR OLD.status <> 'PENDING' OR NEW.content <> OLD.content
    OR NEW.reason <> OLD.reason OR NEW."orderId" <> OLD."orderId" THEN
    RAISE EXCEPTION 'purchase change is locked';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER "PurchaseChange_protect" BEFORE UPDATE OR DELETE ON "PurchaseChange"
  FOR EACH ROW EXECUTE FUNCTION protect_purchase_change();

INSERT INTO "PurchaseSetting" (id, "updatedAt") VALUES (1, now());

-- ───────────── 新权限(只加不减,并留下操作记录) ─────────────

WITH grants (code, added) AS (
  VALUES
    ('PURCHASE', ARRAY['purchase.view','purchase.edit']),
    ('WAREHOUSE', ARRAY['purchase.receive']),
    ('FINANCE', ARRAY['purchase.view'])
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
