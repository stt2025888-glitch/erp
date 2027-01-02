-- 付款、费用和锁账。规则见 docs/finance.md

-- CreateTable
CREATE TABLE "Payment" (
    "id" UUID NOT NULL,
    "code" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'VALID',
    "date" DATE NOT NULL,
    "supplierId" UUID,
    "payeeName" TEXT NOT NULL,
    "currencyCode" TEXT NOT NULL,
    "amount" DECIMAL(18,4) NOT NULL,
    "bankFee" DECIMAL(18,4) NOT NULL DEFAULT 0,
    "baseCurrencyCode" TEXT NOT NULL,
    "rate" DECIMAL(18,8) NOT NULL,
    "baseAmount" DECIMAL(18,4) NOT NULL,
    "bankAccountId" UUID,
    "bank" TEXT NOT NULL DEFAULT '',
    "reference" TEXT NOT NULL DEFAULT '',
    "remark" TEXT NOT NULL DEFAULT '',
    "version" INTEGER NOT NULL DEFAULT 1,
    "createdById" UUID,
    "createdByName" TEXT NOT NULL,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "voidReason" TEXT NOT NULL DEFAULT '',
    "voidedByName" TEXT NOT NULL DEFAULT '',
    "voidedAt" TIMESTAMPTZ(3),

    CONSTRAINT "Payment_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "PaymentLine" (
    "id" BIGSERIAL NOT NULL,
    "paymentId" UUID NOT NULL,
    "purchaseOrderId" UUID,
    "expenseId" UUID,
    "code" TEXT NOT NULL,
    "amount" DECIMAL(18,4) NOT NULL,

    CONSTRAINT "PaymentLine_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Expense" (
    "id" UUID NOT NULL,
    "code" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'VALID',
    "date" DATE NOT NULL,
    "type" TEXT NOT NULL,
    "supplierId" UUID,
    "payeeName" TEXT NOT NULL,
    "currencyCode" TEXT NOT NULL,
    "amount" DECIMAL(18,4) NOT NULL,
    "baseCurrencyCode" TEXT NOT NULL,
    "rate" DECIMAL(18,8) NOT NULL,
    "baseAmount" DECIMAL(18,4) NOT NULL,
    "dueDate" DATE,
    "reference" TEXT NOT NULL DEFAULT '',
    "shipmentId" UUID,
    "orderId" UUID,
    "targetCode" TEXT NOT NULL DEFAULT '',
    "remark" TEXT NOT NULL DEFAULT '',
    "version" INTEGER NOT NULL DEFAULT 1,
    "createdById" UUID,
    "createdByName" TEXT NOT NULL,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "voidReason" TEXT NOT NULL DEFAULT '',
    "voidedByName" TEXT NOT NULL DEFAULT '',
    "voidedAt" TIMESTAMPTZ(3),

    CONSTRAINT "Expense_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "Payment_code_key" ON "Payment"("code");

-- CreateIndex
CREATE INDEX "Payment_date_idx" ON "Payment"("date");

-- CreateIndex
CREATE INDEX "Payment_supplierId_idx" ON "Payment"("supplierId");

-- CreateIndex
CREATE INDEX "PaymentLine_paymentId_idx" ON "PaymentLine"("paymentId");

-- CreateIndex
CREATE INDEX "PaymentLine_purchaseOrderId_idx" ON "PaymentLine"("purchaseOrderId");

-- CreateIndex
CREATE INDEX "PaymentLine_expenseId_idx" ON "PaymentLine"("expenseId");

-- CreateIndex
CREATE UNIQUE INDEX "Expense_code_key" ON "Expense"("code");

-- CreateIndex
CREATE INDEX "Expense_date_idx" ON "Expense"("date");

-- CreateIndex
CREATE INDEX "Expense_supplierId_idx" ON "Expense"("supplierId");

-- CreateIndex
CREATE INDEX "Expense_shipmentId_idx" ON "Expense"("shipmentId");

-- CreateIndex
CREATE INDEX "Expense_orderId_idx" ON "Expense"("orderId");

-- AddForeignKey
ALTER TABLE "Payment" ADD CONSTRAINT "Payment_supplierId_fkey" FOREIGN KEY ("supplierId") REFERENCES "Supplier"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PaymentLine" ADD CONSTRAINT "PaymentLine_paymentId_fkey" FOREIGN KEY ("paymentId") REFERENCES "Payment"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PaymentLine" ADD CONSTRAINT "PaymentLine_purchaseOrderId_fkey" FOREIGN KEY ("purchaseOrderId") REFERENCES "PurchaseOrder"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PaymentLine" ADD CONSTRAINT "PaymentLine_expenseId_fkey" FOREIGN KEY ("expenseId") REFERENCES "Expense"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Expense" ADD CONSTRAINT "Expense_supplierId_fkey" FOREIGN KEY ("supplierId") REFERENCES "Supplier"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Expense" ADD CONSTRAINT "Expense_shipmentId_fkey" FOREIGN KEY ("shipmentId") REFERENCES "Shipment"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Expense" ADD CONSTRAINT "Expense_orderId_fkey" FOREIGN KEY ("orderId") REFERENCES "SalesDocument"("id") ON DELETE RESTRICT ON UPDATE CASCADE;


-- ───────────── 手写部分 ─────────────

ALTER TABLE "Payment" ADD CONSTRAINT "Payment_check" CHECK (
  status IN ('VALID','VOID') AND amount > 0 AND "bankFee" >= 0 AND rate > 0 AND "baseAmount" >= 0 AND "payeeName" <> ''
);
ALTER TABLE "PaymentLine" ADD CONSTRAINT "PaymentLine_check" CHECK (
  amount > 0 AND (("purchaseOrderId" IS NULL) <> ("expenseId" IS NULL))
);
ALTER TABLE "Expense" ADD CONSTRAINT "Expense_check" CHECK (
  status IN ('VALID','VOID') AND amount > 0 AND rate > 0 AND "baseAmount" >= 0 AND "payeeName" <> ''
  AND ("shipmentId" IS NULL OR "orderId" IS NULL)
);

-- 付款和费用录好以后只能作废,不能改内容,也不能删
CREATE FUNCTION protect_money() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  voiding text[] := ARRAY['status','version','voidReason','voidedByName','voidedAt'];
BEGIN
  IF TG_OP = 'DELETE' OR OLD.status = 'VOID' OR to_jsonb(NEW) - voiding <> to_jsonb(OLD) - voiding THEN
    RAISE EXCEPTION 'record is locked';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER "Payment_protect" BEFORE UPDATE OR DELETE ON "Payment" FOR EACH ROW EXECUTE FUNCTION protect_money();
CREATE TRIGGER "Expense_protect" BEFORE UPDATE OR DELETE ON "Expense" FOR EACH ROW EXECUTE FUNCTION protect_money();
CREATE FUNCTION protect_payment_line() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'record is locked';
END $$;
CREATE TRIGGER "PaymentLine_protect" BEFORE UPDATE OR DELETE ON "PaymentLine" FOR EACH ROW EXECUTE FUNCTION protect_payment_line();

-- ───────────── 新权限(只加不减,并留下操作记录) ─────────────

WITH grants (code, added) AS (
  VALUES
    ('FINANCE', ARRAY['payment.view','payment.edit','expense.view','expense.edit','period.lock']),
    ('PURCHASE', ARRAY['payment.view'])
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
