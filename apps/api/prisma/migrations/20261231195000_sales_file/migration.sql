-- 报价单和订单的附件,例如客户的订单 PDF、唛头和设计稿。存在数据库里,备份数据库就全部备份了
CREATE TABLE "SalesFile" (
    "id" UUID NOT NULL,
    "documentId" UUID NOT NULL,
    "name" TEXT NOT NULL,
    "mime" TEXT NOT NULL,
    "size" INTEGER NOT NULL,
    "content" BYTEA NOT NULL,
    "createdById" UUID NOT NULL,
    "createdByName" TEXT NOT NULL,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "removedAt" TIMESTAMPTZ(3),
    "removedByName" TEXT NOT NULL DEFAULT '',

    CONSTRAINT "SalesFile_pkey" PRIMARY KEY ("id")
);
CREATE INDEX "SalesFile_documentId_createdAt_idx" ON "SalesFile"("documentId", "createdAt");
ALTER TABLE "SalesFile" ADD CONSTRAINT "SalesFile_documentId_fkey" FOREIGN KEY ("documentId") REFERENCES "SalesDocument"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- 文件不能换内容,也不能删除,只能标记为移除
CREATE FUNCTION protect_sales_file() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' OR OLD."removedAt" IS NOT NULL
    OR (NEW.id, NEW."documentId", NEW.name, NEW.mime, NEW.size, NEW.content, NEW."createdById", NEW."createdAt")
      IS DISTINCT FROM
       (OLD.id, OLD."documentId", OLD.name, OLD.mime, OLD.size, OLD.content, OLD."createdById", OLD."createdAt") THEN
    RAISE EXCEPTION 'sales file is locked';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER "SalesFile_protect" BEFORE UPDATE OR DELETE ON "SalesFile" FOR EACH ROW EXECUTE FUNCTION protect_sales_file();
