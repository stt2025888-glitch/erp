-- 单据的附件

-- CreateTable
CREATE TABLE "OperationFile" (
    "id" UUID NOT NULL,
    "purchaseOrderId" UUID,
    "shipmentId" UUID,
    "customerReturnId" UUID,
    "paymentId" UUID,
    "expenseId" UUID,
    "name" TEXT NOT NULL,
    "mime" TEXT NOT NULL,
    "size" INTEGER NOT NULL,
    "content" BYTEA NOT NULL,
    "createdById" UUID NOT NULL,
    "createdByName" TEXT NOT NULL,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "removedAt" TIMESTAMPTZ(3),
    "removedByName" TEXT NOT NULL DEFAULT '',

    CONSTRAINT "OperationFile_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "OperationFile_purchaseOrderId_createdAt_idx" ON "OperationFile"("purchaseOrderId", "createdAt");

-- CreateIndex
CREATE INDEX "OperationFile_shipmentId_createdAt_idx" ON "OperationFile"("shipmentId", "createdAt");

-- CreateIndex
CREATE INDEX "OperationFile_customerReturnId_createdAt_idx" ON "OperationFile"("customerReturnId", "createdAt");

-- CreateIndex
CREATE INDEX "OperationFile_paymentId_createdAt_idx" ON "OperationFile"("paymentId", "createdAt");

-- CreateIndex
CREATE INDEX "OperationFile_expenseId_createdAt_idx" ON "OperationFile"("expenseId", "createdAt");

-- AddForeignKey
ALTER TABLE "OperationFile" ADD CONSTRAINT "OperationFile_purchaseOrderId_fkey" FOREIGN KEY ("purchaseOrderId") REFERENCES "PurchaseOrder"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "OperationFile" ADD CONSTRAINT "OperationFile_shipmentId_fkey" FOREIGN KEY ("shipmentId") REFERENCES "Shipment"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "OperationFile" ADD CONSTRAINT "OperationFile_customerReturnId_fkey" FOREIGN KEY ("customerReturnId") REFERENCES "CustomerReturn"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "OperationFile" ADD CONSTRAINT "OperationFile_paymentId_fkey" FOREIGN KEY ("paymentId") REFERENCES "Payment"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "OperationFile" ADD CONSTRAINT "OperationFile_expenseId_fkey" FOREIGN KEY ("expenseId") REFERENCES "Expense"("id") ON DELETE RESTRICT ON UPDATE CASCADE;


-- ───────────── 手写部分 ─────────────

ALTER TABLE "OperationFile" ADD CONSTRAINT "OperationFile_owner" CHECK (num_nonnulls("purchaseOrderId", "shipmentId", "customerReturnId", "paymentId", "expenseId") = 1);

-- 文件不能换内容,也不能删除,只能标记为移除
CREATE FUNCTION protect_operation_file() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' OR OLD."removedAt" IS NOT NULL
    OR (NEW.id, NEW."purchaseOrderId", NEW."shipmentId", NEW."customerReturnId", NEW."paymentId", NEW."expenseId", NEW.name, NEW.mime, NEW.size, NEW.content, NEW."createdById", NEW."createdAt")
      IS DISTINCT FROM
       (OLD.id, OLD."purchaseOrderId", OLD."shipmentId", OLD."customerReturnId", OLD."paymentId", OLD."expenseId", OLD.name, OLD.mime, OLD.size, OLD.content, OLD."createdById", OLD."createdAt") THEN
    RAISE EXCEPTION 'operation file is locked';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER "OperationFile_protect" BEFORE UPDATE OR DELETE ON "OperationFile" FOR EACH ROW EXECUTE FUNCTION protect_operation_file();
