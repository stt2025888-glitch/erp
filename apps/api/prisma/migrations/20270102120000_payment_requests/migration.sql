-- 付款申请

-- CreateTable
CREATE TABLE "PaymentRequest" (
    "id" UUID NOT NULL,
    "code" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'PENDING',
    "date" DATE NOT NULL,
    "payBy" DATE,
    "supplierId" UUID,
    "payeeName" TEXT NOT NULL,
    "payeeAccount" TEXT NOT NULL DEFAULT '',
    "currencyCode" TEXT NOT NULL,
    "amount" DECIMAL(18,4) NOT NULL,
    "remark" TEXT NOT NULL DEFAULT '',
    "paymentId" UUID,
    "version" INTEGER NOT NULL DEFAULT 1,
    "createdById" UUID,
    "createdByName" TEXT NOT NULL,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL,
    "reviewedByName" TEXT NOT NULL DEFAULT '',
    "reviewedAt" TIMESTAMPTZ(3),
    "reason" TEXT NOT NULL DEFAULT '',

    CONSTRAINT "PaymentRequest_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "PaymentRequestLine" (
    "id" BIGSERIAL NOT NULL,
    "requestId" UUID NOT NULL,
    "purchaseOrderId" UUID,
    "expenseId" UUID,
    "code" TEXT NOT NULL,
    "amount" DECIMAL(18,4) NOT NULL,

    CONSTRAINT "PaymentRequestLine_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "PaymentRequest_code_key" ON "PaymentRequest"("code");

-- CreateIndex
CREATE INDEX "PaymentRequest_status_idx" ON "PaymentRequest"("status");

-- CreateIndex
CREATE INDEX "PaymentRequest_paymentId_idx" ON "PaymentRequest"("paymentId");

-- CreateIndex
CREATE INDEX "PaymentRequest_supplierId_idx" ON "PaymentRequest"("supplierId");

-- CreateIndex
CREATE INDEX "PaymentRequestLine_requestId_idx" ON "PaymentRequestLine"("requestId");

-- CreateIndex
CREATE INDEX "PaymentRequestLine_purchaseOrderId_idx" ON "PaymentRequestLine"("purchaseOrderId");

-- CreateIndex
CREATE INDEX "PaymentRequestLine_expenseId_idx" ON "PaymentRequestLine"("expenseId");

-- AddForeignKey
ALTER TABLE "PaymentRequest" ADD CONSTRAINT "PaymentRequest_supplierId_fkey" FOREIGN KEY ("supplierId") REFERENCES "Supplier"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PaymentRequest" ADD CONSTRAINT "PaymentRequest_paymentId_fkey" FOREIGN KEY ("paymentId") REFERENCES "Payment"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PaymentRequestLine" ADD CONSTRAINT "PaymentRequestLine_requestId_fkey" FOREIGN KEY ("requestId") REFERENCES "PaymentRequest"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PaymentRequestLine" ADD CONSTRAINT "PaymentRequestLine_purchaseOrderId_fkey" FOREIGN KEY ("purchaseOrderId") REFERENCES "PurchaseOrder"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PaymentRequestLine" ADD CONSTRAINT "PaymentRequestLine_expenseId_fkey" FOREIGN KEY ("expenseId") REFERENCES "Expense"("id") ON DELETE RESTRICT ON UPDATE CASCADE;


-- ───────────── 手写部分 ─────────────

ALTER TABLE "PaymentRequest" ADD CONSTRAINT "PaymentRequest_check" CHECK (
  status IN ('PENDING','APPROVED','PAID','REJECTED','VOID') AND amount > 0 AND (status = 'PAID') = ("paymentId" IS NOT NULL)
);
ALTER TABLE "PaymentRequestLine" ADD CONSTRAINT "PaymentRequestLine_check" CHECK (amount > 0 AND num_nonnulls("purchaseOrderId", "expenseId") = 1);

-- 提交以后内容不能改,只能批准、退回、撤回和付款。要改就撤回重新申请
CREATE FUNCTION protect_payment_request() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  marks text[] := ARRAY['status','version','updatedAt','reviewedByName','reviewedAt','reason','paymentId'];
BEGIN
  IF TG_OP = 'DELETE' OR OLD.status IN ('REJECTED','VOID') OR to_jsonb(NEW) - marks <> to_jsonb(OLD) - marks THEN
    RAISE EXCEPTION 'record is locked';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER "PaymentRequest_protect" BEFORE UPDATE OR DELETE ON "PaymentRequest" FOR EACH ROW EXECUTE FUNCTION protect_payment_request();
CREATE FUNCTION protect_payment_request_line() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'record is locked';
END $$;
CREATE TRIGGER "PaymentRequestLine_protect" BEFORE UPDATE OR DELETE ON "PaymentRequestLine" FOR EACH ROW EXECUTE FUNCTION protect_payment_request_line();

-- ───────────── 新权限(只加不减,并留下操作记录) ─────────────

WITH grants (code, added) AS (
  VALUES
    ('PURCHASE', ARRAY['payment.request']),
    ('FINANCE', ARRAY['payment.request'])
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
