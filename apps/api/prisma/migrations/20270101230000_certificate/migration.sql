-- 客户、供应商和产品的证书、合同,可以写到期日
CREATE TABLE "Certificate" (
    "id" UUID NOT NULL,
    "customerId" UUID,
    "supplierId" UUID,
    "productId" UUID,
    "title" TEXT NOT NULL,
    "expiresOn" DATE,
    "name" TEXT NOT NULL,
    "mime" TEXT NOT NULL,
    "size" INTEGER NOT NULL,
    "content" BYTEA NOT NULL,
    "createdById" UUID NOT NULL,
    "createdByName" TEXT NOT NULL,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "removedAt" TIMESTAMPTZ(3),
    "removedByName" TEXT NOT NULL DEFAULT '',

    CONSTRAINT "Certificate_pkey" PRIMARY KEY ("id")
);
CREATE INDEX "Certificate_expiresOn_idx" ON "Certificate"("expiresOn");
CREATE INDEX "Certificate_customerId_idx" ON "Certificate"("customerId");
ALTER TABLE "Certificate" ADD CONSTRAINT "Certificate_customerId_fkey" FOREIGN KEY ("customerId") REFERENCES "Customer"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
CREATE INDEX "Certificate_supplierId_idx" ON "Certificate"("supplierId");
ALTER TABLE "Certificate" ADD CONSTRAINT "Certificate_supplierId_fkey" FOREIGN KEY ("supplierId") REFERENCES "Supplier"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
CREATE INDEX "Certificate_productId_idx" ON "Certificate"("productId");
ALTER TABLE "Certificate" ADD CONSTRAINT "Certificate_productId_fkey" FOREIGN KEY ("productId") REFERENCES "Product"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- ───────────── 手写部分 ─────────────

ALTER TABLE "Certificate" ADD CONSTRAINT "Certificate_owner" CHECK (num_nonnulls("customerId", "supplierId", "productId") = 1);

-- 登记后不能改内容和日期,也不能删除,只能标记为移除
CREATE FUNCTION protect_certificate() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' OR OLD."removedAt" IS NOT NULL
    OR (NEW.id, NEW."customerId", NEW."supplierId", NEW."productId", NEW.title, NEW."expiresOn", NEW.name, NEW.mime, NEW.size, NEW.content, NEW."createdById", NEW."createdAt")
      IS DISTINCT FROM
       (OLD.id, OLD."customerId", OLD."supplierId", OLD."productId", OLD.title, OLD."expiresOn", OLD.name, OLD.mime, OLD.size, OLD.content, OLD."createdById", OLD."createdAt") THEN
    RAISE EXCEPTION 'certificate is locked';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER "Certificate_protect" BEFORE UPDATE OR DELETE ON "Certificate" FOR EACH ROW EXECUTE FUNCTION protect_certificate();
