-- 信用证和交单。规则见 docs/customs.md

-- CreateTable
CREATE TABLE "LetterOfCredit" (
    "id" UUID NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'DRAFT',
    "lcNo" TEXT NOT NULL,
    "customerId" UUID NOT NULL,
    "customerCode" TEXT NOT NULL,
    "customerName" TEXT NOT NULL,
    "issuingBank" TEXT NOT NULL,
    "advisingBank" TEXT NOT NULL DEFAULT '',
    "currencyCode" TEXT NOT NULL,
    "amount" DECIMAL(18,2) NOT NULL,
    "plusPercent" DECIMAL(5,2) NOT NULL DEFAULT 0,
    "minusPercent" DECIMAL(5,2) NOT NULL DEFAULT 0,
    "issuedOn" DATE,
    "receivedOn" DATE,
    "latestShipment" DATE,
    "expiresOn" DATE NOT NULL,
    "expiryPlace" TEXT NOT NULL DEFAULT '',
    "presentDays" INTEGER NOT NULL DEFAULT 21,
    "tenor" TEXT NOT NULL,
    "usanceDays" INTEGER,
    "partialAllowed" BOOLEAN NOT NULL DEFAULT true,
    "transhipAllowed" BOOLEAN NOT NULL DEFAULT true,
    "tradeTerm" TEXT,
    "loadingPort" TEXT NOT NULL DEFAULT '',
    "destinationPort" TEXT NOT NULL DEFAULT '',
    "goods" TEXT NOT NULL DEFAULT '',
    "documents" JSONB NOT NULL DEFAULT '[]',
    "terms" TEXT NOT NULL DEFAULT '',
    "orderIds" UUID[] DEFAULT ARRAY[]::UUID[],
    "remark" TEXT NOT NULL DEFAULT '',
    "amendments" INTEGER NOT NULL DEFAULT 0,
    "amendNo" TEXT NOT NULL DEFAULT '',
    "amendedOn" DATE,
    "statusNote" TEXT NOT NULL DEFAULT '',
    "version" INTEGER NOT NULL DEFAULT 1,
    "createdById" UUID,
    "createdByName" TEXT NOT NULL,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "LetterOfCredit_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "LcPresentation" (
    "id" UUID NOT NULL,
    "creditId" UUID NOT NULL,
    "shipmentId" UUID NOT NULL,
    "shipmentCode" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'PRESENTED',
    "presentedOn" DATE NOT NULL,
    "currencyCode" TEXT NOT NULL,
    "amount" DECIMAL(18,2) NOT NULL,
    "courier" TEXT NOT NULL DEFAULT '',
    "trackingNo" TEXT NOT NULL DEFAULT '',
    "discrepancy" TEXT NOT NULL DEFAULT '',
    "acceptedOn" DATE,
    "dueOn" DATE,
    "paidOn" DATE,
    "paidAmount" DECIMAL(18,2),
    "closedOn" DATE,
    "note" TEXT NOT NULL DEFAULT '',
    "version" INTEGER NOT NULL DEFAULT 1,
    "createdById" UUID,
    "createdByName" TEXT NOT NULL,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "LcPresentation_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "LetterOfCredit_customerId_idx" ON "LetterOfCredit"("customerId");

-- CreateIndex
CREATE INDEX "LetterOfCredit_status_latestShipment_idx" ON "LetterOfCredit"("status", "latestShipment");

-- CreateIndex
CREATE INDEX "LetterOfCredit_orderIds_idx" ON "LetterOfCredit" USING GIN ("orderIds");

-- CreateIndex
CREATE INDEX "LcPresentation_creditId_idx" ON "LcPresentation"("creditId");

-- CreateIndex
CREATE INDEX "LcPresentation_shipmentId_idx" ON "LcPresentation"("shipmentId");

-- AddForeignKey
ALTER TABLE "LetterOfCredit" ADD CONSTRAINT "LetterOfCredit_customerId_fkey" FOREIGN KEY ("customerId") REFERENCES "Customer"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "LcPresentation" ADD CONSTRAINT "LcPresentation_creditId_fkey" FOREIGN KEY ("creditId") REFERENCES "LetterOfCredit"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "LcPresentation" ADD CONSTRAINT "LcPresentation_shipmentId_fkey" FOREIGN KEY ("shipmentId") REFERENCES "Shipment"("id") ON DELETE RESTRICT ON UPDATE CASCADE;


-- ───────────── 手写部分 ─────────────

ALTER TABLE "LetterOfCredit" ADD CONSTRAINT "LetterOfCredit_check" CHECK (
  status IN ('DRAFT','ACTIVE','CLOSED','VOID') AND tenor IN ('SIGHT','USANCE') AND (tenor = 'SIGHT' OR "usanceDays" IS NOT NULL)
  AND amount > 0 AND "plusPercent" BETWEEN 0 AND 100 AND "minusPercent" BETWEEN 0 AND 100 AND "presentDays" > 0
  AND ("latestShipment" IS NULL OR "latestShipment" <= "expiresOn")
);
-- 同一个信用证号码只能有一张没作废的
CREATE UNIQUE INDEX "LetterOfCredit_live_no" ON "LetterOfCredit" (upper("lcNo")) WHERE status <> 'VOID';

ALTER TABLE "LcPresentation" ADD CONSTRAINT "LcPresentation_check" CHECK (
  status IN ('PRESENTED','ACCEPTED','PAID','REFUSED','VOID') AND amount > 0
  AND (status <> 'ACCEPTED' OR ("acceptedOn" IS NOT NULL AND "dueOn" IS NOT NULL))
  AND (status <> 'PAID' OR ("paidOn" IS NOT NULL AND "paidAmount" IS NOT NULL))
);
-- 一票货在一张信用证里同时只有一次有效的交单;被拒付或登记错了可以重新交
CREATE UNIQUE INDEX "LcPresentation_live" ON "LcPresentation" ("creditId", "shipmentId") WHERE status NOT IN ('REFUSED','VOID');

-- 审证通过以后,内容只能随着改证一起改
CREATE FUNCTION protect_letter_of_credit() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  workflow text[] := ARRAY['status','statusNote','version','updatedAt'];
  -- 关联的订单和自己写的备注不是信用证的内容
  own text[] := ARRAY['orderIds','remark'];
BEGIN
  IF TG_OP = 'DELETE' OR OLD.status = 'VOID' THEN
    RAISE EXCEPTION 'letter of credit is locked';
  END IF;
  IF NEW.status <> OLD.status AND (OLD.status || '>' || NEW.status) NOT IN ('DRAFT>ACTIVE','DRAFT>VOID','ACTIVE>CLOSED','ACTIVE>VOID','CLOSED>ACTIVE') THEN
    RAISE EXCEPTION 'letter of credit status % cannot become %', OLD.status, NEW.status;
  END IF;
  IF OLD.status <> 'DRAFT' AND to_jsonb(NEW) - workflow - own <> to_jsonb(OLD) - workflow - own
    AND NOT (OLD.status = 'ACTIVE' AND NEW.amendments = OLD.amendments + 1 AND NEW."customerId" = OLD."customerId" AND NEW."currencyCode" = OLD."currencyCode") THEN
    RAISE EXCEPTION 'letter of credit is locked';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER "LetterOfCredit_protect" BEFORE UPDATE OR DELETE ON "LetterOfCredit" FOR EACH ROW EXECUTE FUNCTION protect_letter_of_credit();

CREATE FUNCTION protect_lc_presentation() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  workflow text[] := ARRAY['status','acceptedOn','dueOn','paidOn','paidAmount','closedOn','note','version','updatedAt'];
BEGIN
  IF TG_OP = 'DELETE' OR OLD.status = 'VOID' OR to_jsonb(NEW) - workflow <> to_jsonb(OLD) - workflow THEN
    RAISE EXCEPTION 'presentation is locked';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER "LcPresentation_protect" BEFORE UPDATE OR DELETE ON "LcPresentation" FOR EACH ROW EXECUTE FUNCTION protect_lc_presentation();
