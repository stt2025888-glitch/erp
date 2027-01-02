-- 银行账户余额、转账和其他收支、银行流水对账

-- CreateTable
CREATE TABLE "BankEntry" (
    "id" UUID NOT NULL,
    "code" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'VALID',
    "kind" TEXT NOT NULL,
    "type" TEXT NOT NULL DEFAULT '',
    "date" DATE NOT NULL,
    "accountId" UUID NOT NULL,
    "bank" TEXT NOT NULL,
    "currencyCode" TEXT NOT NULL,
    "amount" DECIMAL(18,4) NOT NULL,
    "bankFee" DECIMAL(18,4) NOT NULL DEFAULT 0,
    "toAccountId" UUID,
    "toBank" TEXT NOT NULL DEFAULT '',
    "toCurrencyCode" TEXT NOT NULL DEFAULT '',
    "toAmount" DECIMAL(18,4),
    "baseCurrencyCode" TEXT NOT NULL,
    "rate" DECIMAL(18,8),
    "baseAmount" DECIMAL(18,4),
    "party" TEXT NOT NULL DEFAULT '',
    "reference" TEXT NOT NULL DEFAULT '',
    "remark" TEXT NOT NULL DEFAULT '',
    "version" INTEGER NOT NULL DEFAULT 1,
    "createdById" UUID,
    "createdByName" TEXT NOT NULL,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "voidReason" TEXT NOT NULL DEFAULT '',
    "voidedByName" TEXT NOT NULL DEFAULT '',
    "voidedAt" TIMESTAMPTZ(3),

    CONSTRAINT "BankEntry_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "BankImport" (
    "id" UUID NOT NULL,
    "accountId" UUID NOT NULL,
    "fileName" TEXT NOT NULL DEFAULT '',
    "added" INTEGER NOT NULL,
    "skipped" INTEGER NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'VALID',
    "createdById" UUID,
    "createdByName" TEXT NOT NULL,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "voidedByName" TEXT NOT NULL DEFAULT '',
    "voidedAt" TIMESTAMPTZ(3),

    CONSTRAINT "BankImport_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "BankLine" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "importId" UUID NOT NULL,
    "accountId" UUID NOT NULL,
    "position" INTEGER NOT NULL,
    "date" DATE NOT NULL,
    "amount" DECIMAL(18,4) NOT NULL,
    "balance" DECIMAL(18,4),
    "party" TEXT NOT NULL DEFAULT '',
    "reference" TEXT NOT NULL DEFAULT '',
    "remark" TEXT NOT NULL DEFAULT '',
    "fingerprint" TEXT NOT NULL,
    "active" BOOLEAN NOT NULL DEFAULT true,
    "ignoredReason" TEXT NOT NULL DEFAULT '',
    "ignoredByName" TEXT NOT NULL DEFAULT '',

    CONSTRAINT "BankLine_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "BankMatch" (
    "id" BIGSERIAL NOT NULL,
    "lineId" UUID NOT NULL,
    "moveKind" TEXT NOT NULL,
    "moveId" UUID NOT NULL,
    "active" BOOLEAN NOT NULL DEFAULT true,
    "auto" BOOLEAN NOT NULL DEFAULT false,
    "createdByName" TEXT NOT NULL,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "undoneByName" TEXT NOT NULL DEFAULT '',
    "undoneAt" TIMESTAMPTZ(3),

    CONSTRAINT "BankMatch_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "BankEntry_code_key" ON "BankEntry"("code");

-- CreateIndex
CREATE INDEX "BankEntry_accountId_date_idx" ON "BankEntry"("accountId", "date");

-- CreateIndex
CREATE INDEX "BankEntry_toAccountId_date_idx" ON "BankEntry"("toAccountId", "date");

-- CreateIndex
CREATE INDEX "BankEntry_date_idx" ON "BankEntry"("date");

-- CreateIndex
CREATE INDEX "BankImport_accountId_idx" ON "BankImport"("accountId");

-- CreateIndex
CREATE INDEX "BankLine_accountId_date_idx" ON "BankLine"("accountId", "date");

-- CreateIndex
CREATE INDEX "BankLine_importId_idx" ON "BankLine"("importId");

-- CreateIndex
CREATE INDEX "BankMatch_lineId_idx" ON "BankMatch"("lineId");

-- AddForeignKey
ALTER TABLE "BankEntry" ADD CONSTRAINT "BankEntry_accountId_fkey" FOREIGN KEY ("accountId") REFERENCES "CompanyBankAccount"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "BankEntry" ADD CONSTRAINT "BankEntry_toAccountId_fkey" FOREIGN KEY ("toAccountId") REFERENCES "CompanyBankAccount"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "BankImport" ADD CONSTRAINT "BankImport_accountId_fkey" FOREIGN KEY ("accountId") REFERENCES "CompanyBankAccount"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "BankLine" ADD CONSTRAINT "BankLine_importId_fkey" FOREIGN KEY ("importId") REFERENCES "BankImport"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "BankMatch" ADD CONSTRAINT "BankMatch_lineId_fkey" FOREIGN KEY ("lineId") REFERENCES "BankLine"("id") ON DELETE RESTRICT ON UPDATE CASCADE;


-- ───────────── 手写部分 ─────────────

ALTER TABLE "BankEntry" ADD CONSTRAINT "BankEntry_check" CHECK (
  status IN ('VALID','VOID') AND kind IN ('OPENING','TRANSFER','IN','OUT') AND amount >= 0 AND (kind = 'OPENING' OR amount > 0) AND "bankFee" >= 0
  AND (rate IS NULL OR rate > 0) AND ((kind IN ('IN','OUT')) = (type <> ''))
  AND (kind NOT IN ('IN','OUT') OR rate IS NOT NULL) AND ("bankFee" = 0 OR (kind = 'TRANSFER' AND rate IS NOT NULL))
  AND ((kind = 'TRANSFER') = ("toAccountId" IS NOT NULL AND "toAmount" IS NOT NULL)) AND ("toAmount" IS NULL OR "toAmount" > 0)
  AND "toAccountId" IS DISTINCT FROM "accountId"
);
-- 一个账户只有一个有效的期初余额
CREATE UNIQUE INDEX "BankEntry_opening" ON "BankEntry"("accountId") WHERE kind = 'OPENING' AND status = 'VALID';
CREATE TRIGGER "BankEntry_protect" BEFORE UPDATE OR DELETE ON "BankEntry" FOR EACH ROW EXECUTE FUNCTION protect_money();

ALTER TABLE "BankImport" ADD CONSTRAINT "BankImport_check" CHECK (status IN ('VALID','VOID') AND added >= 0 AND skipped >= 0);
ALTER TABLE "BankLine" ADD CONSTRAINT "BankLine_check" CHECK (amount <> 0);
CREATE UNIQUE INDEX "BankLine_fingerprint" ON "BankLine"("accountId", fingerprint) WHERE active;
ALTER TABLE "BankMatch" ADD CONSTRAINT "BankMatch_check" CHECK ("moveKind" IN ('RECEIPT','REFUND','PAYMENT','ENTRY','TRANSFER_IN'));
-- 账里的一笔只能对上一行流水
CREATE UNIQUE INDEX "BankMatch_move" ON "BankMatch"("moveKind", "moveId") WHERE active;

-- 流水的内容不能改也不能删,只能标记作废或不用对账
CREATE FUNCTION protect_bank_line() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  marks text[] := ARRAY['active','ignoredReason','ignoredByName'];
BEGIN
  IF TG_OP = 'DELETE' OR NOT OLD.active OR to_jsonb(NEW) - marks <> to_jsonb(OLD) - marks THEN
    RAISE EXCEPTION 'record is locked';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER "BankLine_protect" BEFORE UPDATE OR DELETE ON "BankLine" FOR EACH ROW EXECUTE FUNCTION protect_bank_line();
CREATE FUNCTION protect_bank_match() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  marks text[] := ARRAY['active','undoneByName','undoneAt'];
BEGIN
  IF TG_OP = 'DELETE' OR NOT OLD.active OR to_jsonb(NEW) - marks <> to_jsonb(OLD) - marks THEN
    RAISE EXCEPTION 'record is locked';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER "BankMatch_protect" BEFORE UPDATE OR DELETE ON "BankMatch" FOR EACH ROW EXECUTE FUNCTION protect_bank_match();
