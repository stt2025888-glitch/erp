-- 整改事项:方案里要落实的每件事,谁做、哪天前做好。作废的留着,不删除

-- CreateTable
CREATE TABLE "QualityTask" (
    "id" UUID NOT NULL,
    "caseId" UUID NOT NULL,
    "title" TEXT NOT NULL,
    "assigneeId" UUID NOT NULL,
    "dueDate" DATE NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'TODO',
    "doneDate" DATE,
    "doneByName" TEXT NOT NULL DEFAULT '',
    "version" INTEGER NOT NULL DEFAULT 1,
    "createdById" UUID NOT NULL,
    "createdByName" TEXT NOT NULL,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "QualityTask_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "QualityTask_caseId_idx" ON "QualityTask"("caseId");

-- CreateIndex
CREATE INDEX "QualityTask_assigneeId_status_dueDate_idx" ON "QualityTask"("assigneeId", "status", "dueDate");

-- AddForeignKey
ALTER TABLE "QualityTask" ADD CONSTRAINT "QualityTask_caseId_fkey" FOREIGN KEY ("caseId") REFERENCES "QualityCase"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "QualityTask" ADD CONSTRAINT "QualityTask_assigneeId_fkey" FOREIGN KEY ("assigneeId") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- ───────────── 手写部分 ─────────────

ALTER TABLE "QualityTask" ADD CONSTRAINT "QualityTask_values"
  CHECK (status IN ('TODO', 'DONE', 'VOID') AND (status <> 'DONE' OR "doneDate" IS NOT NULL));
CREATE TRIGGER "QualityTask_no_delete" BEFORE DELETE ON "QualityTask"
  FOR EACH ROW EXECUTE FUNCTION forbid_change();
CREATE TRIGGER "QualityTask_no_truncate" BEFORE TRUNCATE ON "QualityTask"
  FOR EACH STATEMENT EXECUTE FUNCTION forbid_change();
