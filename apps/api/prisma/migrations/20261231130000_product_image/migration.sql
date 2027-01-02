-- 产品图片。换图是加一条新的,旧的留着,因为以前的报价和订单还在用
CREATE TABLE "ProductImage" (
    "id" UUID NOT NULL,
    "productId" UUID NOT NULL,
    "name" TEXT NOT NULL,
    "mime" TEXT NOT NULL,
    "size" INTEGER NOT NULL,
    "content" BYTEA NOT NULL,
    "createdById" UUID NOT NULL,
    "createdByName" TEXT NOT NULL,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ProductImage_pkey" PRIMARY KEY ("id")
);
CREATE INDEX "ProductImage_productId_idx" ON "ProductImage"("productId");
ALTER TABLE "ProductImage" ADD CONSTRAINT "ProductImage_productId_fkey" FOREIGN KEY ("productId") REFERENCES "Product"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- 产品现在用的图片
ALTER TABLE "Product" ADD COLUMN "imageId" UUID;
ALTER TABLE "Product" ADD CONSTRAINT "Product_imageId_fkey" FOREIGN KEY ("imageId") REFERENCES "ProductImage"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- 单据明细:选产品当时用的图片
ALTER TABLE "SalesLine" ADD COLUMN "imageId" UUID;
ALTER TABLE "SalesLine" ADD CONSTRAINT "SalesLine_imageId_fkey" FOREIGN KEY ("imageId") REFERENCES "ProductImage"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

CREATE FUNCTION protect_product_image() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'product image is locked';
END $$;
CREATE TRIGGER "ProductImage_protect" BEFORE UPDATE OR DELETE ON "ProductImage"
  FOR EACH ROW EXECUTE FUNCTION protect_product_image();
