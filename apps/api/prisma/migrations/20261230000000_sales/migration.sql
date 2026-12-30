-- CreateTable
CREATE TABLE "SalesDocument" (
    "id" UUID NOT NULL,
    "kind" TEXT NOT NULL,
    "code" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'DRAFT',
    "revision" INTEGER NOT NULL DEFAULT 1,
    "date" DATE NOT NULL,
    "customerId" UUID NOT NULL,
    "customerCode" TEXT NOT NULL,
    "customerName" TEXT NOT NULL,
    "customerCountry" TEXT NOT NULL,
    "ownerName" TEXT NOT NULL,
    "contactName" TEXT NOT NULL DEFAULT '',
    "shipTo" TEXT NOT NULL DEFAULT '',
    "customerRef" TEXT NOT NULL DEFAULT '',
    "currencyCode" TEXT NOT NULL,
    "currencyDecimals" INTEGER NOT NULL,
    "baseCurrencyCode" TEXT NOT NULL,
    "rate" DECIMAL(18,8),
    "rateDate" DATE,
    "tradeTerm" TEXT,
    "loadingPortId" UUID,
    "loadingPort" TEXT NOT NULL DEFAULT '',
    "destinationPortId" UUID,
    "destinationPort" TEXT NOT NULL DEFAULT '',
    "paymentTermId" UUID,
    "paymentTerm" JSONB,
    "bankAccountId" UUID,
    "bank" JSONB,
    "seller" JSONB NOT NULL,
    "validUntil" DATE,
    "deliveryDate" DATE,
    "leadTime" TEXT NOT NULL DEFAULT '',
    "tolerancePercent" DECIMAL(5,2) NOT NULL DEFAULT 0,
    "charges" JSONB NOT NULL DEFAULT '[]',
    "goodsAmount" DECIMAL(18,4) NOT NULL,
    "discount" DECIMAL(18,4) NOT NULL DEFAULT 0,
    "total" DECIMAL(18,4) NOT NULL,
    "baseTotal" DECIMAL(18,4),
    "remark" TEXT NOT NULL DEFAULT '',
    "internalNote" TEXT NOT NULL DEFAULT '',
    "sourceId" UUID,
    "approvalReasons" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "statusNote" TEXT NOT NULL DEFAULT '',
    "version" INTEGER NOT NULL DEFAULT 1,
    "createdById" UUID,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "SalesDocument_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "SalesLine" (
    "id" UUID NOT NULL,
    "documentId" UUID NOT NULL,
    "position" INTEGER NOT NULL,
    "productId" UUID NOT NULL,
    "productCode" TEXT NOT NULL,
    "nameZh" TEXT NOT NULL,
    "nameEn" TEXT NOT NULL DEFAULT '',
    "spec" TEXT NOT NULL DEFAULT '',
    "specEn" TEXT NOT NULL DEFAULT '',
    "hsCode" TEXT NOT NULL DEFAULT '',
    "unitCode" TEXT NOT NULL,
    "quantity" DECIMAL(18,4) NOT NULL,
    "unitPrice" DECIMAL(18,6) NOT NULL,
    "amount" DECIMAL(18,4) NOT NULL,
    "unitCost" DECIMAL(18,6),
    "remark" TEXT NOT NULL DEFAULT '',
    "sourceLineId" UUID,

    CONSTRAINT "SalesLine_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "SalesChange" (
    "id" UUID NOT NULL,
    "documentId" UUID NOT NULL,
    "status" TEXT NOT NULL,
    "revision" INTEGER,
    "reason" TEXT NOT NULL,
    "content" JSONB NOT NULL,
    "before" JSONB,
    "approvalReasons" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "note" TEXT NOT NULL DEFAULT '',
    "createdById" UUID NOT NULL,
    "createdByName" TEXT NOT NULL,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "decidedByName" TEXT NOT NULL DEFAULT '',
    "decidedAt" TIMESTAMPTZ(3),

    CONSTRAINT "SalesChange_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ProductCost" (
    "productId" UUID NOT NULL,
    "baseCurrencyCode" TEXT NOT NULL,
    "cost" DECIMAL(18,6),
    "version" INTEGER NOT NULL DEFAULT 1,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "ProductCost_pkey" PRIMARY KEY ("productId")
);

-- CreateTable
CREATE TABLE "SalesSetting" (
    "id" INTEGER NOT NULL DEFAULT 1,
    "minMarginPercent" DECIMAL(5,2),
    "version" INTEGER NOT NULL DEFAULT 1,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "SalesSetting_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "SalesDocument_code_key" ON "SalesDocument"("code");

-- CreateIndex
CREATE INDEX "SalesDocument_kind_date_idx" ON "SalesDocument"("kind", "date");

-- CreateIndex
CREATE INDEX "SalesDocument_customerId_idx" ON "SalesDocument"("customerId");

-- CreateIndex
CREATE INDEX "SalesDocument_sourceId_idx" ON "SalesDocument"("sourceId");

-- CreateIndex
CREATE INDEX "SalesLine_documentId_idx" ON "SalesLine"("documentId");

-- CreateIndex
CREATE INDEX "SalesLine_productId_idx" ON "SalesLine"("productId");

-- CreateIndex
CREATE INDEX "SalesChange_documentId_idx" ON "SalesChange"("documentId");

-- AddForeignKey
ALTER TABLE "SalesDocument" ADD CONSTRAINT "SalesDocument_customerId_fkey" FOREIGN KEY ("customerId") REFERENCES "Customer"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "SalesDocument" ADD CONSTRAINT "SalesDocument_currencyCode_fkey" FOREIGN KEY ("currencyCode") REFERENCES "Currency"("code") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "SalesDocument" ADD CONSTRAINT "SalesDocument_sourceId_fkey" FOREIGN KEY ("sourceId") REFERENCES "SalesDocument"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "SalesLine" ADD CONSTRAINT "SalesLine_documentId_fkey" FOREIGN KEY ("documentId") REFERENCES "SalesDocument"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "SalesLine" ADD CONSTRAINT "SalesLine_productId_fkey" FOREIGN KEY ("productId") REFERENCES "Product"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "SalesLine" ADD CONSTRAINT "SalesLine_unitCode_fkey" FOREIGN KEY ("unitCode") REFERENCES "Unit"("code") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "SalesChange" ADD CONSTRAINT "SalesChange_documentId_fkey" FOREIGN KEY ("documentId") REFERENCES "SalesDocument"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ProductCost" ADD CONSTRAINT "ProductCost_productId_fkey" FOREIGN KEY ("productId") REFERENCES "Product"("id") ON DELETE RESTRICT ON UPDATE CASCADE;



-- ───────────── 数据库层面的保护 ─────────────

ALTER TABLE "SalesDocument" ADD CONSTRAINT "SalesDocument_kind" CHECK (kind IN ('QUOTATION','ORDER'));
ALTER TABLE "SalesDocument" ADD CONSTRAINT "SalesDocument_status" CHECK (
  status IN ('DRAFT','PENDING','EFFECTIVE','DONE','VOID') AND (status <> 'DONE' OR kind = 'ORDER')
);
ALTER TABLE "SalesDocument" ADD CONSTRAINT "SalesDocument_amounts" CHECK (
  "goodsAmount" >= 0 AND discount >= 0 AND discount <= "goodsAmount" AND total >= 0 AND "baseTotal" >= 0
);
-- 只有草稿和作废的草稿可以没有汇率
ALTER TABLE "SalesDocument" ADD CONSTRAINT "SalesDocument_rate" CHECK (
  rate > 0 AND (rate IS NULL) = ("baseTotal" IS NULL) AND (rate IS NOT NULL OR status IN ('DRAFT','VOID'))
);
ALTER TABLE "SalesDocument" ADD CONSTRAINT "SalesDocument_tolerance" CHECK ("tolerancePercent" BETWEEN 0 AND 100);
ALTER TABLE "SalesLine" ADD CONSTRAINT "SalesLine_amounts" CHECK (quantity > 0 AND "unitPrice" >= 0 AND amount >= 0 AND "unitCost" >= 0);
ALTER TABLE "SalesChange" ADD CONSTRAINT "SalesChange_status" CHECK (status IN ('PENDING','APPLIED','REJECTED','WITHDRAWN'));
ALTER TABLE "SalesChange" ADD CONSTRAINT "SalesChange_applied" CHECK (
  (status = 'APPLIED') = (revision IS NOT NULL) AND (status = 'APPLIED') = (before IS NOT NULL)
);
ALTER TABLE "ProductCost" ADD CONSTRAINT "ProductCost_cost" CHECK (cost >= 0);
ALTER TABLE "SalesSetting" ADD CONSTRAINT "SalesSetting_single_row" CHECK (id = 1);
ALTER TABLE "SalesSetting" ADD CONSTRAINT "SalesSetting_margin" CHECK ("minMarginPercent" >= 0 AND "minMarginPercent" < 100);

-- 每张单据最多一个等待审批的变更;每一版只有一条变更记录
CREATE UNIQUE INDEX "SalesChange_one_pending" ON "SalesChange" ("documentId") WHERE status = 'PENDING';
CREATE UNIQUE INDEX "SalesChange_revision" ON "SalesChange" ("documentId", revision) WHERE revision IS NOT NULL;

-- 不能删除;状态只能按规定的方向走;不是草稿后内容不能改,
-- 除非程序正在执行变更(事务里把 erp.sales_change 设成这张单据的 id)
CREATE FUNCTION protect_sales_document() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  workflow text[] := ARRAY['status','statusNote','approvalReasons','version','updatedAt'];
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'sales document cannot be deleted';
  END IF;
  IF NEW.kind <> OLD.kind OR NEW.code <> OLD.code OR NEW."sourceId" IS DISTINCT FROM OLD."sourceId" THEN
    RAISE EXCEPTION 'sales document identity is fixed';
  END IF;
  IF NEW.status <> OLD.status AND (OLD.status || '>' || NEW.status) NOT IN (
    'DRAFT>PENDING','DRAFT>EFFECTIVE','DRAFT>VOID','PENDING>DRAFT','PENDING>EFFECTIVE',
    'EFFECTIVE>DONE','EFFECTIVE>VOID','DONE>EFFECTIVE'
  ) THEN
    RAISE EXCEPTION 'sales document status % cannot become %', OLD.status, NEW.status;
  END IF;
  IF OLD.status <> 'DRAFT' AND to_jsonb(NEW) - workflow <> to_jsonb(OLD) - workflow THEN
    IF OLD.status <> 'EFFECTIVE' OR current_setting('erp.sales_change', true) IS DISTINCT FROM OLD.id::text
      OR NEW.revision <> OLD.revision + 1 OR NEW."customerId" <> OLD."customerId"
      OR NEW."currencyCode" <> OLD."currencyCode" OR NEW.date <> OLD.date OR NEW.rate <> OLD.rate THEN
      RAISE EXCEPTION 'sales document is locked';
    END IF;
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER "SalesDocument_protect" BEFORE UPDATE OR DELETE ON "SalesDocument"
  FOR EACH ROW EXECUTE FUNCTION protect_sales_document();

CREATE FUNCTION protect_sales_line() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  document_id uuid := CASE WHEN TG_OP = 'DELETE' THEN OLD."documentId" ELSE NEW."documentId" END;
  document_status text;
BEGIN
  IF TG_OP = 'UPDATE' AND NEW."documentId" <> OLD."documentId" THEN
    RAISE EXCEPTION 'sales line cannot move';
  END IF;
  SELECT status INTO document_status FROM "SalesDocument" WHERE id = document_id;
  IF document_status <> 'DRAFT' AND NOT (
    document_status = 'EFFECTIVE' AND current_setting('erp.sales_change', true) IS NOT DISTINCT FROM document_id::text
  ) THEN
    RAISE EXCEPTION 'sales document is locked';
  END IF;
  RETURN CASE WHEN TG_OP = 'DELETE' THEN OLD ELSE NEW END;
END $$;
CREATE TRIGGER "SalesLine_protect" BEFORE INSERT OR UPDATE OR DELETE ON "SalesLine"
  FOR EACH ROW EXECUTE FUNCTION protect_sales_line();

-- 变更处理完就不能再动,内容和原因从头到尾都不能改
CREATE FUNCTION protect_sales_change() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' OR OLD.status <> 'PENDING' OR NEW.content <> OLD.content
    OR NEW.reason <> OLD.reason OR NEW."documentId" <> OLD."documentId" THEN
    RAISE EXCEPTION 'sales change is locked';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER "SalesChange_protect" BEFORE UPDATE OR DELETE ON "SalesChange"
  FOR EACH ROW EXECUTE FUNCTION protect_sales_change();

INSERT INTO "SalesSetting" (id, "updatedAt") VALUES (1, now());

-- ───────────── 新权限(只加不减,并留下操作记录) ─────────────

WITH grants (code, added) AS (
  VALUES
    ('SALES', ARRAY['quotation.view','quotation.edit','order.view','order.edit']),
    ('FINANCE', ARRAY['quotation.view','order.view','sales.margin']),
    ('SHIPPING', ARRAY['order.view'])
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
