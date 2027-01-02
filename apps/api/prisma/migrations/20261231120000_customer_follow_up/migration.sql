-- 客户跟进记录
CREATE TABLE "CustomerFollowUp" (
    "id" UUID NOT NULL,
    "customerId" UUID NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'VALID',
    "date" DATE NOT NULL,
    "kind" TEXT NOT NULL,
    "content" TEXT NOT NULL,
    "nextDate" DATE,
    "version" INTEGER NOT NULL DEFAULT 1,
    "createdById" UUID NOT NULL,
    "createdByName" TEXT NOT NULL,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "voidedByName" TEXT NOT NULL DEFAULT '',
    "voidedAt" TIMESTAMPTZ(3),

    CONSTRAINT "CustomerFollowUp_pkey" PRIMARY KEY ("id")
);
CREATE INDEX "CustomerFollowUp_customerId_date_createdAt_idx" ON "CustomerFollowUp"("customerId", "date", "createdAt");
ALTER TABLE "CustomerFollowUp" ADD CONSTRAINT "CustomerFollowUp_customerId_fkey" FOREIGN KEY ("customerId") REFERENCES "Customer"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "CustomerFollowUp" ADD CONSTRAINT "CustomerFollowUp_status" CHECK (
  status IN ('VALID','VOID') AND (status = 'VOID') = ("voidedAt" IS NOT NULL)
);
ALTER TABLE "CustomerFollowUp" ADD CONSTRAINT "CustomerFollowUp_next" CHECK ("nextDate" >= date);

-- 不能删除;内容不能改,只能作废一次
CREATE FUNCTION protect_customer_follow_up() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  workflow text[] := ARRAY['status','version','voidedByName','voidedAt'];
BEGIN
  IF TG_OP = 'DELETE' OR OLD.status <> 'VALID' OR to_jsonb(NEW) - workflow <> to_jsonb(OLD) - workflow THEN
    RAISE EXCEPTION 'customer follow-up is locked';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER "CustomerFollowUp_protect" BEFORE UPDATE OR DELETE ON "CustomerFollowUp"
  FOR EACH ROW EXECUTE FUNCTION protect_customer_follow_up();
