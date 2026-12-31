-- 产品的标准售价,每种币种一条。tiers 是 [{minQuantity, unitPrice}],按数量从小到大;清空时是空数组,这一行留着
CREATE TABLE "ProductPrice" (
    "productId" UUID NOT NULL,
    "currencyCode" TEXT NOT NULL,
    "tiers" JSONB NOT NULL,
    "version" INTEGER NOT NULL DEFAULT 1,
    "updatedByName" TEXT NOT NULL,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "ProductPrice_pkey" PRIMARY KEY ("productId", "currencyCode")
);
ALTER TABLE "ProductPrice" ADD CONSTRAINT "ProductPrice_productId_fkey" FOREIGN KEY ("productId") REFERENCES "Product"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "ProductPrice" ADD CONSTRAINT "ProductPrice_currencyCode_fkey" FOREIGN KEY ("currencyCode") REFERENCES "Currency"("code") ON DELETE RESTRICT ON UPDATE RESTRICT;
ALTER TABLE "ProductPrice" ADD CONSTRAINT "ProductPrice_tiers" CHECK (jsonb_typeof(tiers) = 'array');

-- 客户自己的货号,印在单据上
ALTER TABLE "SalesLine" ADD COLUMN "customerItemNo" TEXT NOT NULL DEFAULT '';
