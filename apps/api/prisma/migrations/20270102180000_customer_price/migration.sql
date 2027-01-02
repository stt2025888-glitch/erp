-- 和客户谈好的协议价。一条是一个产品、一种币种、一段时间;tiers 和标准售价一样按数量分档
CREATE TABLE "CustomerPrice" (
    "id" UUID NOT NULL,
    "customerId" UUID NOT NULL,
    "productId" UUID NOT NULL,
    "currencyCode" TEXT NOT NULL,
    "tiers" JSONB NOT NULL,
    "validFrom" DATE NOT NULL,
    "validTo" DATE,
    "note" TEXT NOT NULL DEFAULT '',
    "createdById" UUID NOT NULL,
    "createdByName" TEXT NOT NULL,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "stoppedAt" TIMESTAMPTZ(3),
    "stoppedByName" TEXT NOT NULL DEFAULT '',

    CONSTRAINT "CustomerPrice_pkey" PRIMARY KEY ("id")
);
CREATE INDEX "CustomerPrice_customerId_currencyCode_idx" ON "CustomerPrice"("customerId", "currencyCode");
CREATE INDEX "CustomerPrice_productId_idx" ON "CustomerPrice"("productId");
ALTER TABLE "CustomerPrice" ADD CONSTRAINT "CustomerPrice_customerId_fkey" FOREIGN KEY ("customerId") REFERENCES "Customer"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "CustomerPrice" ADD CONSTRAINT "CustomerPrice_productId_fkey" FOREIGN KEY ("productId") REFERENCES "Product"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "CustomerPrice" ADD CONSTRAINT "CustomerPrice_currencyCode_fkey" FOREIGN KEY ("currencyCode") REFERENCES "Currency"("code") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- ───────────── 手写部分 ─────────────

ALTER TABLE "CustomerPrice" ADD CONSTRAINT "CustomerPrice_tiers" CHECK (jsonb_typeof(tiers) = 'array' AND jsonb_array_length(tiers) > 0);
ALTER TABLE "CustomerPrice" ADD CONSTRAINT "CustomerPrice_dates" CHECK ("validTo" IS NULL OR "validTo" >= "validFrom");

-- 谈好的价格不能改,也不能删除,只能停用再登记新的
CREATE FUNCTION protect_customer_price() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' OR OLD."stoppedAt" IS NOT NULL
    OR (NEW.id, NEW."customerId", NEW."productId", NEW."currencyCode", NEW.tiers, NEW."validFrom", NEW."validTo", NEW.note, NEW."createdById", NEW."createdByName", NEW."createdAt")
      IS DISTINCT FROM
       (OLD.id, OLD."customerId", OLD."productId", OLD."currencyCode", OLD.tiers, OLD."validFrom", OLD."validTo", OLD.note, OLD."createdById", OLD."createdByName", OLD."createdAt") THEN
    RAISE EXCEPTION 'customer price is locked';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER "CustomerPrice_protect" BEFORE UPDATE OR DELETE ON "CustomerPrice" FOR EACH ROW EXECUTE FUNCTION protect_customer_price();
