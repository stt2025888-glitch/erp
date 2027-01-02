-- 计件工资:单价和工资单

-- CreateTable
CREATE TABLE "PieceRate" (
    "id" UUID NOT NULL,
    "productId" UUID,
    "operation" TEXT NOT NULL,
    "unitRate" DECIMAL(18,4),
    "version" INTEGER NOT NULL DEFAULT 1,
    "updatedByName" TEXT NOT NULL,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "PieceRate_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "WageSheet" (
    "id" UUID NOT NULL,
    "code" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'DRAFT',
    "from" DATE NOT NULL,
    "to" DATE NOT NULL,
    "remark" TEXT NOT NULL DEFAULT '',
    "currencyCode" TEXT NOT NULL,
    "total" DECIMAL(18,4),
    "workers" INTEGER,
    "bankEntryId" UUID,
    "version" INTEGER NOT NULL DEFAULT 1,
    "createdById" UUID,
    "createdByName" TEXT NOT NULL,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL,
    "confirmedByName" TEXT NOT NULL DEFAULT '',
    "confirmedAt" TIMESTAMPTZ(3),
    "voidReason" TEXT NOT NULL DEFAULT '',
    "voidedByName" TEXT NOT NULL DEFAULT '',
    "voidedAt" TIMESTAMPTZ(3),

    CONSTRAINT "WageSheet_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "WageLine" (
    "id" BIGSERIAL NOT NULL,
    "sheetId" UUID NOT NULL,
    "reportId" UUID NOT NULL,
    "worker" TEXT NOT NULL,
    "date" DATE NOT NULL,
    "orderCode" TEXT NOT NULL,
    "productCode" TEXT NOT NULL,
    "nameZh" TEXT NOT NULL,
    "nameEn" TEXT NOT NULL DEFAULT '',
    "operation" TEXT NOT NULL,
    "quantity" DECIMAL(18,4) NOT NULL,
    "unitCode" TEXT NOT NULL,
    "unitRate" DECIMAL(18,4) NOT NULL,
    "amount" DECIMAL(28,8) NOT NULL,
    "active" BOOLEAN NOT NULL DEFAULT true,

    CONSTRAINT "WageLine_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "WageAdjustment" (
    "id" BIGSERIAL NOT NULL,
    "sheetId" UUID NOT NULL,
    "position" INTEGER NOT NULL,
    "worker" TEXT NOT NULL,
    "amount" DECIMAL(18,4) NOT NULL,
    "reason" TEXT NOT NULL,

    CONSTRAINT "WageAdjustment_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "WageSheet_code_key" ON "WageSheet"("code");

-- CreateIndex
CREATE UNIQUE INDEX "WageSheet_bankEntryId_key" ON "WageSheet"("bankEntryId");

-- CreateIndex
CREATE INDEX "WageSheet_to_idx" ON "WageSheet"("to");

-- CreateIndex
CREATE INDEX "WageLine_sheetId_idx" ON "WageLine"("sheetId");

-- CreateIndex
CREATE INDEX "WageAdjustment_sheetId_idx" ON "WageAdjustment"("sheetId");

-- AddForeignKey
ALTER TABLE "PieceRate" ADD CONSTRAINT "PieceRate_productId_fkey" FOREIGN KEY ("productId") REFERENCES "Product"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "WageSheet" ADD CONSTRAINT "WageSheet_bankEntryId_fkey" FOREIGN KEY ("bankEntryId") REFERENCES "BankEntry"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "WageLine" ADD CONSTRAINT "WageLine_sheetId_fkey" FOREIGN KEY ("sheetId") REFERENCES "WageSheet"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "WageLine" ADD CONSTRAINT "WageLine_reportId_fkey" FOREIGN KEY ("reportId") REFERENCES "ProductionReport"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "WageAdjustment" ADD CONSTRAINT "WageAdjustment_sheetId_fkey" FOREIGN KEY ("sheetId") REFERENCES "WageSheet"("id") ON DELETE RESTRICT ON UPDATE CASCADE;


-- ───────────── 手写部分 ─────────────

-- 一道工序一个单价:产品自己的,和所有产品通用的
CREATE UNIQUE INDEX "PieceRate_product_operation" ON "PieceRate"("productId", operation) WHERE "productId" IS NOT NULL;
CREATE UNIQUE INDEX "PieceRate_common_operation" ON "PieceRate"(operation) WHERE "productId" IS NULL;
ALTER TABLE "PieceRate" ADD CONSTRAINT "PieceRate_check" CHECK ("unitRate" IS NULL OR "unitRate" >= 0);
-- 同一笔报工只能算一次工资
CREATE UNIQUE INDEX "WageLine_report_once" ON "WageLine"("reportId") WHERE active;
ALTER TABLE "WageSheet" ADD CONSTRAINT "WageSheet_check" CHECK (
  status IN ('DRAFT','CONFIRMED','VOID') AND "to" >= "from" AND (status <> 'CONFIRMED' OR total IS NOT NULL)
);

-- 确认以后内容不能改,只能登记付款或写原因作废
CREATE FUNCTION protect_wage_sheet() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  marks text[] := ARRAY['status','version','updatedAt','bankEntryId','voidReason','voidedByName','voidedAt'];
BEGIN
  IF TG_OP = 'DELETE' OR OLD.status = 'VOID' THEN
    RAISE EXCEPTION 'record is locked';
  END IF;
  IF OLD.status = 'CONFIRMED' AND (NEW.status = 'DRAFT' OR to_jsonb(NEW) - marks <> to_jsonb(OLD) - marks) THEN
    RAISE EXCEPTION 'record is locked';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER "WageSheet_protect" BEFORE UPDATE OR DELETE ON "WageSheet" FOR EACH ROW EXECUTE FUNCTION protect_wage_sheet();

CREATE FUNCTION protect_wage_line() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' OR NOT OLD.active OR NEW.active OR to_jsonb(NEW) - 'active' <> to_jsonb(OLD) - 'active' THEN
    RAISE EXCEPTION 'record is locked';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER "WageLine_protect" BEFORE UPDATE OR DELETE ON "WageLine" FOR EACH ROW EXECUTE FUNCTION protect_wage_line();

-- 草稿时整份换掉,改了什么在操作记录里
CREATE FUNCTION protect_wage_adjustment() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF (SELECT status FROM "WageSheet" WHERE id = COALESCE(NEW."sheetId", OLD."sheetId")) <> 'DRAFT' THEN
    RAISE EXCEPTION 'record is locked';
  END IF;
  RETURN COALESCE(NEW, OLD);
END $$;
CREATE TRIGGER "WageAdjustment_protect" BEFORE INSERT OR UPDATE OR DELETE ON "WageAdjustment" FOR EACH ROW EXECUTE FUNCTION protect_wage_adjustment();

-- ───────────── 新权限(只加不减,并留下操作记录) ─────────────

WITH grants (code, added) AS (
  VALUES ('FINANCE', ARRAY['wage.view','wage.edit'])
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
