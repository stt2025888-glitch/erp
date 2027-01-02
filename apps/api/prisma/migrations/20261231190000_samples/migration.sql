-- 样品单:寄了什么、快递单号、客户反馈。明细(items)抄下当时的品名和规格,不引用产品资料
CREATE TABLE "Sample" (
    "id" UUID NOT NULL,
    "code" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'PREPARING',
    "date" DATE NOT NULL,
    "customerId" UUID NOT NULL,
    "customerCode" TEXT NOT NULL,
    "customerName" TEXT NOT NULL,
    "contactName" TEXT NOT NULL DEFAULT '',
    "address" TEXT NOT NULL DEFAULT '',
    "needBy" DATE,
    "samplePayer" TEXT NOT NULL,
    "freightPayer" TEXT NOT NULL,
    "items" JSONB NOT NULL,
    "remark" TEXT NOT NULL DEFAULT '',
    "previousId" UUID,
    "sentDate" DATE,
    "courier" TEXT NOT NULL DEFAULT '',
    "trackingNo" TEXT NOT NULL DEFAULT '',
    "result" TEXT,
    "feedbackDate" DATE,
    "feedback" TEXT NOT NULL DEFAULT '',
    "voidReason" TEXT NOT NULL DEFAULT '',
    "version" INTEGER NOT NULL DEFAULT 1,
    "createdById" UUID NOT NULL,
    "createdByName" TEXT NOT NULL,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "Sample_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "Sample_code_key" ON "Sample"("code");
CREATE INDEX "Sample_customerId_idx" ON "Sample"("customerId");
CREATE INDEX "Sample_status_sentDate_idx" ON "Sample"("status", "sentDate");
ALTER TABLE "Sample" ADD CONSTRAINT "Sample_customerId_fkey" FOREIGN KEY ("customerId") REFERENCES "Customer"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "Sample" ADD CONSTRAINT "Sample_previousId_fkey" FOREIGN KEY ("previousId") REFERENCES "Sample"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "Sample" ADD CONSTRAINT "Sample_values" CHECK (
  status IN ('PREPARING', 'SENT', 'CLOSED', 'VOID')
  AND "samplePayer" IN ('SELLER', 'BUYER') AND "freightPayer" IN ('SELLER', 'BUYER')
  AND jsonb_typeof(items) = 'array'
  AND (status <> 'SENT' OR "sentDate" IS NOT NULL)
  AND (status <> 'CLOSED' OR ("sentDate" IS NOT NULL AND result IN ('APPROVED', 'CHANGE', 'REJECTED') AND "feedbackDate" IS NOT NULL))
);
-- 寄出后寄了什么不能再改;作废的什么都不能改;不能删除
CREATE FUNCTION protect_sample() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN RAISE EXCEPTION 'sample is locked'; END IF;
  IF OLD.status = 'VOID' OR NEW.id <> OLD.id OR NEW.code <> OLD.code
    OR (OLD.status <> 'PREPARING' AND (NEW.status = 'PREPARING' OR NEW.items <> OLD.items OR NEW."customerId" <> OLD."customerId")) THEN
    RAISE EXCEPTION 'sample is locked';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER "Sample_protect" BEFORE UPDATE OR DELETE ON "Sample" FOR EACH ROW EXECUTE FUNCTION protect_sample();

-- 业务员登记,单证帮忙寄(老板是 '*',不用加)。只加不减,并留下操作记录
WITH grants (code, added) AS (
  VALUES ('SALES', ARRAY['sample.view', 'sample.edit']), ('SHIPPING', ARRAY['sample.view', 'sample.edit'])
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
