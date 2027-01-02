-- 客户回复最后一次写好的时间。方案后来重新提交过,就提醒业务核对回复。以前的没有记,不提醒
-- AlterTable
ALTER TABLE "QualityCase" ADD COLUMN "repliedAt" TIMESTAMPTZ(3);
