-- 验货:来料、生产和出货前

-- CreateTable
CREATE TABLE "Inspection" (
    "id" UUID NOT NULL,
    "code" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'DRAFT',
    "kind" TEXT NOT NULL,
    "result" TEXT,
    "date" DATE NOT NULL,
    "purchaseOrderId" UUID,
    "productionOrderId" UUID,
    "shipmentId" UUID,
    "sourceCode" TEXT NOT NULL DEFAULT '',
    "supplierName" TEXT NOT NULL DEFAULT '',
    "productId" UUID NOT NULL,
    "productCode" TEXT NOT NULL,
    "nameZh" TEXT NOT NULL,
    "nameEn" TEXT NOT NULL DEFAULT '',
    "spec" TEXT NOT NULL DEFAULT '',
    "unitCode" TEXT NOT NULL,
    "batchNo" TEXT NOT NULL DEFAULT '',
    "lotQuantity" DECIMAL(18,4) NOT NULL,
    "inspector" TEXT NOT NULL,
    "place" TEXT NOT NULL DEFAULT '',
    "level" TEXT NOT NULL,
    "aqlMajor" TEXT NOT NULL,
    "aqlMinor" TEXT NOT NULL,
    "letter" TEXT NOT NULL DEFAULT '',
    "sampleSize" INTEGER NOT NULL,
    "acceptMajor" INTEGER NOT NULL,
    "acceptMinor" INTEGER NOT NULL,
    "checks" JSONB NOT NULL DEFAULT '[]',
    "remark" TEXT NOT NULL DEFAULT '',
    "conclusion" TEXT NOT NULL DEFAULT '',
    "version" INTEGER NOT NULL DEFAULT 1,
    "createdById" UUID,
    "createdByName" TEXT NOT NULL,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL,
    "doneByName" TEXT NOT NULL DEFAULT '',
    "doneAt" TIMESTAMPTZ(3),
    "voidReason" TEXT NOT NULL DEFAULT '',
    "voidedByName" TEXT NOT NULL DEFAULT '',
    "voidedAt" TIMESTAMPTZ(3),

    CONSTRAINT "Inspection_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "InspectionDefect" (
    "id" BIGSERIAL NOT NULL,
    "inspectionId" UUID NOT NULL,
    "position" INTEGER NOT NULL,
    "name" TEXT NOT NULL,
    "severity" TEXT NOT NULL,
    "quantity" INTEGER NOT NULL,
    "note" TEXT NOT NULL DEFAULT '',

    CONSTRAINT "InspectionDefect_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "InspectionFile" (
    "id" UUID NOT NULL,
    "inspectionId" UUID NOT NULL,
    "name" TEXT NOT NULL,
    "mime" TEXT NOT NULL,
    "size" INTEGER NOT NULL,
    "content" BYTEA NOT NULL,
    "createdById" UUID NOT NULL,
    "createdByName" TEXT NOT NULL,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "removedAt" TIMESTAMPTZ(3),
    "removedByName" TEXT NOT NULL DEFAULT '',

    CONSTRAINT "InspectionFile_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "Inspection_code_key" ON "Inspection"("code");

-- CreateIndex
CREATE INDEX "Inspection_date_idx" ON "Inspection"("date");

-- CreateIndex
CREATE INDEX "Inspection_status_idx" ON "Inspection"("status");

-- CreateIndex
CREATE INDEX "Inspection_productId_batchNo_idx" ON "Inspection"("productId", "batchNo");

-- CreateIndex
CREATE INDEX "Inspection_purchaseOrderId_idx" ON "Inspection"("purchaseOrderId");

-- CreateIndex
CREATE INDEX "Inspection_productionOrderId_idx" ON "Inspection"("productionOrderId");

-- CreateIndex
CREATE INDEX "Inspection_shipmentId_idx" ON "Inspection"("shipmentId");

-- CreateIndex
CREATE INDEX "InspectionDefect_inspectionId_idx" ON "InspectionDefect"("inspectionId");

-- CreateIndex
CREATE INDEX "InspectionFile_inspectionId_createdAt_idx" ON "InspectionFile"("inspectionId", "createdAt");

-- AddForeignKey
ALTER TABLE "Inspection" ADD CONSTRAINT "Inspection_productId_fkey" FOREIGN KEY ("productId") REFERENCES "Product"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Inspection" ADD CONSTRAINT "Inspection_purchaseOrderId_fkey" FOREIGN KEY ("purchaseOrderId") REFERENCES "PurchaseOrder"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Inspection" ADD CONSTRAINT "Inspection_productionOrderId_fkey" FOREIGN KEY ("productionOrderId") REFERENCES "ProductionOrder"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Inspection" ADD CONSTRAINT "Inspection_shipmentId_fkey" FOREIGN KEY ("shipmentId") REFERENCES "Shipment"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "InspectionDefect" ADD CONSTRAINT "InspectionDefect_inspectionId_fkey" FOREIGN KEY ("inspectionId") REFERENCES "Inspection"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "InspectionFile" ADD CONSTRAINT "InspectionFile_inspectionId_fkey" FOREIGN KEY ("inspectionId") REFERENCES "Inspection"("id") ON DELETE RESTRICT ON UPDATE CASCADE;


-- ───────────── 手写部分 ─────────────

ALTER TABLE "Inspection" ADD CONSTRAINT "Inspection_check" CHECK (
  status IN ('DRAFT','DONE','VOID') AND kind IN ('INCOMING','PROCESS','FINAL') AND (result IS NULL OR result IN ('PASS','ACCEPTED','FAIL'))
  AND (status <> 'DONE' OR result IS NOT NULL) AND "lotQuantity" > 0 AND "sampleSize" > 0 AND "acceptMajor" >= 0 AND "acceptMinor" >= 0
  AND num_nonnulls("purchaseOrderId", "productionOrderId", "shipmentId") = 1
);
ALTER TABLE "InspectionDefect" ADD CONSTRAINT "InspectionDefect_check" CHECK (severity IN ('CRITICAL','MAJOR','MINOR') AND quantity > 0);

-- 有结论以后内容不能改,只能写原因作废;作废以后什么都不能改
CREATE FUNCTION protect_inspection() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  marks text[] := ARRAY['status','version','updatedAt','voidReason','voidedByName','voidedAt'];
BEGIN
  IF TG_OP = 'DELETE' OR OLD.status = 'VOID' THEN
    RAISE EXCEPTION 'record is locked';
  END IF;
  IF OLD.status = 'DONE' AND (NEW.status <> 'VOID' OR to_jsonb(NEW) - marks <> to_jsonb(OLD) - marks) THEN
    RAISE EXCEPTION 'record is locked';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER "Inspection_protect" BEFORE UPDATE OR DELETE ON "Inspection" FOR EACH ROW EXECUTE FUNCTION protect_inspection();

-- 还在验的时候缺陷清单整份换掉,改了什么在操作记录里
CREATE FUNCTION protect_inspection_defect() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF (SELECT status FROM "Inspection" WHERE id = COALESCE(NEW."inspectionId", OLD."inspectionId")) <> 'DRAFT' THEN
    RAISE EXCEPTION 'record is locked';
  END IF;
  RETURN COALESCE(NEW, OLD);
END $$;
CREATE TRIGGER "InspectionDefect_protect" BEFORE INSERT OR UPDATE OR DELETE ON "InspectionDefect" FOR EACH ROW EXECUTE FUNCTION protect_inspection_defect();

CREATE FUNCTION protect_inspection_file() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  marks text[] := ARRAY['removedAt','removedByName'];
BEGIN
  IF TG_OP = 'DELETE' OR OLD."removedAt" IS NOT NULL OR to_jsonb(NEW) - marks <> to_jsonb(OLD) - marks THEN
    RAISE EXCEPTION 'record is locked';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER "InspectionFile_protect" BEFORE UPDATE OR DELETE ON "InspectionFile" FOR EACH ROW EXECUTE FUNCTION protect_inspection_file();

-- ───────────── 新角色和新权限(只加不减,并留下操作记录) ─────────────

WITH added AS (
  INSERT INTO "Role" (id, code, "nameZh", "nameEn", description, permissions, "updatedAt") VALUES
    (gen_random_uuid(), 'INSPECTOR', '质检', 'Inspector', '来料检验、生产检验和出货前验货，看得到产品和库存数量，看不到价格',
     ARRAY['inspection.view','inspection.edit','product.view','stock.view','production.view'], now())
  ON CONFLICT (code) DO NOTHING
  RETURNING id, code, permissions
)
INSERT INTO "AuditLog" ("userName", entity, "entityId", label, action, changes)
SELECT '系统升级', 'roles', id::text, code, 'CREATE',
  jsonb_build_object('permissions', jsonb_build_array('[]'::jsonb, to_jsonb(permissions)))
FROM added;

WITH grants (code, added) AS (
  VALUES
    ('ENGINEER', ARRAY['inspection.view','inspection.edit']),
    ('PRODUCTION', ARRAY['inspection.view','inspection.edit']),
    ('WAREHOUSE', ARRAY['inspection.view']),
    ('PURCHASE', ARRAY['inspection.view']),
    ('SHIPPING', ARRAY['inspection.view'])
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
