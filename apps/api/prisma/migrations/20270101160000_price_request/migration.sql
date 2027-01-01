-- 采购询价比价

-- CreateTable
CREATE TABLE "PriceRequest" (
    "id" UUID NOT NULL,
    "code" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'OPEN',
    "date" DATE NOT NULL,
    "neededOn" DATE,
    "remark" TEXT NOT NULL DEFAULT '',
    "reason" TEXT NOT NULL DEFAULT '',
    "version" INTEGER NOT NULL DEFAULT 1,
    "createdById" UUID,
    "createdByName" TEXT NOT NULL,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "closedByName" TEXT NOT NULL DEFAULT '',
    "closedAt" TIMESTAMPTZ(3),

    CONSTRAINT "PriceRequest_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "PriceRequestLine" (
    "id" UUID NOT NULL,
    "requestId" UUID NOT NULL,
    "position" INTEGER NOT NULL,
    "productId" UUID NOT NULL,
    "productCode" TEXT NOT NULL,
    "nameZh" TEXT NOT NULL,
    "nameEn" TEXT NOT NULL DEFAULT '',
    "spec" TEXT NOT NULL DEFAULT '',
    "unitCode" TEXT NOT NULL,
    "quantity" DECIMAL(18,4) NOT NULL,
    "remark" TEXT NOT NULL DEFAULT '',
    "quoteId" UUID,
    "orderId" UUID,

    CONSTRAINT "PriceRequestLine_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "SupplierQuote" (
    "id" UUID NOT NULL,
    "requestId" UUID NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'VALID',
    "date" DATE NOT NULL,
    "supplierId" UUID NOT NULL,
    "supplierCode" TEXT NOT NULL,
    "supplierName" TEXT NOT NULL,
    "currencyCode" TEXT NOT NULL,
    "baseCurrencyCode" TEXT NOT NULL,
    "rate" DECIMAL(18,8) NOT NULL,
    "validUntil" DATE,
    "leadDays" INTEGER,
    "charges" DECIMAL(18,4) NOT NULL DEFAULT 0,
    "remark" TEXT NOT NULL DEFAULT '',
    "createdById" UUID,
    "createdByName" TEXT NOT NULL,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "voidedByName" TEXT NOT NULL DEFAULT '',
    "voidedAt" TIMESTAMPTZ(3),

    CONSTRAINT "SupplierQuote_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "SupplierQuoteLine" (
    "quoteId" UUID NOT NULL,
    "lineId" UUID NOT NULL,
    "unitPrice" DECIMAL(18,6) NOT NULL,
    "moq" DECIMAL(18,4),

    CONSTRAINT "SupplierQuoteLine_pkey" PRIMARY KEY ("quoteId","lineId")
);

-- CreateIndex
CREATE UNIQUE INDEX "PriceRequest_code_key" ON "PriceRequest"("code");

-- CreateIndex
CREATE INDEX "PriceRequest_date_idx" ON "PriceRequest"("date");

-- CreateIndex
CREATE INDEX "PriceRequestLine_requestId_idx" ON "PriceRequestLine"("requestId");

-- CreateIndex
CREATE INDEX "PriceRequestLine_productId_idx" ON "PriceRequestLine"("productId");

-- CreateIndex
CREATE INDEX "SupplierQuote_requestId_idx" ON "SupplierQuote"("requestId");

-- CreateIndex
CREATE INDEX "SupplierQuote_supplierId_idx" ON "SupplierQuote"("supplierId");

-- CreateIndex
CREATE INDEX "SupplierQuoteLine_lineId_idx" ON "SupplierQuoteLine"("lineId");

-- AddForeignKey
ALTER TABLE "PriceRequestLine" ADD CONSTRAINT "PriceRequestLine_requestId_fkey" FOREIGN KEY ("requestId") REFERENCES "PriceRequest"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PriceRequestLine" ADD CONSTRAINT "PriceRequestLine_productId_fkey" FOREIGN KEY ("productId") REFERENCES "Product"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PriceRequestLine" ADD CONSTRAINT "PriceRequestLine_quoteId_fkey" FOREIGN KEY ("quoteId") REFERENCES "SupplierQuote"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PriceRequestLine" ADD CONSTRAINT "PriceRequestLine_orderId_fkey" FOREIGN KEY ("orderId") REFERENCES "PurchaseOrder"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "SupplierQuote" ADD CONSTRAINT "SupplierQuote_requestId_fkey" FOREIGN KEY ("requestId") REFERENCES "PriceRequest"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "SupplierQuote" ADD CONSTRAINT "SupplierQuote_supplierId_fkey" FOREIGN KEY ("supplierId") REFERENCES "Supplier"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "SupplierQuoteLine" ADD CONSTRAINT "SupplierQuoteLine_quoteId_fkey" FOREIGN KEY ("quoteId") REFERENCES "SupplierQuote"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "SupplierQuoteLine" ADD CONSTRAINT "SupplierQuoteLine_lineId_fkey" FOREIGN KEY ("lineId") REFERENCES "PriceRequestLine"("id") ON DELETE RESTRICT ON UPDATE CASCADE;


-- ───────────── 手写部分 ─────────────

ALTER TABLE "PriceRequest" ADD CONSTRAINT "PriceRequest_check" CHECK (status IN ('OPEN','DONE','CLOSED','VOID'));
ALTER TABLE "PriceRequestLine" ADD CONSTRAINT "PriceRequestLine_check" CHECK (quantity > 0 AND ("orderId" IS NULL OR "quoteId" IS NOT NULL));
ALTER TABLE "SupplierQuote" ADD CONSTRAINT "SupplierQuote_check" CHECK (status IN ('VALID','VOID') AND rate > 0 AND charges >= 0 AND ("leadDays" IS NULL OR "leadDays" >= 0));
ALTER TABLE "SupplierQuoteLine" ADD CONSTRAINT "SupplierQuoteLine_check" CHECK ("unitPrice" > 0 AND (moq IS NULL OR moq > 0));
-- 一家供应商在一张询价单上只有一份有效的报价
CREATE UNIQUE INDEX "SupplierQuote_valid" ON "SupplierQuote"("requestId", "supplierId") WHERE status = 'VALID';

CREATE FUNCTION protect_supplier_quote() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  marks text[] := ARRAY['status','voidedByName','voidedAt'];
BEGIN
  IF TG_OP = 'DELETE' OR OLD.status = 'VOID' OR to_jsonb(NEW) - marks <> to_jsonb(OLD) - marks THEN
    RAISE EXCEPTION 'record is locked';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER "SupplierQuote_protect" BEFORE UPDATE OR DELETE ON "SupplierQuote" FOR EACH ROW EXECUTE FUNCTION protect_supplier_quote();
CREATE FUNCTION protect_supplier_quote_line() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'record is locked';
END $$;
CREATE TRIGGER "SupplierQuoteLine_protect" BEFORE UPDATE OR DELETE ON "SupplierQuoteLine" FOR EACH ROW EXECUTE FUNCTION protect_supplier_quote_line();
