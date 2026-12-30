-- 客户质量反馈:问题类型、反馈单、跟进记录、照片。只加新表,不改已有的表和资料
-- CreateTable
CREATE TABLE "DefectType" (
    "id" UUID NOT NULL,
    "code" TEXT NOT NULL,
    "nameZh" TEXT NOT NULL,
    "nameEn" TEXT NOT NULL,
    "remark" TEXT NOT NULL DEFAULT '',
    "active" BOOLEAN NOT NULL DEFAULT true,
    "version" INTEGER NOT NULL DEFAULT 1,
    "createdById" UUID,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "DefectType_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "QualityCase" (
    "id" UUID NOT NULL,
    "code" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'OPEN',
    "date" DATE NOT NULL,
    "customerId" UUID NOT NULL,
    "customerCode" TEXT NOT NULL,
    "customerName" TEXT NOT NULL,
    "customerCountry" TEXT NOT NULL,
    "contactName" TEXT NOT NULL DEFAULT '',
    "orderId" UUID,
    "orderCode" TEXT NOT NULL DEFAULT '',
    "productId" UUID,
    "productCode" TEXT NOT NULL DEFAULT '',
    "productNameZh" TEXT NOT NULL DEFAULT '',
    "productNameEn" TEXT NOT NULL DEFAULT '',
    "productSpec" TEXT NOT NULL DEFAULT '',
    "batchNo" TEXT NOT NULL DEFAULT '',
    "quantity" DECIMAL(18,4),
    "unitCode" TEXT NOT NULL DEFAULT '',
    "defectTypeId" UUID NOT NULL,
    "defectTypeZh" TEXT NOT NULL,
    "defectTypeEn" TEXT NOT NULL,
    "severity" TEXT NOT NULL,
    "title" TEXT NOT NULL,
    "description" TEXT NOT NULL,
    "customerRequest" TEXT NOT NULL DEFAULT '',
    "sourceText" TEXT NOT NULL DEFAULT '',
    "assigneeId" UUID,
    "dueDate" DATE,
    "containment" TEXT NOT NULL DEFAULT '',
    "rootCause" TEXT NOT NULL DEFAULT '',
    "causeType" TEXT,
    "corrective" TEXT NOT NULL DEFAULT '',
    "preventive" TEXT NOT NULL DEFAULT '',
    "customerReply" TEXT NOT NULL DEFAULT '',
    "submittedAt" TIMESTAMPTZ(3),
    "closedAt" TIMESTAMPTZ(3),
    "statusNote" TEXT NOT NULL DEFAULT '',
    "version" INTEGER NOT NULL DEFAULT 1,
    "createdById" UUID NOT NULL,
    "createdByName" TEXT NOT NULL,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "QualityCase_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "QualityNote" (
    "id" UUID NOT NULL,
    "caseId" UUID NOT NULL,
    "action" TEXT NOT NULL DEFAULT 'NOTE',
    "text" TEXT NOT NULL DEFAULT '',
    "createdById" UUID NOT NULL,
    "createdByName" TEXT NOT NULL,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "QualityNote_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "QualityFile" (
    "id" UUID NOT NULL,
    "caseId" UUID NOT NULL,
    "stage" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "mime" TEXT NOT NULL,
    "size" INTEGER NOT NULL,
    "content" BYTEA NOT NULL,
    "createdById" UUID NOT NULL,
    "createdByName" TEXT NOT NULL,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "removedAt" TIMESTAMPTZ(3),
    "removedByName" TEXT NOT NULL DEFAULT '',

    CONSTRAINT "QualityFile_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "DefectType_code_key" ON "DefectType"("code");

-- CreateIndex
CREATE UNIQUE INDEX "QualityCase_code_key" ON "QualityCase"("code");

-- CreateIndex
CREATE INDEX "QualityCase_date_idx" ON "QualityCase"("date");

-- CreateIndex
CREATE INDEX "QualityCase_customerId_idx" ON "QualityCase"("customerId");

-- CreateIndex
CREATE INDEX "QualityCase_orderId_idx" ON "QualityCase"("orderId");

-- CreateIndex
CREATE INDEX "QualityCase_productId_idx" ON "QualityCase"("productId");

-- CreateIndex
CREATE INDEX "QualityCase_assigneeId_status_idx" ON "QualityCase"("assigneeId", "status");

-- CreateIndex
CREATE INDEX "QualityNote_caseId_createdAt_idx" ON "QualityNote"("caseId", "createdAt");

-- CreateIndex
CREATE INDEX "QualityFile_caseId_createdAt_idx" ON "QualityFile"("caseId", "createdAt");

-- AddForeignKey
ALTER TABLE "QualityCase" ADD CONSTRAINT "QualityCase_customerId_fkey" FOREIGN KEY ("customerId") REFERENCES "Customer"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "QualityCase" ADD CONSTRAINT "QualityCase_orderId_fkey" FOREIGN KEY ("orderId") REFERENCES "SalesDocument"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "QualityCase" ADD CONSTRAINT "QualityCase_productId_fkey" FOREIGN KEY ("productId") REFERENCES "Product"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "QualityCase" ADD CONSTRAINT "QualityCase_defectTypeId_fkey" FOREIGN KEY ("defectTypeId") REFERENCES "DefectType"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "QualityCase" ADD CONSTRAINT "QualityCase_assigneeId_fkey" FOREIGN KEY ("assigneeId") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "QualityNote" ADD CONSTRAINT "QualityNote_caseId_fkey" FOREIGN KEY ("caseId") REFERENCES "QualityCase"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "QualityFile" ADD CONSTRAINT "QualityFile_caseId_fkey" FOREIGN KEY ("caseId") REFERENCES "QualityCase"("id") ON DELETE RESTRICT ON UPDATE CASCADE;


-- ───────────── 手写部分 ─────────────

ALTER TABLE "QualityCase"
  ADD CONSTRAINT "QualityCase_status" CHECK (status IN ('OPEN', 'PROCESSING', 'REVIEW', 'CLOSED', 'VOID')),
  ADD CONSTRAINT "QualityCase_severity" CHECK (severity IN ('CRITICAL', 'MAJOR', 'MINOR')),
  ADD CONSTRAINT "QualityCase_quantity" CHECK (quantity > 0),
  -- 指派后才能处理;等确认和结案的一定有原因和解决方案
  ADD CONSTRAINT "QualityCase_assigned" CHECK (status IN ('OPEN', 'VOID') OR "assigneeId" IS NOT NULL),
  ADD CONSTRAINT "QualityCase_solved" CHECK (
    status NOT IN ('REVIEW', 'CLOSED') OR ("rootCause" <> '' AND corrective <> '' AND "causeType" IS NOT NULL)
  );

-- 不能删除。作废后什么都不能改;结案后内容锁住,只能重新打开
CREATE FUNCTION protect_quality_case() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  flow text[] := ARRAY['status', 'statusNote', 'closedAt', 'submittedAt', 'version', 'updatedAt'];
BEGIN
  IF TG_OP = 'DELETE' OR OLD.status = 'VOID' THEN
    RAISE EXCEPTION 'quality case is locked';
  END IF;
  IF OLD.status = 'CLOSED' AND (NEW.status <> 'PROCESSING' OR to_jsonb(NEW) - flow <> to_jsonb(OLD) - flow) THEN
    RAISE EXCEPTION 'quality case is locked';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER "QualityCase_protect" BEFORE UPDATE OR DELETE ON "QualityCase"
  FOR EACH ROW EXECUTE FUNCTION protect_quality_case();

-- 跟进记录只能新增
CREATE TRIGGER "QualityNote_append_only" BEFORE UPDATE OR DELETE ON "QualityNote"
  FOR EACH ROW EXECUTE FUNCTION forbid_change();
CREATE TRIGGER "QualityNote_no_truncate" BEFORE TRUNCATE ON "QualityNote"
  FOR EACH STATEMENT EXECUTE FUNCTION forbid_change();

-- 文件不能换内容,也不能删除,只能标记为移除
CREATE FUNCTION protect_quality_file() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' OR OLD."removedAt" IS NOT NULL
    OR (NEW.id, NEW."caseId", NEW.stage, NEW.name, NEW.mime, NEW.size, NEW.content, NEW."createdById", NEW."createdAt")
      IS DISTINCT FROM
       (OLD.id, OLD."caseId", OLD.stage, OLD.name, OLD.mime, OLD.size, OLD.content, OLD."createdById", OLD."createdAt") THEN
    RAISE EXCEPTION 'quality file is locked';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER "QualityFile_protect" BEFORE UPDATE OR DELETE ON "QualityFile"
  FOR EACH ROW EXECUTE FUNCTION protect_quality_file();

-- 常见的问题类型,之后可以在“基础设置”里改
INSERT INTO "DefectType" (id, code, "nameZh", "nameEn", "updatedAt") VALUES
  (gen_random_uuid(), 'APPEARANCE', '外观', 'Appearance', now()),
  (gen_random_uuid(), 'DIMENSION', '尺寸', 'Dimension', now()),
  (gen_random_uuid(), 'FUNCTION', '功能和性能', 'Function', now()),
  (gen_random_uuid(), 'MATERIAL', '材质', 'Material', now()),
  (gen_random_uuid(), 'PACKING', '包装和标签', 'Packing and labels', now()),
  (gen_random_uuid(), 'SHORTAGE', '数量短缺或发错货', 'Shortage or wrong goods', now()),
  (gen_random_uuid(), 'DAMAGE', '运输损坏', 'Transport damage', now()),
  (gen_random_uuid(), 'OTHER', '其他', 'Other', now());

-- ───────────── 新角色和新权限(只加不减,并留下操作记录) ─────────────

WITH added AS (
  INSERT INTO "Role" (id, code, "nameZh", "nameEn", description, permissions, "updatedAt") VALUES
    (gen_random_uuid(), 'ENGINEER', '技术工程', 'Engineering', '处理客户质量反馈，写原因和解决方案，看产品和物料清单',
     ARRAY['quality.view','quality.solve','quality.viewAll','product.view','bom.view'], now())
  ON CONFLICT (code) DO NOTHING
  RETURNING id, code, permissions
)
INSERT INTO "AuditLog" ("userName", entity, "entityId", label, action, changes)
SELECT '系统升级', 'roles', id::text, code, 'CREATE',
  jsonb_build_object('permissions', jsonb_build_array('[]'::jsonb, to_jsonb(permissions)))
FROM added;

WITH grants (code, added) AS (
  VALUES ('SALES', ARRAY['quality.view','quality.edit'])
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
