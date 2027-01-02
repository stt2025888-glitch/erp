-- 生产排程:工作中心、生产日历、标准工时、生产单的排程设置和报工的实际工时

-- AlterTable
ALTER TABLE "ProductionReport" ADD COLUMN     "hours" DECIMAL(8,2);

-- CreateTable
CREATE TABLE "WorkCenter" (
    "id" UUID NOT NULL,
    "code" TEXT NOT NULL,
    "nameZh" TEXT NOT NULL,
    "nameEn" TEXT NOT NULL DEFAULT '',
    "dailyHours" DECIMAL(8,2) NOT NULL,
    "rest" TEXT NOT NULL DEFAULT 'SUN',
    "remark" TEXT NOT NULL DEFAULT '',
    "active" BOOLEAN NOT NULL DEFAULT true,
    "version" INTEGER NOT NULL DEFAULT 1,
    "createdById" UUID,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "WorkCenter_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "WorkCenterRate" (
    "workCenterId" UUID NOT NULL,
    "hourlyRate" DECIMAL(18,4) NOT NULL,
    "version" INTEGER NOT NULL DEFAULT 1,
    "updatedByName" TEXT NOT NULL,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "WorkCenterRate_pkey" PRIMARY KEY ("workCenterId")
);

-- CreateTable
CREATE TABLE "CalendarDay" (
    "id" UUID NOT NULL,
    "date" DATE NOT NULL,
    "kind" TEXT NOT NULL,
    "remark" TEXT NOT NULL DEFAULT '',
    "active" BOOLEAN NOT NULL DEFAULT true,
    "version" INTEGER NOT NULL DEFAULT 1,
    "createdById" UUID,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "CalendarDay_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ProductTime" (
    "productId" UUID NOT NULL,
    "operations" JSONB NOT NULL,
    "version" INTEGER NOT NULL DEFAULT 1,
    "updatedByName" TEXT NOT NULL,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "ProductTime_pkey" PRIMARY KEY ("productId")
);

-- CreateTable
CREATE TABLE "ProductionSchedule" (
    "orderId" UUID NOT NULL,
    "priority" INTEGER NOT NULL DEFAULT 0,
    "operations" JSONB NOT NULL DEFAULT '[]',
    "version" INTEGER NOT NULL DEFAULT 1,
    "updatedByName" TEXT NOT NULL,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "ProductionSchedule_pkey" PRIMARY KEY ("orderId")
);

-- CreateIndex
CREATE UNIQUE INDEX "WorkCenter_code_key" ON "WorkCenter"("code");

-- CreateIndex
CREATE INDEX "CalendarDay_date_idx" ON "CalendarDay"("date");

-- AddForeignKey
ALTER TABLE "WorkCenterRate" ADD CONSTRAINT "WorkCenterRate_workCenterId_fkey" FOREIGN KEY ("workCenterId") REFERENCES "WorkCenter"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ProductTime" ADD CONSTRAINT "ProductTime_productId_fkey" FOREIGN KEY ("productId") REFERENCES "Product"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ProductionSchedule" ADD CONSTRAINT "ProductionSchedule_orderId_fkey" FOREIGN KEY ("orderId") REFERENCES "ProductionOrder"("id") ON DELETE RESTRICT ON UPDATE CASCADE;


-- ───────────── 手写部分 ─────────────

CREATE UNIQUE INDEX "CalendarDay_active_day" ON "CalendarDay" ("date") WHERE active;
ALTER TABLE "CalendarDay" ADD CONSTRAINT "CalendarDay_kind" CHECK (kind IN ('REST', 'WORK'));
ALTER TABLE "WorkCenter" ADD CONSTRAINT "WorkCenter_hours" CHECK ("dailyHours" > 0 AND rest IN ('NONE', 'SUN', 'WEEKEND'));
ALTER TABLE "WorkCenterRate" ADD CONSTRAINT "WorkCenterRate_rate" CHECK ("hourlyRate" >= 0);
ALTER TABLE "ProductionSchedule" ADD CONSTRAINT "ProductionSchedule_priority" CHECK (priority BETWEEN -1 AND 1);
ALTER TABLE "ProductionReport" ADD CONSTRAINT "ProductionReport_hours" CHECK (hours > 0);
