-- 报价没成交的原因
CREATE TABLE "QuotationLoss" (
    "id" UUID NOT NULL,
    "documentId" UUID NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'VALID',
    "reason" TEXT NOT NULL,
    "note" TEXT NOT NULL DEFAULT '',
    "createdById" UUID NOT NULL,
    "createdByName" TEXT NOT NULL,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "undoneByName" TEXT NOT NULL DEFAULT '',
    "undoneAt" TIMESTAMPTZ(3),

    CONSTRAINT "QuotationLoss_pkey" PRIMARY KEY ("id")
);
CREATE INDEX "QuotationLoss_documentId_idx" ON "QuotationLoss"("documentId");
ALTER TABLE "QuotationLoss" ADD CONSTRAINT "QuotationLoss_documentId_fkey" FOREIGN KEY ("documentId") REFERENCES "SalesDocument"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- 每张报价同时最多一条有效的
CREATE UNIQUE INDEX "QuotationLoss_one_valid" ON "QuotationLoss"("documentId") WHERE status = 'VALID';
ALTER TABLE "QuotationLoss" ADD CONSTRAINT "QuotationLoss_status" CHECK (
  status IN ('VALID','UNDONE') AND (status = 'UNDONE') = ("undoneAt" IS NOT NULL)
);

-- 不能删除;内容不能改,只能取消一次
CREATE FUNCTION protect_quotation_loss() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  workflow text[] := ARRAY['status','undoneByName','undoneAt'];
BEGIN
  IF TG_OP = 'DELETE' OR OLD.status <> 'VALID' OR to_jsonb(NEW) - workflow <> to_jsonb(OLD) - workflow THEN
    RAISE EXCEPTION 'quotation loss is locked';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER "QuotationLoss_protect" BEFORE UPDATE OR DELETE ON "QuotationLoss"
  FOR EACH ROW EXECUTE FUNCTION protect_quotation_loss();
