-- 退税到账时可以同时记进银行账户(其他收入里的出口退税),这里存那一笔的 id
ALTER TABLE "RefundClaim" ADD COLUMN "bankEntryId" UUID;
CREATE INDEX "RefundClaim_bankEntryId_idx" ON "RefundClaim"("bankEntryId");
ALTER TABLE "RefundClaim" ADD CONSTRAINT "RefundClaim_bankEntryId_fkey" FOREIGN KEY ("bankEntryId") REFERENCES "BankEntry"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- 到账登记错了可以撤回到审核通过
CREATE OR REPLACE FUNCTION protect_refund_claim() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  workflow text[] := ARRAY['status','statusNote','submittedOn','approvedOn','refundedOn','refundedAmount','bankEntryId','filedOn','filedPlace','version','updatedAt'];
BEGIN
  IF TG_OP = 'DELETE' OR OLD.status = 'VOID' OR NEW.code <> OLD.code THEN
    RAISE EXCEPTION 'refund claim is locked';
  END IF;
  IF NEW.status <> OLD.status AND (OLD.status || '>' || NEW.status) NOT IN (
    'DRAFT>SUBMITTED','DRAFT>VOID','SUBMITTED>DRAFT','SUBMITTED>APPROVED','APPROVED>DRAFT','APPROVED>REFUNDED','REFUNDED>APPROVED'
  ) THEN
    RAISE EXCEPTION 'refund claim status % cannot become %', OLD.status, NEW.status;
  END IF;
  IF OLD.status <> 'DRAFT' AND to_jsonb(NEW) - workflow <> to_jsonb(OLD) - workflow THEN
    RAISE EXCEPTION 'refund claim is locked';
  END IF;
  RETURN NEW;
END $$;
