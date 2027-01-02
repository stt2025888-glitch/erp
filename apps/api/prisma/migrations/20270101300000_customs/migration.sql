-- 订舱、报关、单证跟踪、进项发票和出口退税。规则见 docs/customs.md

-- CreateTable
CREATE TABLE "RefundRate" (
    "id" UUID NOT NULL,
    "hsCode" TEXT NOT NULL,
    "nameZh" TEXT NOT NULL,
    "vatRate" DECIMAL(5,2) NOT NULL,
    "refundRate" DECIMAL(5,2) NOT NULL,
    "effectiveFrom" DATE NOT NULL,
    "unit1" TEXT NOT NULL DEFAULT '',
    "unit2" TEXT NOT NULL DEFAULT '',
    "elements" TEXT NOT NULL DEFAULT '',
    "basis" TEXT NOT NULL DEFAULT '',
    "remark" TEXT NOT NULL DEFAULT '',
    "active" BOOLEAN NOT NULL DEFAULT true,
    "version" INTEGER NOT NULL DEFAULT 1,
    "createdById" UUID,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "RefundRate_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "RefundSetting" (
    "id" INTEGER NOT NULL DEFAULT 1,
    "method" TEXT NOT NULL DEFAULT 'TRADER',
    "version" INTEGER NOT NULL DEFAULT 1,
    "updatedByName" TEXT NOT NULL DEFAULT '',
    "updatedAt" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "RefundSetting_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Booking" (
    "id" UUID NOT NULL,
    "code" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'DRAFT',
    "shipmentId" UUID NOT NULL,
    "mode" TEXT NOT NULL,
    "containers" JSONB NOT NULL DEFAULT '[]',
    "supplierId" UUID,
    "logistics" JSONB,
    "carrier" TEXT NOT NULL DEFAULT '',
    "freightTerm" TEXT NOT NULL,
    "blType" TEXT NOT NULL,
    "docCutoff" TEXT NOT NULL DEFAULT '',
    "cyCutoff" TEXT NOT NULL DEFAULT '',
    "customsCutoff" TEXT NOT NULL DEFAULT '',
    "loadingAt" TEXT NOT NULL DEFAULT '',
    "loadingPlace" TEXT NOT NULL DEFAULT '',
    "remark" TEXT NOT NULL DEFAULT '',
    "internalNote" TEXT NOT NULL DEFAULT '',
    "quotes" JSONB NOT NULL DEFAULT '[]',
    "bookedOn" DATE,
    "statusNote" TEXT NOT NULL DEFAULT '',
    "version" INTEGER NOT NULL DEFAULT 1,
    "createdById" UUID,
    "createdByName" TEXT NOT NULL,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "Booking_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "CustomsDeclaration" (
    "id" UUID NOT NULL,
    "code" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'DRAFT',
    "shipmentId" UUID NOT NULL,
    "shipmentCode" TEXT NOT NULL,
    "customerName" TEXT NOT NULL,
    "destinationCountry" TEXT NOT NULL,
    "destinationPort" TEXT NOT NULL DEFAULT '',
    "loadingPort" TEXT NOT NULL DEFAULT '',
    "seller" JSONB NOT NULL,
    "declarationNo" TEXT NOT NULL DEFAULT '',
    "supplierId" UUID,
    "broker" TEXT NOT NULL DEFAULT '',
    "tradeMode" TEXT NOT NULL,
    "refundable" BOOLEAN NOT NULL DEFAULT true,
    "refundNote" TEXT NOT NULL DEFAULT '',
    "tradeTerm" TEXT NOT NULL,
    "exitPort" TEXT NOT NULL DEFAULT '',
    "packageKind" TEXT NOT NULL DEFAULT '',
    "currencyCode" TEXT NOT NULL,
    "currencyDecimals" INTEGER NOT NULL,
    "baseCurrencyCode" TEXT NOT NULL,
    "total" DECIMAL(18,4) NOT NULL,
    "freight" DECIMAL(18,4) NOT NULL DEFAULT 0,
    "insurance" DECIMAL(18,4) NOT NULL DEFAULT 0,
    "fob" DECIMAL(18,4) NOT NULL,
    "rate" DECIMAL(18,8),
    "fobBase" DECIMAL(18,4),
    "declaredOn" DATE,
    "exportedOn" DATE,
    "remark" TEXT NOT NULL DEFAULT '',
    "statusNote" TEXT NOT NULL DEFAULT '',
    "version" INTEGER NOT NULL DEFAULT 1,
    "createdById" UUID,
    "createdByName" TEXT NOT NULL,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "CustomsDeclaration_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "DeclarationLine" (
    "id" UUID NOT NULL,
    "declarationId" UUID NOT NULL,
    "position" INTEGER NOT NULL,
    "shipmentLineId" UUID NOT NULL,
    "salesLineId" UUID NOT NULL,
    "orderCode" TEXT NOT NULL,
    "productId" UUID NOT NULL,
    "productCode" TEXT NOT NULL,
    "hsCode" TEXT NOT NULL,
    "nameZh" TEXT NOT NULL,
    "nameEn" TEXT NOT NULL DEFAULT '',
    "spec" TEXT NOT NULL DEFAULT '',
    "elements" TEXT NOT NULL DEFAULT '',
    "quantity" DECIMAL(18,4) NOT NULL,
    "unitCode" TEXT NOT NULL,
    "unitPrice" DECIMAL(18,6) NOT NULL,
    "amount" DECIMAL(18,4) NOT NULL,
    "quantity1" DECIMAL(18,4),
    "unit1" TEXT NOT NULL DEFAULT '',
    "quantity2" DECIMAL(18,4),
    "unit2" TEXT NOT NULL DEFAULT '',
    "cartons" INTEGER,
    "netWeight" DECIMAL(18,4),
    "grossWeight" DECIMAL(18,4),
    "sourcePlace" TEXT NOT NULL DEFAULT '',
    "fob" DECIMAL(18,4) NOT NULL,
    "fobBase" DECIMAL(18,4),

    CONSTRAINT "DeclarationLine_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "TradeDocument" (
    "id" UUID NOT NULL,
    "shipmentId" UUID NOT NULL,
    "type" TEXT NOT NULL,
    "name" TEXT NOT NULL DEFAULT '',
    "status" TEXT NOT NULL DEFAULT 'TODO',
    "docNo" TEXT NOT NULL DEFAULT '',
    "dueOn" DATE,
    "gotOn" DATE,
    "sentOn" DATE,
    "courier" TEXT NOT NULL DEFAULT '',
    "trackingNo" TEXT NOT NULL DEFAULT '',
    "remark" TEXT NOT NULL DEFAULT '',
    "version" INTEGER NOT NULL DEFAULT 1,
    "updatedByName" TEXT NOT NULL DEFAULT '',
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "TradeDocument_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "TaxInvoice" (
    "id" UUID NOT NULL,
    "invoiceNo" TEXT NOT NULL,
    "kind" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'VALID',
    "date" DATE NOT NULL,
    "supplierId" UUID NOT NULL,
    "supplierCode" TEXT NOT NULL,
    "supplierName" TEXT NOT NULL,
    "baseCurrencyCode" TEXT NOT NULL,
    "amount" DECIMAL(18,2) NOT NULL,
    "tax" DECIMAL(18,2) NOT NULL,
    "total" DECIMAL(18,2) NOT NULL,
    "usage" TEXT NOT NULL DEFAULT 'NONE',
    "usageOn" DATE,
    "remark" TEXT NOT NULL DEFAULT '',
    "version" INTEGER NOT NULL DEFAULT 1,
    "createdById" UUID,
    "createdByName" TEXT NOT NULL,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "voidReason" TEXT NOT NULL DEFAULT '',
    "voidedByName" TEXT NOT NULL DEFAULT '',
    "voidedAt" TIMESTAMPTZ(3),

    CONSTRAINT "TaxInvoice_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "TaxInvoiceLine" (
    "id" UUID NOT NULL,
    "invoiceId" UUID NOT NULL,
    "position" INTEGER NOT NULL,
    "purchaseLineId" UUID,
    "purchaseOrderCode" TEXT NOT NULL DEFAULT '',
    "salesLineId" UUID,
    "productId" UUID NOT NULL,
    "productCode" TEXT NOT NULL,
    "nameZh" TEXT NOT NULL,
    "unitCode" TEXT NOT NULL,
    "quantity" DECIMAL(18,4) NOT NULL,
    "amount" DECIMAL(18,2) NOT NULL,
    "taxRate" DECIMAL(5,2) NOT NULL,
    "tax" DECIMAL(18,2) NOT NULL,

    CONSTRAINT "TaxInvoiceLine_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "RefundClaim" (
    "id" UUID NOT NULL,
    "code" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'DRAFT',
    "method" TEXT NOT NULL,
    "period" TEXT NOT NULL,
    "batchNo" TEXT NOT NULL,
    "baseCurrencyCode" TEXT NOT NULL,
    "base" DECIMAL(18,2) NOT NULL,
    "amount" DECIMAL(18,2) NOT NULL,
    "lost" DECIMAL(18,2) NOT NULL,
    "creditBalance" DECIMAL(18,2) NOT NULL DEFAULT 0,
    "refund" DECIMAL(18,2) NOT NULL,
    "submittedOn" DATE,
    "approvedOn" DATE,
    "refundedOn" DATE,
    "refundedAmount" DECIMAL(18,2),
    "filedOn" DATE,
    "filedPlace" TEXT NOT NULL DEFAULT '',
    "remark" TEXT NOT NULL DEFAULT '',
    "statusNote" TEXT NOT NULL DEFAULT '',
    "version" INTEGER NOT NULL DEFAULT 1,
    "createdById" UUID,
    "createdByName" TEXT NOT NULL,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "RefundClaim_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "RefundClaimLine" (
    "id" BIGSERIAL NOT NULL,
    "claimId" UUID NOT NULL,
    "position" INTEGER NOT NULL,
    "declarationId" UUID NOT NULL,
    "declarationLineId" UUID NOT NULL,
    "declarationCode" TEXT NOT NULL,
    "declarationNo" TEXT NOT NULL,
    "exportedOn" DATE NOT NULL,
    "shipmentCode" TEXT NOT NULL,
    "hsCode" TEXT NOT NULL,
    "nameZh" TEXT NOT NULL,
    "unitCode" TEXT NOT NULL,
    "quantity" DECIMAL(18,4) NOT NULL,
    "invoiceLineId" UUID,
    "invoiceNo" TEXT NOT NULL DEFAULT '',
    "invoiceDate" DATE,
    "supplierName" TEXT NOT NULL DEFAULT '',
    "vatRate" DECIMAL(5,2) NOT NULL,
    "refundRate" DECIMAL(5,2) NOT NULL,
    "base" DECIMAL(18,2) NOT NULL,
    "amount" DECIMAL(18,2) NOT NULL,
    "lost" DECIMAL(18,2) NOT NULL,

    CONSTRAINT "RefundClaimLine_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "RefundRate_hsCode_effectiveFrom_idx" ON "RefundRate"("hsCode", "effectiveFrom");

-- CreateIndex
CREATE UNIQUE INDEX "Booking_code_key" ON "Booking"("code");

-- CreateIndex
CREATE INDEX "Booking_shipmentId_idx" ON "Booking"("shipmentId");

-- CreateIndex
CREATE INDEX "Booking_supplierId_idx" ON "Booking"("supplierId");

-- CreateIndex
CREATE INDEX "Booking_status_idx" ON "Booking"("status");

-- CreateIndex
CREATE UNIQUE INDEX "CustomsDeclaration_code_key" ON "CustomsDeclaration"("code");

-- CreateIndex
CREATE INDEX "CustomsDeclaration_shipmentId_idx" ON "CustomsDeclaration"("shipmentId");

-- CreateIndex
CREATE INDEX "CustomsDeclaration_supplierId_idx" ON "CustomsDeclaration"("supplierId");

-- CreateIndex
CREATE INDEX "CustomsDeclaration_status_exportedOn_idx" ON "CustomsDeclaration"("status", "exportedOn");

-- CreateIndex
CREATE INDEX "DeclarationLine_declarationId_idx" ON "DeclarationLine"("declarationId");

-- CreateIndex
CREATE INDEX "DeclarationLine_shipmentLineId_idx" ON "DeclarationLine"("shipmentLineId");

-- CreateIndex
CREATE INDEX "DeclarationLine_productId_idx" ON "DeclarationLine"("productId");

-- CreateIndex
CREATE INDEX "TradeDocument_shipmentId_idx" ON "TradeDocument"("shipmentId");

-- CreateIndex
CREATE INDEX "TradeDocument_status_idx" ON "TradeDocument"("status");

-- CreateIndex
CREATE INDEX "TaxInvoice_date_idx" ON "TaxInvoice"("date");

-- CreateIndex
CREATE INDEX "TaxInvoice_supplierId_idx" ON "TaxInvoice"("supplierId");

-- CreateIndex
CREATE INDEX "TaxInvoice_invoiceNo_idx" ON "TaxInvoice"("invoiceNo");

-- CreateIndex
CREATE INDEX "TaxInvoiceLine_invoiceId_idx" ON "TaxInvoiceLine"("invoiceId");

-- CreateIndex
CREATE INDEX "TaxInvoiceLine_purchaseLineId_idx" ON "TaxInvoiceLine"("purchaseLineId");

-- CreateIndex
CREATE INDEX "TaxInvoiceLine_productId_idx" ON "TaxInvoiceLine"("productId");

-- CreateIndex
CREATE UNIQUE INDEX "RefundClaim_code_key" ON "RefundClaim"("code");

-- CreateIndex
CREATE INDEX "RefundClaim_status_idx" ON "RefundClaim"("status");

-- CreateIndex
CREATE INDEX "RefundClaim_period_idx" ON "RefundClaim"("period");

-- CreateIndex
CREATE INDEX "RefundClaimLine_claimId_idx" ON "RefundClaimLine"("claimId");

-- CreateIndex
CREATE INDEX "RefundClaimLine_declarationLineId_idx" ON "RefundClaimLine"("declarationLineId");

-- CreateIndex
CREATE INDEX "RefundClaimLine_invoiceLineId_idx" ON "RefundClaimLine"("invoiceLineId");

-- AddForeignKey
ALTER TABLE "Booking" ADD CONSTRAINT "Booking_shipmentId_fkey" FOREIGN KEY ("shipmentId") REFERENCES "Shipment"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Booking" ADD CONSTRAINT "Booking_supplierId_fkey" FOREIGN KEY ("supplierId") REFERENCES "Supplier"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CustomsDeclaration" ADD CONSTRAINT "CustomsDeclaration_shipmentId_fkey" FOREIGN KEY ("shipmentId") REFERENCES "Shipment"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CustomsDeclaration" ADD CONSTRAINT "CustomsDeclaration_supplierId_fkey" FOREIGN KEY ("supplierId") REFERENCES "Supplier"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "DeclarationLine" ADD CONSTRAINT "DeclarationLine_declarationId_fkey" FOREIGN KEY ("declarationId") REFERENCES "CustomsDeclaration"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "DeclarationLine" ADD CONSTRAINT "DeclarationLine_productId_fkey" FOREIGN KEY ("productId") REFERENCES "Product"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "TradeDocument" ADD CONSTRAINT "TradeDocument_shipmentId_fkey" FOREIGN KEY ("shipmentId") REFERENCES "Shipment"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "TaxInvoice" ADD CONSTRAINT "TaxInvoice_supplierId_fkey" FOREIGN KEY ("supplierId") REFERENCES "Supplier"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "TaxInvoiceLine" ADD CONSTRAINT "TaxInvoiceLine_invoiceId_fkey" FOREIGN KEY ("invoiceId") REFERENCES "TaxInvoice"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "TaxInvoiceLine" ADD CONSTRAINT "TaxInvoiceLine_productId_fkey" FOREIGN KEY ("productId") REFERENCES "Product"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "RefundClaimLine" ADD CONSTRAINT "RefundClaimLine_claimId_fkey" FOREIGN KEY ("claimId") REFERENCES "RefundClaim"("id") ON DELETE RESTRICT ON UPDATE CASCADE;



-- ───────────── 手写部分 ─────────────

ALTER TABLE "RefundRate" ADD CONSTRAINT "RefundRate_check" CHECK (
  "hsCode" ~ '^\d{4,13}$' AND "vatRate" BETWEEN 0 AND 100 AND "refundRate" BETWEEN 0 AND "vatRate"
);
CREATE UNIQUE INDEX "RefundRate_active_day" ON "RefundRate" ("hsCode", "effectiveFrom") WHERE active;

ALTER TABLE "RefundSetting" ADD CONSTRAINT "RefundSetting_check" CHECK (id = 1 AND method IN ('TRADER','MANUFACTURER'));
INSERT INTO "RefundSetting" (id, "updatedAt") VALUES (1, now());

ALTER TABLE "Booking" ADD CONSTRAINT "Booking_check" CHECK (
  status IN ('DRAFT','BOOKED','VOID') AND mode IN ('FCL','LCL','AIR','EXPRESS','RAIL','TRUCK')
  AND "freightTerm" IN ('PREPAID','COLLECT') AND "blType" IN ('ORIGINAL','TELEX','SEAWAY')
);
-- 一张发货单同时只有一张没取消的订舱单
CREATE UNIQUE INDEX "Booking_live_shipment" ON "Booking" ("shipmentId") WHERE status <> 'VOID';

ALTER TABLE "CustomsDeclaration" ADD CONSTRAINT "CustomsDeclaration_check" CHECK (
  status IN ('DRAFT','DECLARED','RELEASED','VOID') AND total >= 0 AND freight >= 0 AND insurance >= 0 AND fob >= 0
  AND (rate IS NULL OR rate > 0)
  AND (status <> 'DECLARED' OR ("declarationNo" <> '' AND "declaredOn" IS NOT NULL))
  AND (status <> 'RELEASED' OR ("declarationNo" <> '' AND "declaredOn" IS NOT NULL AND "exportedOn" IS NOT NULL AND rate IS NOT NULL AND "fobBase" IS NOT NULL))
);
CREATE UNIQUE INDEX "CustomsDeclaration_live_no" ON "CustomsDeclaration" ("declarationNo") WHERE "declarationNo" <> '' AND status <> 'VOID';
ALTER TABLE "DeclarationLine" ADD CONSTRAINT "DeclarationLine_check" CHECK (quantity > 0 AND amount >= 0 AND fob >= 0);

ALTER TABLE "TradeDocument" ADD CONSTRAINT "TradeDocument_check" CHECK (
  status IN ('TODO','DOING','GOT','SENT','SKIP') AND (status <> 'SENT' OR "sentOn" IS NOT NULL)
);
CREATE UNIQUE INDEX "TradeDocument_type" ON "TradeDocument" ("shipmentId", type) WHERE type <> 'OTHER';

ALTER TABLE "TaxInvoice" ADD CONSTRAINT "TaxInvoice_check" CHECK (
  status IN ('VALID','VOID') AND kind IN ('SPECIAL','IMPORT','NORMAL') AND usage IN ('NONE','REFUND','DEDUCT')
  AND (usage = 'NONE' OR "usageOn" IS NOT NULL) AND amount > 0 AND tax >= 0 AND total = amount + tax
);
CREATE UNIQUE INDEX "TaxInvoice_valid_no" ON "TaxInvoice" ("invoiceNo") WHERE status = 'VALID';
ALTER TABLE "TaxInvoiceLine" ADD CONSTRAINT "TaxInvoiceLine_check" CHECK (quantity > 0 AND amount > 0 AND tax >= 0 AND "taxRate" BETWEEN 0 AND 100);

ALTER TABLE "RefundClaim" ADD CONSTRAINT "RefundClaim_check" CHECK (
  status IN ('DRAFT','SUBMITTED','APPROVED','REFUNDED','VOID') AND method IN ('TRADER','MANUFACTURER') AND period ~ '^\d{4}-\d{2}$'
  AND base >= 0 AND amount >= 0 AND lost >= 0 AND "creditBalance" >= 0 AND refund BETWEEN 0 AND amount
  AND (status <> 'REFUNDED' OR ("refundedOn" IS NOT NULL AND "refundedAmount" IS NOT NULL))
);
ALTER TABLE "RefundClaimLine" ADD CONSTRAINT "RefundClaimLine_check" CHECK (quantity > 0 AND base >= 0 AND amount >= 0 AND lost >= 0);

CREATE FUNCTION protect_booking() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' OR OLD.status = 'VOID' OR NEW.code <> OLD.code OR NEW."shipmentId" <> OLD."shipmentId" THEN
    RAISE EXCEPTION 'booking is locked';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER "Booking_protect" BEFORE UPDATE OR DELETE ON "Booking" FOR EACH ROW EXECUTE FUNCTION protect_booking();

-- 报关单只有准备资料时能改内容;申报以后要改,先退回
CREATE FUNCTION protect_declaration() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  workflow text[] := ARRAY['status','statusNote','declarationNo','declaredOn','exportedOn','rate','fobBase','version','updatedAt'];
BEGIN
  IF TG_OP = 'DELETE' OR OLD.status = 'VOID' OR NEW.code <> OLD.code OR NEW."shipmentId" <> OLD."shipmentId" THEN
    RAISE EXCEPTION 'declaration is locked';
  END IF;
  IF NEW.status <> OLD.status AND (OLD.status || '>' || NEW.status) NOT IN (
    'DRAFT>DECLARED','DRAFT>RELEASED','DECLARED>RELEASED','DECLARED>DRAFT','RELEASED>DRAFT','DRAFT>VOID'
  ) THEN
    RAISE EXCEPTION 'declaration status % cannot become %', OLD.status, NEW.status;
  END IF;
  IF OLD.status <> 'DRAFT' AND to_jsonb(NEW) - workflow <> to_jsonb(OLD) - workflow THEN
    RAISE EXCEPTION 'declaration is locked';
  END IF;
  IF OLD.status = 'RELEASED' AND NEW.status = 'RELEASED' AND to_jsonb(NEW) - ARRAY['version','updatedAt'] <> to_jsonb(OLD) - ARRAY['version','updatedAt'] THEN
    RAISE EXCEPTION 'declaration is locked';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER "CustomsDeclaration_protect" BEFORE UPDATE OR DELETE ON "CustomsDeclaration" FOR EACH ROW EXECUTE FUNCTION protect_declaration();

-- 放行时要写折算后的离岸价,所以已申报的明细只能改 fobBase
CREATE FUNCTION protect_declaration_line() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  parent text;
BEGIN
  SELECT status INTO parent FROM "CustomsDeclaration" WHERE id = CASE WHEN TG_OP = 'DELETE' THEN OLD."declarationId" ELSE NEW."declarationId" END;
  IF TG_OP = 'UPDATE' AND NEW."declarationId" <> OLD."declarationId" THEN
    RAISE EXCEPTION 'declaration line cannot move';
  END IF;
  IF parent <> 'DRAFT' AND NOT (TG_OP = 'UPDATE' AND parent = 'DECLARED' AND to_jsonb(NEW) - 'fobBase' = to_jsonb(OLD) - 'fobBase') THEN
    RAISE EXCEPTION 'declaration is locked';
  END IF;
  RETURN CASE WHEN TG_OP = 'DELETE' THEN OLD ELSE NEW END;
END $$;
CREATE TRIGGER "DeclarationLine_protect" BEFORE INSERT OR UPDATE OR DELETE ON "DeclarationLine" FOR EACH ROW EXECUTE FUNCTION protect_declaration_line();

CREATE FUNCTION protect_trade_document() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' OR NEW."shipmentId" <> OLD."shipmentId" OR NEW.type <> OLD.type THEN
    RAISE EXCEPTION 'trade document is locked';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER "TradeDocument_protect" BEFORE UPDATE OR DELETE ON "TradeDocument" FOR EACH ROW EXECUTE FUNCTION protect_trade_document();

-- 发票录好以后只能改勾选的用途,或者作废重录
CREATE FUNCTION protect_tax_invoice() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  workflow text[] := ARRAY['status','usage','usageOn','version','voidReason','voidedByName','voidedAt'];
BEGIN
  IF TG_OP = 'DELETE' OR OLD.status = 'VOID' OR to_jsonb(NEW) - workflow <> to_jsonb(OLD) - workflow THEN
    RAISE EXCEPTION 'tax invoice is locked';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER "TaxInvoice_protect" BEFORE UPDATE OR DELETE ON "TaxInvoice" FOR EACH ROW EXECUTE FUNCTION protect_tax_invoice();
CREATE FUNCTION protect_tax_invoice_line() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'tax invoice is locked';
END $$;
CREATE TRIGGER "TaxInvoiceLine_protect" BEFORE UPDATE OR DELETE ON "TaxInvoiceLine" FOR EACH ROW EXECUTE FUNCTION protect_tax_invoice_line();

CREATE FUNCTION protect_refund_claim() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  workflow text[] := ARRAY['status','statusNote','submittedOn','approvedOn','refundedOn','refundedAmount','filedOn','filedPlace','version','updatedAt'];
BEGIN
  IF TG_OP = 'DELETE' OR OLD.status = 'VOID' OR NEW.code <> OLD.code THEN
    RAISE EXCEPTION 'refund claim is locked';
  END IF;
  IF NEW.status <> OLD.status AND (OLD.status || '>' || NEW.status) NOT IN (
    'DRAFT>SUBMITTED','DRAFT>VOID','SUBMITTED>DRAFT','SUBMITTED>APPROVED','APPROVED>DRAFT','APPROVED>REFUNDED'
  ) THEN
    RAISE EXCEPTION 'refund claim status % cannot become %', OLD.status, NEW.status;
  END IF;
  IF OLD.status <> 'DRAFT' AND to_jsonb(NEW) - workflow <> to_jsonb(OLD) - workflow THEN
    RAISE EXCEPTION 'refund claim is locked';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER "RefundClaim_protect" BEFORE UPDATE OR DELETE ON "RefundClaim" FOR EACH ROW EXECUTE FUNCTION protect_refund_claim();
CREATE FUNCTION protect_refund_claim_line() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'UPDATE' OR (SELECT status FROM "RefundClaim" WHERE id = CASE WHEN TG_OP = 'DELETE' THEN OLD."claimId" ELSE NEW."claimId" END) <> 'DRAFT' THEN
    RAISE EXCEPTION 'refund claim is locked';
  END IF;
  RETURN CASE WHEN TG_OP = 'DELETE' THEN OLD ELSE NEW END;
END $$;
CREATE TRIGGER "RefundClaimLine_protect" BEFORE INSERT OR UPDATE OR DELETE ON "RefundClaimLine" FOR EACH ROW EXECUTE FUNCTION protect_refund_claim_line();

-- ───────────── 新权限(只加不减,并留下操作记录) ─────────────

WITH grants (code, added) AS (
  VALUES
    ('SHIPPING', ARRAY['customs.view','customs.edit','refundRate.view','refundRate.edit']),
    ('SALES', ARRAY['customs.view']),
    ('PURCHASE', ARRAY['taxInvoice.view']),
    ('FINANCE', ARRAY['customs.view','taxInvoice.view','taxInvoice.edit','refund.view','refund.edit','refundRate.view','refundRate.edit'])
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
