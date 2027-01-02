-- 跟单事项:一张订单要做的事和日期,例如确认唛头、验货、订舱。作废的留着,不删除
CREATE TABLE "OrderTask" (
    "id" UUID NOT NULL,
    "documentId" UUID NOT NULL,
    "title" TEXT NOT NULL,
    "dueDate" DATE NOT NULL,
    "note" TEXT NOT NULL DEFAULT '',
    "status" TEXT NOT NULL DEFAULT 'TODO',
    "doneDate" DATE,
    "doneByName" TEXT NOT NULL DEFAULT '',
    "version" INTEGER NOT NULL DEFAULT 1,
    "createdById" UUID NOT NULL,
    "createdByName" TEXT NOT NULL,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "OrderTask_pkey" PRIMARY KEY ("id")
);
CREATE INDEX "OrderTask_documentId_idx" ON "OrderTask"("documentId");
CREATE INDEX "OrderTask_status_dueDate_idx" ON "OrderTask"("status", "dueDate");
ALTER TABLE "OrderTask" ADD CONSTRAINT "OrderTask_documentId_fkey" FOREIGN KEY ("documentId") REFERENCES "SalesDocument"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "OrderTask" ADD CONSTRAINT "OrderTask_values" CHECK (status IN ('TODO', 'DONE', 'VOID') AND (status <> 'DONE' OR "doneDate" IS NOT NULL));
