-- 订单收款
CREATE TABLE "SalesReceipt" (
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
    "remark" TEXT NOT NULL DEFAULT '',
    "version" INTEGER NOT NULL DEFAULT 1,
    "createdById" UUID,
    "createdByName" TEXT NOT NULL,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "voidReason" TEXT NOT NULL DEFAULT '',
    "voidedByName" TEXT NOT NULL DEFAULT '',
    "voidedAt" TIMESTAMPTZ(3),

    CONSTRAINT "SalesReceipt_pkey" PRIMARY KEY ("id")
);
CREATE INDEX "SalesReceipt_documentId_idx" ON "SalesReceipt"("documentId");
ALTER TABLE "SalesReceipt" ADD CONSTRAINT "SalesReceipt_documentId_fkey" FOREIGN KEY ("documentId") REFERENCES "SalesDocument"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE "SalesReceipt" ADD CONSTRAINT "SalesReceipt_amounts" CHECK (
  amount > 0 AND "bankFee" >= 0 AND "bankFee" <= amount AND rate > 0 AND "baseAmount" >= 0
);
ALTER TABLE "SalesReceipt" ADD CONSTRAINT "SalesReceipt_status" CHECK (
  status IN ('VALID','VOID') AND (status = 'VOID') = ("voidedAt" IS NOT NULL)
);

-- 不能删除;内容不能改,只能作废一次
CREATE FUNCTION protect_sales_receipt() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  workflow text[] := ARRAY['status','version','voidReason','voidedByName','voidedAt'];
BEGIN
  IF TG_OP = 'DELETE' OR OLD.status <> 'VALID' OR to_jsonb(NEW) - workflow <> to_jsonb(OLD) - workflow THEN
    RAISE EXCEPTION 'sales receipt is locked';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER "SalesReceipt_protect" BEFORE UPDATE OR DELETE ON "SalesReceipt"
  FOR EACH ROW EXECUTE FUNCTION protect_sales_receipt();

-- 登记收款的权限给财务(老板是 '*',不用加)。只加不减,并留下操作记录
WITH grants (code, added) AS (
  VALUES ('FINANCE', ARRAY['order.receipt'])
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
