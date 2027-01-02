-- 安全库存

-- AlterTable
ALTER TABLE "Product" ADD COLUMN     "minStock" DECIMAL(18,6);


-- ───────────── 手写部分 ─────────────

ALTER TABLE "Product" ADD CONSTRAINT "Product_minStock_check" CHECK ("minStock" IS NULL OR "minStock" >= 0);
