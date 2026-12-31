-- 询盘:谁来问的、要什么、最晚哪天回复,后来做了哪张报价单或为什么没报
CREATE TABLE "Inquiry" (
    "id" UUID NOT NULL,
    "code" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'OPEN',
    "date" DATE NOT NULL,
    "replyBy" DATE NOT NULL,
    "source" TEXT,
    "customerId" UUID,
    "companyName" TEXT NOT NULL,
    "contactName" TEXT NOT NULL DEFAULT '',
    "contact" TEXT NOT NULL DEFAULT '',
    "reference" TEXT NOT NULL DEFAULT '',
    "need" TEXT NOT NULL,
    "ownerId" UUID NOT NULL,
    "quotationId" UUID,
    "closeReason" TEXT,
    "note" TEXT NOT NULL DEFAULT '',
    "version" INTEGER NOT NULL DEFAULT 1,
    "createdById" UUID NOT NULL,
    "createdByName" TEXT NOT NULL,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "Inquiry_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "Inquiry_code_key" ON "Inquiry"("code");
CREATE INDEX "Inquiry_status_replyBy_idx" ON "Inquiry"("status", "replyBy");
CREATE INDEX "Inquiry_customerId_idx" ON "Inquiry"("customerId");
CREATE INDEX "Inquiry_ownerId_idx" ON "Inquiry"("ownerId");
CREATE INDEX "Inquiry_quotationId_idx" ON "Inquiry"("quotationId");
ALTER TABLE "Inquiry" ADD CONSTRAINT "Inquiry_customerId_fkey" FOREIGN KEY ("customerId") REFERENCES "Customer"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "Inquiry" ADD CONSTRAINT "Inquiry_ownerId_fkey" FOREIGN KEY ("ownerId") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "Inquiry" ADD CONSTRAINT "Inquiry_quotationId_fkey" FOREIGN KEY ("quotationId") REFERENCES "SalesDocument"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "Inquiry" ADD CONSTRAINT "Inquiry_values" CHECK (
  status IN ('OPEN', 'QUOTED', 'CLOSED', 'VOID') AND "replyBy" >= date
  AND (status <> 'QUOTED' OR ("quotationId" IS NOT NULL AND "customerId" IS NOT NULL))
  AND (status <> 'CLOSED' OR "closeReason" IN ('NOT_OURS', 'TOO_SMALL', 'NO_REPLY', 'SPAM', 'OTHER'))
);
-- 不能删除,作废后不能再改
CREATE FUNCTION protect_inquiry() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN RAISE EXCEPTION 'inquiry is locked'; END IF;
  IF OLD.status = 'VOID' OR NEW.id <> OLD.id OR NEW.code <> OLD.code THEN RAISE EXCEPTION 'inquiry is locked'; END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER "Inquiry_protect" BEFORE UPDATE OR DELETE ON "Inquiry" FOR EACH ROW EXECUTE FUNCTION protect_inquiry();

-- 业务员登记和处理(老板是 '*',不用加)。只加不减,并留下操作记录
WITH before AS (
  SELECT id, code, permissions FROM "Role" WHERE code = 'SALES'
), updated AS (
  UPDATE "Role" r SET permissions = r.permissions || ARRAY['inquiry.view', 'inquiry.edit'], version = r.version + 1, "updatedAt" = now()
  FROM before b WHERE r.id = b.id
  RETURNING r.id, r.permissions
)
INSERT INTO "AuditLog" ("userName", entity, "entityId", label, action, changes)
SELECT '系统升级', 'roles', b.id::text, b.code, 'UPDATE',
  jsonb_build_object('permissions', jsonb_build_array(to_jsonb(b.permissions), to_jsonb(u.permissions)))
FROM before b JOIN updated u USING (id);
