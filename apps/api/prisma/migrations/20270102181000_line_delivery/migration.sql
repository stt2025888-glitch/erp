-- 分批交货:订单明细可以有自己的交期,空的表示按整张订单的交期
ALTER TABLE "SalesLine" ADD COLUMN "deliveryDate" DATE;
