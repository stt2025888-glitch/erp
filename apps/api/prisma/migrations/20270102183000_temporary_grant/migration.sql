-- 临时授权:老板外出时让某个人代办几天,到时间自动失效
CREATE TABLE "TemporaryGrant" (
    "id" UUID NOT NULL,
    "userId" UUID NOT NULL,
    "permissions" TEXT[],
    "startsAt" TIMESTAMPTZ(3) NOT NULL,
    "endsAt" TIMESTAMPTZ(3) NOT NULL,
    "note" TEXT NOT NULL DEFAULT '',
    "createdById" UUID NOT NULL,
    "createdByName" TEXT NOT NULL,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "stoppedAt" TIMESTAMPTZ(3),
    "stoppedByName" TEXT NOT NULL DEFAULT '',

    CONSTRAINT "TemporaryGrant_pkey" PRIMARY KEY ("id")
);
CREATE INDEX "TemporaryGrant_userId_endsAt_idx" ON "TemporaryGrant"("userId", "endsAt");
ALTER TABLE "TemporaryGrant" ADD CONSTRAINT "TemporaryGrant_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- ───────────── 手写部分 ─────────────

ALTER TABLE "TemporaryGrant" ADD CONSTRAINT "TemporaryGrant_check" CHECK ("endsAt" > "startsAt" AND cardinality(permissions) > 0 AND NOT '*' = ANY(permissions));

-- 给了什么、给到哪天不能改,也不能删除,只能提前收回
CREATE FUNCTION protect_temporary_grant() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' OR OLD."stoppedAt" IS NOT NULL
    OR (NEW.id, NEW."userId", NEW.permissions, NEW."startsAt", NEW."endsAt", NEW.note, NEW."createdById", NEW."createdByName", NEW."createdAt")
      IS DISTINCT FROM
       (OLD.id, OLD."userId", OLD.permissions, OLD."startsAt", OLD."endsAt", OLD.note, OLD."createdById", OLD."createdByName", OLD."createdAt") THEN
    RAISE EXCEPTION 'temporary grant is locked';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER "TemporaryGrant_protect" BEFORE UPDATE OR DELETE ON "TemporaryGrant" FOR EACH ROW EXECUTE FUNCTION protect_temporary_grant();
