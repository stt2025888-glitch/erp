-- 出货:发货单。规则见 docs/shipping.md

-- CreateTable
CREATE TABLE "Shipment" (
    "id" UUID NOT NULL,
    "code" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'DRAFT',
    "date" DATE NOT NULL,
    "shippedOn" DATE,
    "customerId" UUID NOT NULL,
    "customerCode" TEXT NOT NULL,
    "customerName" TEXT NOT NULL,
    "customerCountry" TEXT NOT NULL,
    "currencyCode" TEXT NOT NULL,
    "currencyDecimals" INTEGER NOT NULL,
    "baseCurrencyCode" TEXT NOT NULL,
    "shipTo" TEXT NOT NULL DEFAULT '',
    "notifyParty" TEXT NOT NULL DEFAULT '',
    "tradeTerm" TEXT NOT NULL,
    "loadingPortId" UUID,
    "loadingPort" TEXT NOT NULL DEFAULT '',
    "destinationPortId" UUID,
    "destinationPort" TEXT NOT NULL DEFAULT '',
    "paymentTerm" JSONB,
    "bankAccountId" UUID,
    "bank" JSONB,
    "seller" JSONB NOT NULL,
    "marks" TEXT NOT NULL DEFAULT '',
    "charges" JSONB NOT NULL DEFAULT '[]',
    "goodsAmount" DECIMAL(18,4) NOT NULL,
    "discount" DECIMAL(18,4) NOT NULL DEFAULT 0,
    "total" DECIMAL(18,4) NOT NULL,
    "baseTotal" DECIMAL(18,4) NOT NULL,
    "remark" TEXT NOT NULL DEFAULT '',
    "internalNote" TEXT NOT NULL DEFAULT '',
    "forwarder" TEXT NOT NULL DEFAULT '',
    "bookingNo" TEXT NOT NULL DEFAULT '',
    "vessel" TEXT NOT NULL DEFAULT '',
    "containerNo" TEXT NOT NULL DEFAULT '',
    "sealNo" TEXT NOT NULL DEFAULT '',
    "blNo" TEXT NOT NULL DEFAULT '',
    "customsNo" TEXT NOT NULL DEFAULT '',
    "etd" DATE,
    "eta" DATE,
    "docsReleasedOn" DATE,
    "statusNote" TEXT NOT NULL DEFAULT '',
    "version" INTEGER NOT NULL DEFAULT 1,
    "createdById" UUID,
    "createdByName" TEXT NOT NULL,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "Shipment_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ShipmentLine" (
    "id" UUID NOT NULL,
    "shipmentId" UUID NOT NULL,
    "position" INTEGER NOT NULL,
    "salesLineId" UUID NOT NULL,
    "orderId" UUID NOT NULL,
    "orderCode" TEXT NOT NULL,
    "customerRef" TEXT NOT NULL DEFAULT '',
    "rate" DECIMAL(18,8) NOT NULL,
    "productId" UUID NOT NULL,
    "productCode" TEXT NOT NULL,
    "nameZh" TEXT NOT NULL,
    "nameEn" TEXT NOT NULL DEFAULT '',
    "spec" TEXT NOT NULL DEFAULT '',
    "specEn" TEXT NOT NULL DEFAULT '',
    "hsCode" TEXT NOT NULL DEFAULT '',
    "unitCode" TEXT NOT NULL,
    "quantity" DECIMAL(18,4) NOT NULL,
    "unitPrice" DECIMAL(18,6) NOT NULL,
    "amount" DECIMAL(18,4) NOT NULL,
    "cartons" INTEGER,
    "netWeight" DECIMAL(18,4),
    "grossWeight" DECIMAL(18,4),
    "volume" DECIMAL(18,6),
    "remark" TEXT NOT NULL DEFAULT '',

    CONSTRAINT "ShipmentLine_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "Shipment_code_key" ON "Shipment"("code");

-- CreateIndex
CREATE INDEX "Shipment_date_idx" ON "Shipment"("date");

-- CreateIndex
CREATE INDEX "Shipment_customerId_idx" ON "Shipment"("customerId");

-- CreateIndex
CREATE INDEX "Shipment_status_idx" ON "Shipment"("status");

-- CreateIndex
CREATE INDEX "ShipmentLine_salesLineId_idx" ON "ShipmentLine"("salesLineId");

-- CreateIndex
CREATE INDEX "ShipmentLine_productId_idx" ON "ShipmentLine"("productId");

-- CreateIndex
CREATE UNIQUE INDEX "ShipmentLine_shipmentId_salesLineId_key" ON "ShipmentLine"("shipmentId", "salesLineId");

-- AddForeignKey
ALTER TABLE "Shipment" ADD CONSTRAINT "Shipment_customerId_fkey" FOREIGN KEY ("customerId") REFERENCES "Customer"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Shipment" ADD CONSTRAINT "Shipment_currencyCode_fkey" FOREIGN KEY ("currencyCode") REFERENCES "Currency"("code") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "ShipmentLine" ADD CONSTRAINT "ShipmentLine_shipmentId_fkey" FOREIGN KEY ("shipmentId") REFERENCES "Shipment"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ShipmentLine" ADD CONSTRAINT "ShipmentLine_salesLineId_fkey" FOREIGN KEY ("salesLineId") REFERENCES "SalesLine"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ShipmentLine" ADD CONSTRAINT "ShipmentLine_productId_fkey" FOREIGN KEY ("productId") REFERENCES "Product"("id") ON DELETE RESTRICT ON UPDATE CASCADE;


-- ───────────── 手写部分 ─────────────

ALTER TABLE "Shipment" ADD CONSTRAINT "Shipment_status" CHECK (status IN ('DRAFT','READY','SHIPPED','VOID') AND (status = 'SHIPPED') = ("shippedOn" IS NOT NULL));
ALTER TABLE "Shipment" ADD CONSTRAINT "Shipment_amounts" CHECK ("goodsAmount" >= 0 AND discount >= 0 AND total >= 0 AND "baseTotal" >= 0);
ALTER TABLE "ShipmentLine" ADD CONSTRAINT "ShipmentLine_amounts" CHECK (
  quantity > 0 AND "unitPrice" >= 0 AND amount >= 0 AND rate > 0 AND cartons >= 0 AND "netWeight" >= 0 AND "grossWeight" >= 0 AND volume >= 0
);

-- 通知仓库以后内容锁住;船务资料随时能补,作废的完全不能改
CREATE FUNCTION protect_shipment() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  workflow text[] := ARRAY['status','statusNote','shippedOn','version','updatedAt',
    'forwarder','bookingNo','vessel','containerNo','sealNo','blNo','customsNo','etd','eta','docsReleasedOn'];
BEGIN
  IF TG_OP = 'DELETE' OR OLD.status = 'VOID' THEN
    RAISE EXCEPTION 'shipment cannot be changed';
  END IF;
  IF NEW.code <> OLD.code THEN
    RAISE EXCEPTION 'shipment identity is fixed';
  END IF;
  IF NEW.status <> OLD.status AND (OLD.status || '>' || NEW.status) NOT IN (
    'DRAFT>READY','DRAFT>VOID','READY>DRAFT','READY>SHIPPED','SHIPPED>READY'
  ) THEN
    RAISE EXCEPTION 'shipment status % cannot become %', OLD.status, NEW.status;
  END IF;
  IF OLD.status <> 'DRAFT' AND to_jsonb(NEW) - workflow <> to_jsonb(OLD) - workflow THEN
    RAISE EXCEPTION 'shipment is locked';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER "Shipment_protect" BEFORE UPDATE OR DELETE ON "Shipment"
  FOR EACH ROW EXECUTE FUNCTION protect_shipment();

CREATE FUNCTION protect_shipment_line() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  shipment_status text;
BEGIN
  IF TG_OP = 'UPDATE' AND NEW."shipmentId" <> OLD."shipmentId" THEN
    RAISE EXCEPTION 'shipment line cannot move';
  END IF;
  SELECT status INTO shipment_status FROM "Shipment" WHERE id = CASE WHEN TG_OP = 'DELETE' THEN OLD."shipmentId" ELSE NEW."shipmentId" END;
  IF shipment_status <> 'DRAFT' THEN
    RAISE EXCEPTION 'shipment is locked';
  END IF;
  RETURN CASE WHEN TG_OP = 'DELETE' THEN OLD ELSE NEW END;
END $$;
CREATE TRIGGER "ShipmentLine_protect" BEFORE INSERT OR UPDATE OR DELETE ON "ShipmentLine"
  FOR EACH ROW EXECUTE FUNCTION protect_shipment_line();

-- ───────────── 新权限(只加不减,并留下操作记录) ─────────────

WITH grants (code, added) AS (
  VALUES
    ('SHIPPING', ARRAY['shipment.view','shipment.edit']),
    ('SALES', ARRAY['shipment.view']),
    ('FINANCE', ARRAY['shipment.view']),
    ('WAREHOUSE', ARRAY['shipment.ship'])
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
