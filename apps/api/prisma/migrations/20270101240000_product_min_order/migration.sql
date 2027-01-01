-- 产品的起订量。报价和下单时低于它会提醒
ALTER TABLE "Product" ADD COLUMN "minOrder" DECIMAL(18,4);
