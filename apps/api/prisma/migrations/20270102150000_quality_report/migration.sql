-- 给客户的英文处理报告。中文内容在 QualityCase 里,这里只放英文,一张反馈最多一份

-- CreateTable
CREATE TABLE "QualityReport" (
    "caseId" UUID NOT NULL,
    "title" TEXT NOT NULL DEFAULT '',
    "description" TEXT NOT NULL DEFAULT '',
    "containment" TEXT NOT NULL DEFAULT '',
    "rootCause" TEXT NOT NULL DEFAULT '',
    "corrective" TEXT NOT NULL DEFAULT '',
    "preventive" TEXT NOT NULL DEFAULT '',
    "basis" JSONB NOT NULL,
    "version" INTEGER NOT NULL DEFAULT 1,
    "updatedByName" TEXT NOT NULL,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "QualityReport_pkey" PRIMARY KEY ("caseId")
);

-- AddForeignKey
ALTER TABLE "QualityReport" ADD CONSTRAINT "QualityReport_caseId_fkey" FOREIGN KEY ("caseId") REFERENCES "QualityCase"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- ───────────── 手写部分 ─────────────

CREATE TRIGGER "QualityReport_no_delete" BEFORE DELETE ON "QualityReport"
  FOR EACH ROW EXECUTE FUNCTION forbid_change();
CREATE TRIGGER "QualityReport_no_truncate" BEFORE TRUNCATE ON "QualityReport"
  FOR EACH STATEMENT EXECUTE FUNCTION forbid_change();
