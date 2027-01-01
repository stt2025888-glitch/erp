-- 客户有过期欠款时新订单要不要审批。默认不检查,和以前一样
ALTER TABLE "SalesSetting" ADD COLUMN "overdueDays" INTEGER;
ALTER TABLE "SalesSetting" ADD CONSTRAINT "SalesSetting_overdueDays" CHECK ("overdueDays" >= 0);
