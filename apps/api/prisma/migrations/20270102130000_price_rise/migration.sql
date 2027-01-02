-- 采购单价比上次贵太多要审批

-- AlterTable
ALTER TABLE "PurchaseSetting" ADD COLUMN     "priceRiseLimit" DECIMAL(5,2);

