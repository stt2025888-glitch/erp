-- 外箱的长、宽、高(厘米),用来算装柜。空着的照旧按体积估算
ALTER TABLE "Product" ADD COLUMN "cartonLength" DECIMAL(8,2),
ADD COLUMN "cartonWidth" DECIMAL(8,2),
ADD COLUMN "cartonHeight" DECIMAL(8,2);
ALTER TABLE "Product" ADD CONSTRAINT "Product_carton_size" CHECK ("cartonLength" > 0 AND "cartonWidth" > 0 AND "cartonHeight" > 0);
