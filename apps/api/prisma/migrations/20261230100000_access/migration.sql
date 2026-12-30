-- 部门、用户联系方式、角色说明和登录记录。只加新表和新字段,不改任何人现有的角色和权限
-- AlterTable
ALTER TABLE "Role" ADD COLUMN     "description" TEXT NOT NULL DEFAULT '';

-- AlterTable
ALTER TABLE "User" ADD COLUMN     "departmentId" UUID,
ADD COLUMN     "email" TEXT NOT NULL DEFAULT '',
ADD COLUMN     "lastLoginAt" TIMESTAMPTZ(3),
ADD COLUMN     "phone" TEXT NOT NULL DEFAULT '';

-- CreateTable
CREATE TABLE "Department" (
    "id" UUID NOT NULL,
    "code" TEXT NOT NULL,
    "nameZh" TEXT NOT NULL,
    "nameEn" TEXT NOT NULL,
    "remark" TEXT NOT NULL DEFAULT '',
    "active" BOOLEAN NOT NULL DEFAULT true,
    "version" INTEGER NOT NULL DEFAULT 1,
    "createdById" UUID,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "Department_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "LoginLog" (
    "id" BIGSERIAL NOT NULL,
    "at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "userId" UUID NOT NULL,
    "success" BOOLEAN NOT NULL,
    "ip" TEXT NOT NULL,
    "userAgent" TEXT NOT NULL,

    CONSTRAINT "LoginLog_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "Department_code_key" ON "Department"("code");

-- CreateIndex
CREATE INDEX "LoginLog_userId_id_idx" ON "LoginLog"("userId", "id");

-- CreateIndex
CREATE INDEX "User_departmentId_idx" ON "User"("departmentId");

-- AddForeignKey
ALTER TABLE "User" ADD CONSTRAINT "User_departmentId_fkey" FOREIGN KEY ("departmentId") REFERENCES "Department"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "LoginLog" ADD CONSTRAINT "LoginLog_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- ───────────── 手写部分 ─────────────

-- 登录记录和操作记录一样,只能新增
CREATE TRIGGER "LoginLog_append_only" BEFORE UPDATE OR DELETE ON "LoginLog"
  FOR EACH ROW EXECUTE FUNCTION forbid_change();
CREATE TRIGGER "LoginLog_no_truncate" BEFORE TRUNCATE ON "LoginLog"
  FOR EACH STATEMENT EXECUTE FUNCTION forbid_change();

-- 给预设角色写上说明(新字段,之后可以在界面上改)
UPDATE "Role" r SET description = d.text
FROM (VALUES
  ('BOSS', '全部权限，包括审批、成本和分配敏感权限'),
  ('SALES', '管理自己的客户，做报价和订单'),
  ('PURCHASE', '管理供应商和产品资料'),
  ('PRODUCTION', '管理产品和物料清单'),
  ('WAREHOUSE', '管理仓库和仓位'),
  ('SHIPPING', '看全部客户和订单，准备出货单证'),
  ('FINANCE', '看全部客户、报价和订单，管理汇率、成本和信用额度'),
  ('ADMIN', '管理账号、角色和基础设置，看不到客户和成本')
) AS d (code, text)
WHERE r.code = d.code;
