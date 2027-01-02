-- 替代料:缺 material 的时候可以用 substitute 顶上,用量 = 原用量 × ratio。只给人参考,不会自动换
CREATE TABLE "MaterialSubstitute" (
    "id" UUID NOT NULL,
    "materialId" UUID NOT NULL,
    "substituteId" UUID NOT NULL,
    "ratio" DECIMAL(12,6) NOT NULL,
    "note" TEXT NOT NULL DEFAULT '',
    "createdById" UUID NOT NULL,
    "createdByName" TEXT NOT NULL,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "stoppedAt" TIMESTAMPTZ(3),
    "stoppedByName" TEXT NOT NULL DEFAULT '',

    CONSTRAINT "MaterialSubstitute_pkey" PRIMARY KEY ("id")
);
CREATE INDEX "MaterialSubstitute_materialId_idx" ON "MaterialSubstitute"("materialId");
CREATE INDEX "MaterialSubstitute_substituteId_idx" ON "MaterialSubstitute"("substituteId");
ALTER TABLE "MaterialSubstitute" ADD CONSTRAINT "MaterialSubstitute_materialId_fkey" FOREIGN KEY ("materialId") REFERENCES "Product"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "MaterialSubstitute" ADD CONSTRAINT "MaterialSubstitute_substituteId_fkey" FOREIGN KEY ("substituteId") REFERENCES "Product"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- ───────────── 手写部分 ─────────────

ALTER TABLE "MaterialSubstitute" ADD CONSTRAINT "MaterialSubstitute_check" CHECK (ratio > 0 AND "materialId" <> "substituteId");
-- 同一对料只能有一条有效的
CREATE UNIQUE INDEX "MaterialSubstitute_active_key" ON "MaterialSubstitute"("materialId", "substituteId") WHERE "stoppedAt" IS NULL;

-- 登记后不能改,也不能删除,只能停用再登记新的
CREATE FUNCTION protect_material_substitute() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' OR OLD."stoppedAt" IS NOT NULL
    OR (NEW.id, NEW."materialId", NEW."substituteId", NEW.ratio, NEW.note, NEW."createdById", NEW."createdByName", NEW."createdAt")
      IS DISTINCT FROM
       (OLD.id, OLD."materialId", OLD."substituteId", OLD.ratio, OLD.note, OLD."createdById", OLD."createdByName", OLD."createdAt") THEN
    RAISE EXCEPTION 'material substitute is locked';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER "MaterialSubstitute_protect" BEFORE UPDATE OR DELETE ON "MaterialSubstitute" FOR EACH ROW EXECUTE FUNCTION protect_material_substitute();
