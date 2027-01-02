-- 暂停接单:写了原因的客户,新订单和加大金额的变更都要审批。空的表示正常
ALTER TABLE "Customer" ADD COLUMN "holdReason" TEXT NOT NULL DEFAULT '';
