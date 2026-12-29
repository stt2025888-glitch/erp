-- CreateTable
CREATE TABLE "Bom" (
    "id" UUID NOT NULL,
    "productId" UUID NOT NULL,
    "revision" INTEGER NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'DRAFT',
    "outputQty" DECIMAL(18,4) NOT NULL,
    "unitCode" TEXT NOT NULL,
    "remark" TEXT NOT NULL DEFAULT '',
    "version" INTEGER NOT NULL DEFAULT 1,
    "createdById" UUID,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "Bom_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "BomOperation" (
    "bomId" UUID NOT NULL,
    "id" UUID NOT NULL,
    "position" INTEGER NOT NULL,
    "name" TEXT NOT NULL,
    "type" TEXT NOT NULL,
    "supplierId" UUID,
    "remark" TEXT NOT NULL DEFAULT '',
    "unitFee" DECIMAL(18,6),
    "currencyCode" TEXT,

    CONSTRAINT "BomOperation_pkey" PRIMARY KEY ("bomId","id")
);

-- CreateTable
CREATE TABLE "BomLine" (
    "bomId" UUID NOT NULL,
    "id" UUID NOT NULL,
    "position" INTEGER NOT NULL,
    "productId" UUID NOT NULL,
    "quantity" DECIMAL(18,6) NOT NULL,
    "unitCode" TEXT NOT NULL,
    "scrapPercent" DECIMAL(5,2) NOT NULL DEFAULT 0,
    "operationId" UUID,
    "remark" TEXT NOT NULL DEFAULT '',

    CONSTRAINT "BomLine_pkey" PRIMARY KEY ("bomId","id")
);

-- CreateIndex
CREATE UNIQUE INDEX "Bom_productId_revision_key" ON "Bom"("productId", "revision");

-- CreateIndex
CREATE INDEX "BomLine_productId_idx" ON "BomLine"("productId");

-- AddForeignKey
ALTER TABLE "Bom" ADD CONSTRAINT "Bom_productId_fkey" FOREIGN KEY ("productId") REFERENCES "Product"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Bom" ADD CONSTRAINT "Bom_unitCode_fkey" FOREIGN KEY ("unitCode") REFERENCES "Unit"("code") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "BomOperation" ADD CONSTRAINT "BomOperation_bomId_fkey" FOREIGN KEY ("bomId") REFERENCES "Bom"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "BomOperation" ADD CONSTRAINT "BomOperation_supplierId_fkey" FOREIGN KEY ("supplierId") REFERENCES "Supplier"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "BomOperation" ADD CONSTRAINT "BomOperation_currencyCode_fkey" FOREIGN KEY ("currencyCode") REFERENCES "Currency"("code") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "BomLine" ADD CONSTRAINT "BomLine_bomId_fkey" FOREIGN KEY ("bomId") REFERENCES "Bom"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "BomLine" ADD CONSTRAINT "BomLine_productId_fkey" FOREIGN KEY ("productId") REFERENCES "Product"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "BomLine" ADD CONSTRAINT "BomLine_unitCode_fkey" FOREIGN KEY ("unitCode") REFERENCES "Unit"("code") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "BomLine" ADD CONSTRAINT "BomLine_bomId_operationId_fkey" FOREIGN KEY ("bomId", "operationId") REFERENCES "BomOperation"("bomId", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;



-- ───────────── 数据库层面的保护 ─────────────

ALTER TABLE "Bom" ADD CONSTRAINT "Bom_status" CHECK (status IN ('DRAFT','ACTIVE','RETIRED','VOID'));
ALTER TABLE "Bom" ADD CONSTRAINT "Bom_output" CHECK ("outputQty" > 0);
ALTER TABLE "BomLine" ADD CONSTRAINT "BomLine_quantity" CHECK (quantity > 0);
ALTER TABLE "BomLine" ADD CONSTRAINT "BomLine_scrap" CHECK ("scrapPercent" BETWEEN 0 AND 100);
ALTER TABLE "BomOperation" ADD CONSTRAINT "BomOperation_type" CHECK (type IN ('INHOUSE','OUTSOURCED'));
ALTER TABLE "BomOperation" ADD CONSTRAINT "BomOperation_supplier" CHECK (type = 'OUTSOURCED' OR "supplierId" IS NULL);
ALTER TABLE "BomOperation" ADD CONSTRAINT "BomOperation_fee" CHECK ("unitFee" >= 0 AND ("unitFee" IS NULL) = ("currencyCode" IS NULL));

-- 每个产品最多一个生效版本、一份草稿
CREATE UNIQUE INDEX "Bom_one_active" ON "Bom" ("productId") WHERE status = 'ACTIVE';
CREATE UNIQUE INDEX "Bom_one_draft" ON "Bom" ("productId") WHERE status = 'DRAFT';

-- 不能删除,不能改回草稿;不是草稿后内容不能再改
CREATE FUNCTION protect_bom() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'BOM cannot be deleted';
  END IF;
  IF NEW."productId" <> OLD."productId" OR NEW.revision <> OLD.revision THEN
    RAISE EXCEPTION 'BOM product and revision are fixed';
  END IF;
  IF OLD.status <> 'DRAFT' AND (
    NEW.status = 'DRAFT' OR (OLD.status = 'VOID' AND NEW.status <> 'VOID')
    OR NEW."outputQty" <> OLD."outputQty" OR NEW."unitCode" <> OLD."unitCode" OR NEW.remark <> OLD.remark
  ) THEN
    RAISE EXCEPTION 'BOM is locked';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER "Bom_protect" BEFORE UPDATE OR DELETE ON "Bom"
  FOR EACH ROW EXECUTE FUNCTION protect_bom();

-- 用料和工序只有在草稿时能改;唯一例外是加工费
CREATE FUNCTION protect_bom_content() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  bom_id uuid := CASE WHEN TG_OP = 'DELETE' THEN OLD."bomId" ELSE NEW."bomId" END;
  bom_status text;
BEGIN
  SELECT status INTO bom_status FROM "Bom" WHERE id = bom_id;
  IF bom_status <> 'DRAFT' THEN
    IF NOT (
      TG_OP = 'UPDATE' AND TG_TABLE_NAME = 'BomOperation' AND bom_status <> 'VOID'
      AND to_jsonb(NEW) - 'unitFee' - 'currencyCode' = to_jsonb(OLD) - 'unitFee' - 'currencyCode'
    ) THEN
      RAISE EXCEPTION 'BOM is locked';
    END IF;
  END IF;
  IF TG_OP = 'UPDATE' AND NEW."bomId" <> OLD."bomId" THEN
    RAISE EXCEPTION 'BOM is locked';
  END IF;
  RETURN CASE WHEN TG_OP = 'DELETE' THEN OLD ELSE NEW END;
END $$;
CREATE TRIGGER "BomLine_protect" BEFORE INSERT OR UPDATE OR DELETE ON "BomLine"
  FOR EACH ROW EXECUTE FUNCTION protect_bom_content();
CREATE TRIGGER "BomOperation_protect" BEFORE INSERT OR UPDATE OR DELETE ON "BomOperation"
  FOR EACH ROW EXECUTE FUNCTION protect_bom_content();

-- ───────────── 新权限(只加不减,并留下操作记录) ─────────────

WITH grants (code, added) AS (
  VALUES
    ('PRODUCTION', ARRAY['bom.view','bom.edit']),
    ('PURCHASE', ARRAY['bom.view']),
    ('WAREHOUSE', ARRAY['bom.view']),
    ('FINANCE', ARRAY['bom.view','bom.cost'])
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
