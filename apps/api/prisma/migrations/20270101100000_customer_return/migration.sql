-- 客户退货和扣款。规则见 docs/returns.md

-- CreateTable
CREATE TABLE "CustomerReturn" (
    "id" UUID NOT NULL,
    "code" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'PENDING',
    "date" DATE NOT NULL,
    "doneOn" DATE,
    "goodsBack" BOOLEAN NOT NULL,
    "replace" BOOLEAN NOT NULL,
    "shipmentId" UUID NOT NULL,
    "shipmentCode" TEXT NOT NULL,
    "customerId" UUID NOT NULL,
    "customerCode" TEXT NOT NULL,
    "customerName" TEXT NOT NULL,
    "customerCountry" TEXT NOT NULL,
    "currencyCode" TEXT NOT NULL,
    "currencyDecimals" INTEGER NOT NULL,
    "baseCurrencyCode" TEXT NOT NULL,
    "seller" JSONB NOT NULL,
    "reason" TEXT NOT NULL,
    "remark" TEXT NOT NULL DEFAULT '',
    "total" DECIMAL(18,4) NOT NULL,
    "baseTotal" DECIMAL(18,4) NOT NULL,
    "statusNote" TEXT NOT NULL DEFAULT '',
    "approvedByName" TEXT NOT NULL DEFAULT '',
    "version" INTEGER NOT NULL DEFAULT 1,
    "createdById" UUID,
    "createdByName" TEXT NOT NULL,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "CustomerReturn_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "CustomerReturnLine" (
    "id" UUID NOT NULL,
    "returnId" UUID NOT NULL,
    "position" INTEGER NOT NULL,
    "shipmentLineId" UUID NOT NULL,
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
    "unitCode" TEXT NOT NULL,
    "quantity" DECIMAL(18,4) NOT NULL,
    "unitPrice" DECIMAL(18,6) NOT NULL,
    "credit" DECIMAL(18,4) NOT NULL,
    "baseCredit" DECIMAL(18,4) NOT NULL,

    CONSTRAINT "CustomerReturnLine_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "CustomerReturn_code_key" ON "CustomerReturn"("code");

-- CreateIndex
CREATE INDEX "CustomerReturn_customerId_idx" ON "CustomerReturn"("customerId");

-- CreateIndex
CREATE INDEX "CustomerReturn_shipmentId_idx" ON "CustomerReturn"("shipmentId");

-- CreateIndex
CREATE INDEX "CustomerReturn_status_idx" ON "CustomerReturn"("status");

-- CreateIndex
CREATE INDEX "CustomerReturnLine_returnId_idx" ON "CustomerReturnLine"("returnId");

-- CreateIndex
CREATE INDEX "CustomerReturnLine_shipmentLineId_idx" ON "CustomerReturnLine"("shipmentLineId");

-- CreateIndex
CREATE INDEX "CustomerReturnLine_salesLineId_idx" ON "CustomerReturnLine"("salesLineId");

-- CreateIndex
CREATE INDEX "CustomerReturnLine_orderId_idx" ON "CustomerReturnLine"("orderId");

-- AddForeignKey
ALTER TABLE "CustomerReturn" ADD CONSTRAINT "CustomerReturn_shipmentId_fkey" FOREIGN KEY ("shipmentId") REFERENCES "Shipment"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CustomerReturn" ADD CONSTRAINT "CustomerReturn_customerId_fkey" FOREIGN KEY ("customerId") REFERENCES "Customer"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CustomerReturnLine" ADD CONSTRAINT "CustomerReturnLine_returnId_fkey" FOREIGN KEY ("returnId") REFERENCES "CustomerReturn"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CustomerReturnLine" ADD CONSTRAINT "CustomerReturnLine_shipmentLineId_fkey" FOREIGN KEY ("shipmentLineId") REFERENCES "ShipmentLine"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CustomerReturnLine" ADD CONSTRAINT "CustomerReturnLine_salesLineId_fkey" FOREIGN KEY ("salesLineId") REFERENCES "SalesLine"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CustomerReturnLine" ADD CONSTRAINT "CustomerReturnLine_productId_fkey" FOREIGN KEY ("productId") REFERENCES "Product"("id") ON DELETE RESTRICT ON UPDATE CASCADE;


-- ───────────── 手写部分 ─────────────

ALTER TABLE "CustomerReturn" ADD CONSTRAINT "CustomerReturn_status" CHECK (
  status IN ('PENDING','APPROVED','DONE','VOID') AND (status <> 'DONE' OR "doneOn" IS NOT NULL) AND (status NOT IN ('PENDING','APPROVED') OR "doneOn" IS NULL)
);
ALTER TABLE "CustomerReturn" ADD CONSTRAINT "CustomerReturn_amounts" CHECK (total >= 0 AND "baseTotal" >= 0);
ALTER TABLE "CustomerReturnLine" ADD CONSTRAINT "CustomerReturnLine_amounts" CHECK (
  quantity > 0 AND "unitPrice" >= 0 AND credit >= 0 AND "baseCredit" >= 0 AND rate > 0
);

-- 同意以后内容锁住,作废的完全不能改
CREATE FUNCTION protect_customer_return() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  workflow text[] := ARRAY['status','statusNote','doneOn','approvedByName','version','updatedAt'];
BEGIN
  IF TG_OP = 'DELETE' OR OLD.status = 'VOID' THEN
    RAISE EXCEPTION 'customer return cannot be changed';
  END IF;
  IF NEW.code <> OLD.code OR NEW."shipmentId" <> OLD."shipmentId" THEN
    RAISE EXCEPTION 'customer return identity is fixed';
  END IF;
  -- 货退回来的,完成以后要先冲回收货,回到“等货退回来”才能作废;只扣款的可以直接作废
  IF NEW.status <> OLD.status AND (OLD.status || '>' || NEW.status) NOT IN ('PENDING>VOID','APPROVED>PENDING','APPROVED>VOID')
    AND NOT (OLD."goodsBack" AND (OLD.status || '>' || NEW.status) IN ('PENDING>APPROVED','APPROVED>DONE','DONE>APPROVED'))
    AND NOT (NOT OLD."goodsBack" AND (OLD.status || '>' || NEW.status) IN ('PENDING>DONE','DONE>VOID')) THEN
    RAISE EXCEPTION 'customer return status % cannot become %', OLD.status, NEW.status;
  END IF;
  IF (OLD.status <> 'PENDING' OR NEW.status <> 'PENDING') AND to_jsonb(NEW) - workflow <> to_jsonb(OLD) - workflow THEN
    RAISE EXCEPTION 'customer return is locked';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER "CustomerReturn_protect" BEFORE UPDATE OR DELETE ON "CustomerReturn"
  FOR EACH ROW EXECUTE FUNCTION protect_customer_return();

CREATE FUNCTION protect_customer_return_line() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  return_status text;
BEGIN
  IF TG_OP = 'UPDATE' AND NEW."returnId" <> OLD."returnId" THEN
    RAISE EXCEPTION 'customer return line cannot move';
  END IF;
  SELECT status INTO return_status FROM "CustomerReturn" WHERE id = CASE WHEN TG_OP = 'DELETE' THEN OLD."returnId" ELSE NEW."returnId" END;
  IF return_status <> 'PENDING' THEN
    RAISE EXCEPTION 'customer return is locked';
  END IF;
  RETURN CASE WHEN TG_OP = 'DELETE' THEN OLD ELSE NEW END;
END $$;
CREATE TRIGGER "CustomerReturnLine_protect" BEFORE INSERT OR UPDATE OR DELETE ON "CustomerReturnLine"
  FOR EACH ROW EXECUTE FUNCTION protect_customer_return_line();

-- ───────────── 新权限(只加不减,并留下操作记录) ─────────────

WITH grants (code, added) AS (
  VALUES ('FINANCE', ARRAY['return.approve'])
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
