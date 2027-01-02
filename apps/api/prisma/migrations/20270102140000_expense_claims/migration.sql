-- 报销单

-- CreateTable
CREATE TABLE "ExpenseClaim" (
    "id" UUID NOT NULL,
    "code" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'DRAFT',
    "date" DATE NOT NULL,
    "personId" UUID NOT NULL,
    "personName" TEXT NOT NULL,
    "currencyCode" TEXT NOT NULL,
    "amount" DECIMAL(18,4) NOT NULL,
    "payeeAccount" TEXT NOT NULL DEFAULT '',
    "remark" TEXT NOT NULL DEFAULT '',
    "reason" TEXT NOT NULL DEFAULT '',
    "reviewedByName" TEXT NOT NULL DEFAULT '',
    "reviewedAt" TIMESTAMPTZ(3),
    "version" INTEGER NOT NULL DEFAULT 1,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "ExpenseClaim_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ExpenseClaimLine" (
    "id" UUID NOT NULL,
    "claimId" UUID NOT NULL,
    "no" INTEGER NOT NULL,
    "date" DATE NOT NULL,
    "type" TEXT NOT NULL,
    "description" TEXT NOT NULL,
    "amount" DECIMAL(18,4) NOT NULL,
    "orderId" UUID,
    "orderCode" TEXT NOT NULL DEFAULT '',
    "expenseId" UUID,

    CONSTRAINT "ExpenseClaimLine_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ExpenseClaimFile" (
    "id" UUID NOT NULL,
    "claimId" UUID NOT NULL,
    "name" TEXT NOT NULL,
    "mime" TEXT NOT NULL,
    "size" INTEGER NOT NULL,
    "content" BYTEA NOT NULL,
    "createdById" UUID NOT NULL,
    "createdByName" TEXT NOT NULL,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "removedAt" TIMESTAMPTZ(3),
    "removedByName" TEXT NOT NULL DEFAULT '',

    CONSTRAINT "ExpenseClaimFile_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "ExpenseClaim_code_key" ON "ExpenseClaim"("code");

-- CreateIndex
CREATE INDEX "ExpenseClaim_status_idx" ON "ExpenseClaim"("status");

-- CreateIndex
CREATE INDEX "ExpenseClaim_personId_idx" ON "ExpenseClaim"("personId");

-- CreateIndex
CREATE UNIQUE INDEX "ExpenseClaimLine_expenseId_key" ON "ExpenseClaimLine"("expenseId");

-- CreateIndex
CREATE UNIQUE INDEX "ExpenseClaimLine_claimId_no_key" ON "ExpenseClaimLine"("claimId", "no");

-- CreateIndex
CREATE INDEX "ExpenseClaimFile_claimId_createdAt_idx" ON "ExpenseClaimFile"("claimId", "createdAt");

-- AddForeignKey
ALTER TABLE "ExpenseClaimLine" ADD CONSTRAINT "ExpenseClaimLine_claimId_fkey" FOREIGN KEY ("claimId") REFERENCES "ExpenseClaim"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ExpenseClaimLine" ADD CONSTRAINT "ExpenseClaimLine_expenseId_fkey" FOREIGN KEY ("expenseId") REFERENCES "Expense"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ExpenseClaimFile" ADD CONSTRAINT "ExpenseClaimFile_claimId_fkey" FOREIGN KEY ("claimId") REFERENCES "ExpenseClaim"("id") ON DELETE RESTRICT ON UPDATE CASCADE;


-- ───────────── 手写部分 ─────────────

ALTER TABLE "ExpenseClaim" ADD CONSTRAINT "ExpenseClaim_check" CHECK (status IN ('DRAFT','PENDING','APPROVED','VOID') AND amount > 0);
ALTER TABLE "ExpenseClaimLine" ADD CONSTRAINT "ExpenseClaimLine_check" CHECK (amount > 0 AND description <> '');

-- 草稿能改;交上去以后内容不能改,只能批准、退回和作废;作废以后什么都不能改
CREATE FUNCTION protect_expense_claim() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  marks text[] := ARRAY['status','version','updatedAt','reason','reviewedByName','reviewedAt'];
BEGIN
  IF TG_OP = 'DELETE' OR OLD.status = 'VOID' OR (OLD.status = 'APPROVED' AND NEW.status <> 'VOID')
    OR (OLD.status <> 'DRAFT' AND to_jsonb(NEW) - marks <> to_jsonb(OLD) - marks) THEN
    RAISE EXCEPTION 'record is locked';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER "ExpenseClaim_protect" BEFORE UPDATE OR DELETE ON "ExpenseClaim" FOR EACH ROW EXECUTE FUNCTION protect_expense_claim();

-- 草稿的明细整份换掉,改了什么在操作记录里;等批准的只能写上生成了哪笔费用
CREATE FUNCTION protect_expense_claim_line() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  state text := (SELECT status FROM "ExpenseClaim" WHERE id = COALESCE(NEW."claimId", OLD."claimId"));
BEGIN
  IF state <> 'DRAFT' AND NOT (state = 'PENDING' AND TG_OP = 'UPDATE' AND to_jsonb(NEW) - 'expenseId' = to_jsonb(OLD) - 'expenseId') THEN
    RAISE EXCEPTION 'record is locked';
  END IF;
  RETURN COALESCE(NEW, OLD);
END $$;
CREATE TRIGGER "ExpenseClaimLine_protect" BEFORE INSERT OR UPDATE OR DELETE ON "ExpenseClaimLine" FOR EACH ROW EXECUTE FUNCTION protect_expense_claim_line();

CREATE FUNCTION protect_expense_claim_file() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  marks text[] := ARRAY['removedAt','removedByName'];
BEGIN
  IF TG_OP = 'DELETE' OR OLD."removedAt" IS NOT NULL OR to_jsonb(NEW) - marks <> to_jsonb(OLD) - marks THEN
    RAISE EXCEPTION 'record is locked';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER "ExpenseClaimFile_protect" BEFORE UPDATE OR DELETE ON "ExpenseClaimFile" FOR EACH ROW EXECUTE FUNCTION protect_expense_claim_file();

-- ───────────── 新权限(只加不减,并留下操作记录) ─────────────

WITH grants (code, added) AS (
  VALUES
    ('FINANCE', ARRAY['claim.view','claim.edit','claim.viewAll']),
    ('SALES', ARRAY['claim.view','claim.edit']),
    ('PURCHASE', ARRAY['claim.view','claim.edit']),
    ('SHIPPING', ARRAY['claim.view','claim.edit']),
    ('PRODUCTION', ARRAY['claim.view','claim.edit']),
    ('WAREHOUSE', ARRAY['claim.view','claim.edit']),
    ('ENGINEER', ARRAY['claim.view','claim.edit']),
    ('INSPECTOR', ARRAY['claim.view','claim.edit'])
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
