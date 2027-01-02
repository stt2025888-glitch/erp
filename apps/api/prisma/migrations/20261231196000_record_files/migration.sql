-- 询盘和样品单的附件,例如名片、客户图纸、样品照片。和报价单、订单的附件(SalesFile)规则一样
CREATE TABLE "RecordFile" (
    "id" UUID NOT NULL,
    "inquiryId" UUID,
    "sampleId" UUID,
    "name" TEXT NOT NULL,
    "mime" TEXT NOT NULL,
    "size" INTEGER NOT NULL,
    "content" BYTEA NOT NULL,
    "createdById" UUID NOT NULL,
    "createdByName" TEXT NOT NULL,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "removedAt" TIMESTAMPTZ(3),
    "removedByName" TEXT NOT NULL DEFAULT '',

    CONSTRAINT "RecordFile_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "RecordFile_owner" CHECK (num_nonnulls("inquiryId", "sampleId") = 1)
);
CREATE INDEX "RecordFile_inquiryId_createdAt_idx" ON "RecordFile"("inquiryId", "createdAt");
CREATE INDEX "RecordFile_sampleId_createdAt_idx" ON "RecordFile"("sampleId", "createdAt");
ALTER TABLE "RecordFile" ADD CONSTRAINT "RecordFile_inquiryId_fkey" FOREIGN KEY ("inquiryId") REFERENCES "Inquiry"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "RecordFile" ADD CONSTRAINT "RecordFile_sampleId_fkey" FOREIGN KEY ("sampleId") REFERENCES "Sample"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- 文件不能换内容,也不能删除,只能标记为移除
CREATE FUNCTION protect_record_file() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' OR OLD."removedAt" IS NOT NULL
    OR (NEW.id, NEW."inquiryId", NEW."sampleId", NEW.name, NEW.mime, NEW.size, NEW.content, NEW."createdById", NEW."createdAt")
      IS DISTINCT FROM
       (OLD.id, OLD."inquiryId", OLD."sampleId", OLD.name, OLD.mime, OLD.size, OLD.content, OLD."createdById", OLD."createdAt") THEN
    RAISE EXCEPTION 'record file is locked';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER "RecordFile_protect" BEFORE UPDATE OR DELETE ON "RecordFile" FOR EACH ROW EXECUTE FUNCTION protect_record_file();
