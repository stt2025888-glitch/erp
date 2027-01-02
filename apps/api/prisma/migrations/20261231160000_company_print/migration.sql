-- 打印单据用的公司标志和印章。换图是加一条新的,旧的留给以前的单据
CREATE TABLE "CompanyImage" (
    "id" UUID NOT NULL,
    "kind" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "mime" TEXT NOT NULL,
    "size" INTEGER NOT NULL,
    "content" BYTEA NOT NULL,
    "createdById" UUID NOT NULL,
    "createdByName" TEXT NOT NULL,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "CompanyImage_pkey" PRIMARY KEY ("id")
);
ALTER TABLE "CompanyImage" ADD CONSTRAINT "CompanyImage_kind" CHECK (kind IN ('LOGO','SEAL'));
CREATE FUNCTION protect_company_image() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'company image is locked';
END $$;
CREATE TRIGGER "CompanyImage_protect" BEFORE UPDATE OR DELETE ON "CompanyImage"
  FOR EACH ROW EXECUTE FUNCTION protect_company_image();

ALTER TABLE "Company" ADD COLUMN "logoId" UUID, ADD COLUMN "sealId" UUID,
  -- 新报价单和新订单自动带出的备注(给客户看的条款)
  ADD COLUMN "quotationRemark" TEXT NOT NULL DEFAULT '', ADD COLUMN "orderRemark" TEXT NOT NULL DEFAULT '';
ALTER TABLE "Company" ADD CONSTRAINT "Company_logoId_fkey" FOREIGN KEY ("logoId") REFERENCES "CompanyImage"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "Company" ADD CONSTRAINT "Company_sealId_fkey" FOREIGN KEY ("sealId") REFERENCES "CompanyImage"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
