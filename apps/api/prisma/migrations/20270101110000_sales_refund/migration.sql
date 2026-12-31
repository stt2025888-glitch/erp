-- 退给客户的钱

-- CreateTable
CREATE TABLE "SalesRefund" (
    "id" UUID NOT NULL,
    "documentId" UUID NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'VALID',
    "date" DATE NOT NULL,
    "currencyCode" TEXT NOT NULL,
    "amount" DECIMAL(18,4) NOT NULL,
    "bankFee" DECIMAL(18,4) NOT NULL DEFAULT 0,
    "baseCurrencyCode" TEXT NOT NULL,
    "rate" DECIMAL(18,8) NOT NULL,
    "baseAmount" DECIMAL(18,4) NOT NULL,
    "bankAccountId" UUID,
    "bank" TEXT NOT NULL DEFAULT '',
    "reference" TEXT NOT NULL DEFAULT '',
    "reason" TEXT NOT NULL,
    "version" INTEGER NOT NULL DEFAULT 1,
    "createdById" UUID,
    "createdByName" TEXT NOT NULL,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "voidReason" TEXT NOT NULL DEFAULT '',
    "voidedByName" TEXT NOT NULL DEFAULT '',
    "voidedAt" TIMESTAMPTZ(3),

    CONSTRAINT "SalesRefund_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "SalesRefund_documentId_idx" ON "SalesRefund"("documentId");

-- CreateIndex
CREATE INDEX "ShipmentLine_orderId_idx" ON "ShipmentLine"("orderId");

-- AddForeignKey
ALTER TABLE "SalesRefund" ADD CONSTRAINT "SalesRefund_documentId_fkey" FOREIGN KEY ("documentId") REFERENCES "SalesDocument"("id") ON DELETE RESTRICT ON UPDATE CASCADE;


-- ───────────── 手写部分 ─────────────

ALTER TABLE "SalesRefund" ADD CONSTRAINT "SalesRefund_amounts" CHECK (
  amount > 0 AND "bankFee" >= 0 AND rate > 0 AND "baseAmount" >= 0
);
ALTER TABLE "SalesRefund" ADD CONSTRAINT "SalesRefund_status" CHECK (
  status IN ('VALID','VOID') AND (status = 'VOID') = ("voidedAt" IS NOT NULL)
);
-- 和收款一样:不能删除,内容不能改,只能作废一次
CREATE TRIGGER "SalesRefund_protect" BEFORE UPDATE OR DELETE ON "SalesRefund"
  FOR EACH ROW EXECUTE FUNCTION protect_sales_receipt();
