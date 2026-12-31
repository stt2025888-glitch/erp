-- 库存:单据、流水、现存量、批次、订单预留、按月锁账。只加新表,不改已有的表和资料

-- CreateTable
CREATE TABLE "StockDocument" (
    "id" UUID NOT NULL,
    "code" TEXT NOT NULL,
    "kind" TEXT NOT NULL,
    "date" DATE NOT NULL,
    "partnerName" TEXT NOT NULL DEFAULT '',
    "sourceId" UUID,
    "sourceCode" TEXT NOT NULL DEFAULT '',
    "remark" TEXT NOT NULL DEFAULT '',
    "reversalOfId" UUID,
    "createdById" UUID NOT NULL,
    "createdByName" TEXT NOT NULL,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "StockDocument_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "StockMove" (
    "id" BIGSERIAL NOT NULL,
    "documentId" UUID NOT NULL,
    "position" INTEGER NOT NULL,
    "productId" UUID NOT NULL,
    "productCode" TEXT NOT NULL,
    "nameZh" TEXT NOT NULL,
    "nameEn" TEXT NOT NULL DEFAULT '',
    "spec" TEXT NOT NULL DEFAULT '',
    "unitCode" TEXT NOT NULL,
    "locationId" UUID,
    "warehouseCode" TEXT NOT NULL DEFAULT '',
    "locationCode" TEXT NOT NULL DEFAULT '',
    "batchNo" TEXT NOT NULL DEFAULT '',
    "serialNo" TEXT NOT NULL DEFAULT '',
    "quantity" DECIMAL(18,4) NOT NULL,
    "amount" DECIMAL(18,4) NOT NULL,
    "refId" UUID,
    "remark" TEXT NOT NULL DEFAULT '',

    CONSTRAINT "StockMove_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "StockBalance" (
    "productId" UUID NOT NULL,
    "locationId" UUID NOT NULL,
    "batchNo" TEXT NOT NULL,
    "serialNo" TEXT NOT NULL,
    "quantity" DECIMAL(18,4) NOT NULL,

    CONSTRAINT "StockBalance_pkey" PRIMARY KEY ("productId","locationId","batchNo","serialNo")
);

-- CreateTable
CREATE TABLE "StockValue" (
    "productId" UUID NOT NULL,
    "quantity" DECIMAL(18,4) NOT NULL DEFAULT 0,
    "amount" DECIMAL(18,4) NOT NULL DEFAULT 0,

    CONSTRAINT "StockValue_pkey" PRIMARY KEY ("productId")
);

-- CreateTable
CREATE TABLE "StockBatch" (
    "productId" UUID NOT NULL,
    "batchNo" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'PASSED',
    "date" DATE NOT NULL,
    "sourceCode" TEXT NOT NULL DEFAULT '',
    "partnerName" TEXT NOT NULL DEFAULT '',
    "note" TEXT NOT NULL DEFAULT '',
    "version" INTEGER NOT NULL DEFAULT 1,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "StockBatch_pkey" PRIMARY KEY ("productId","batchNo")
);

-- CreateTable
CREATE TABLE "StockReservation" (
    "salesLineId" UUID NOT NULL,
    "productId" UUID NOT NULL,
    "quantity" DECIMAL(18,4) NOT NULL,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "StockReservation_pkey" PRIMARY KEY ("salesLineId")
);

-- CreateTable
CREATE TABLE "PeriodLock" (
    "id" INTEGER NOT NULL DEFAULT 1,
    "lockedThrough" DATE,
    "version" INTEGER NOT NULL DEFAULT 1,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "PeriodLock_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "StockDocument_code_key" ON "StockDocument"("code");

-- CreateIndex
CREATE UNIQUE INDEX "StockDocument_reversalOfId_key" ON "StockDocument"("reversalOfId");

-- CreateIndex
CREATE INDEX "StockDocument_date_idx" ON "StockDocument"("date");

-- CreateIndex
CREATE INDEX "StockDocument_kind_date_idx" ON "StockDocument"("kind", "date");

-- CreateIndex
CREATE INDEX "StockDocument_sourceId_idx" ON "StockDocument"("sourceId");

-- CreateIndex
CREATE INDEX "StockMove_documentId_idx" ON "StockMove"("documentId");

-- CreateIndex
CREATE INDEX "StockMove_productId_id_idx" ON "StockMove"("productId", "id");

-- CreateIndex
CREATE INDEX "StockMove_refId_idx" ON "StockMove"("refId");

-- CreateIndex
CREATE INDEX "StockBalance_locationId_idx" ON "StockBalance"("locationId");

-- CreateIndex
CREATE INDEX "StockReservation_productId_idx" ON "StockReservation"("productId");

-- AddForeignKey
ALTER TABLE "StockDocument" ADD CONSTRAINT "StockDocument_reversalOfId_fkey" FOREIGN KEY ("reversalOfId") REFERENCES "StockDocument"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "StockMove" ADD CONSTRAINT "StockMove_documentId_fkey" FOREIGN KEY ("documentId") REFERENCES "StockDocument"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "StockMove" ADD CONSTRAINT "StockMove_productId_fkey" FOREIGN KEY ("productId") REFERENCES "Product"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "StockMove" ADD CONSTRAINT "StockMove_locationId_fkey" FOREIGN KEY ("locationId") REFERENCES "Location"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "StockBalance" ADD CONSTRAINT "StockBalance_productId_fkey" FOREIGN KEY ("productId") REFERENCES "Product"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "StockBalance" ADD CONSTRAINT "StockBalance_locationId_fkey" FOREIGN KEY ("locationId") REFERENCES "Location"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "StockValue" ADD CONSTRAINT "StockValue_productId_fkey" FOREIGN KEY ("productId") REFERENCES "Product"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "StockBatch" ADD CONSTRAINT "StockBatch_productId_fkey" FOREIGN KEY ("productId") REFERENCES "Product"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "StockReservation" ADD CONSTRAINT "StockReservation_salesLineId_fkey" FOREIGN KEY ("salesLineId") REFERENCES "SalesLine"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "StockReservation" ADD CONSTRAINT "StockReservation_productId_fkey" FOREIGN KEY ("productId") REFERENCES "Product"("id") ON DELETE RESTRICT ON UPDATE CASCADE;


-- ───────────── 手写部分 ─────────────

ALTER TABLE "StockDocument" ADD CONSTRAINT "StockDocument_kind" CHECK (kind IN (
  'IN','OUT','TRANSFER','COUNT','REVALUE','PURCHASE','PURCHASE_RETURN','ISSUE','MATERIAL_RETURN','SUBCONTRACT','FINISH','SHIPMENT','CUSTOMER_RETURN'
));
-- 有数量的一定有仓位;调整成本的只有金额。金额和数量的方向要一致
ALTER TABLE "StockMove" ADD CONSTRAINT "StockMove_quantity" CHECK (
  CASE WHEN quantity = 0 THEN "locationId" IS NULL AND amount <> 0
       ELSE "locationId" IS NOT NULL AND amount * quantity >= 0 END
);
ALTER TABLE "StockMove" ADD CONSTRAINT "StockMove_serial" CHECK ("serialNo" = '' OR quantity IN (1, -1));
ALTER TABLE "StockBalance" ADD CONSTRAINT "StockBalance_quantity" CHECK (quantity >= 0 AND ("serialNo" = '' OR quantity <= 1));
ALTER TABLE "StockValue" ADD CONSTRAINT "StockValue_amounts" CHECK (quantity >= 0 AND amount >= 0 AND (quantity > 0 OR amount = 0));
ALTER TABLE "StockBatch" ADD CONSTRAINT "StockBatch_status" CHECK (status IN ('PENDING','PASSED','REJECTED') AND "batchNo" <> '');
ALTER TABLE "StockReservation" ADD CONSTRAINT "StockReservation_quantity" CHECK (quantity >= 0);
ALTER TABLE "PeriodLock" ADD CONSTRAINT "PeriodLock_single_row" CHECK (id = 1);

-- 同一个序列号同一时间只能在一个地方
CREATE UNIQUE INDEX "StockBalance_one_serial" ON "StockBalance" ("productId", "serialNo") WHERE "serialNo" <> '' AND quantity > 0;
-- 查现有库存时跳过已经用完的
CREATE INDEX "StockBalance_in_stock" ON "StockBalance" ("productId") WHERE quantity > 0;

-- 单据和流水只能新增
CREATE TRIGGER "StockDocument_append_only" BEFORE UPDATE OR DELETE ON "StockDocument"
  FOR EACH ROW EXECUTE FUNCTION forbid_change();
CREATE TRIGGER "StockDocument_no_truncate" BEFORE TRUNCATE ON "StockDocument"
  FOR EACH STATEMENT EXECUTE FUNCTION forbid_change();
CREATE TRIGGER "StockMove_append_only" BEFORE UPDATE OR DELETE ON "StockMove"
  FOR EACH ROW EXECUTE FUNCTION forbid_change();
CREATE TRIGGER "StockMove_no_truncate" BEFORE TRUNCATE ON "StockMove"
  FOR EACH STATEMENT EXECUTE FUNCTION forbid_change();

-- 现存量和库存金额永远等于流水的合计。扣成负数时上面的 CHECK 会拦住,整张单据都不会保存
CREATE FUNCTION apply_stock_move() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  INSERT INTO "StockValue" ("productId") VALUES (NEW."productId") ON CONFLICT DO NOTHING;
  UPDATE "StockValue" SET quantity = quantity + NEW.quantity, amount = amount + NEW.amount
    WHERE "productId" = NEW."productId";
  IF NEW.quantity <> 0 THEN
    INSERT INTO "StockBalance" ("productId", "locationId", "batchNo", "serialNo", quantity)
      VALUES (NEW."productId", NEW."locationId", NEW."batchNo", NEW."serialNo", 0) ON CONFLICT DO NOTHING;
    UPDATE "StockBalance" SET quantity = quantity + NEW.quantity
      WHERE "productId" = NEW."productId" AND "locationId" = NEW."locationId"
        AND "batchNo" = NEW."batchNo" AND "serialNo" = NEW."serialNo";
  END IF;
  RETURN NULL;
END $$;
CREATE TRIGGER "StockMove_apply" AFTER INSERT ON "StockMove"
  FOR EACH ROW EXECUTE FUNCTION apply_stock_move();

-- 不经过流水就不能改。唯一例外是先放一行 0,用来加锁
CREATE FUNCTION protect_stock_total() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF pg_trigger_depth() < 2 AND NOT (TG_OP = 'INSERT' AND NEW.quantity = 0) THEN
    RAISE EXCEPTION '% follows the stock moves', TG_TABLE_NAME;
  END IF;
  RETURN CASE WHEN TG_OP = 'DELETE' THEN OLD ELSE NEW END;
END $$;
CREATE TRIGGER "StockValue_protect" BEFORE INSERT OR UPDATE OR DELETE ON "StockValue"
  FOR EACH ROW EXECUTE FUNCTION protect_stock_total();
CREATE TRIGGER "StockBalance_protect" BEFORE INSERT OR UPDATE OR DELETE ON "StockBalance"
  FOR EACH ROW EXECUTE FUNCTION protect_stock_total();

INSERT INTO "PeriodLock" (id, "updatedAt") VALUES (1, now());

-- ───────────── 新权限(只加不减,并留下操作记录) ─────────────

WITH grants (code, added) AS (
  VALUES
    ('WAREHOUSE', ARRAY['stock.view','stock.edit']),
    ('PURCHASE', ARRAY['stock.view']),
    ('PRODUCTION', ARRAY['stock.view']),
    ('SALES', ARRAY['stock.view']),
    ('SHIPPING', ARRAY['stock.view']),
    ('FINANCE', ARRAY['stock.view','stock.cost'])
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
