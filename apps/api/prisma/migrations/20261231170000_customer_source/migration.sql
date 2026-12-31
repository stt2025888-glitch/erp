-- 客户从哪里来的、重要程度。都可以不填
ALTER TABLE "Customer" ADD COLUMN "source" TEXT, ADD COLUMN "level" TEXT;
