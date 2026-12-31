-- 业务员每个月的销售目标,本位币。清空时 amount 是 NULL,这一行留着
CREATE TABLE "SalesTarget" (
    "userId" UUID NOT NULL,
    "month" TEXT NOT NULL,
    "baseCurrencyCode" TEXT NOT NULL,
    "amount" DECIMAL(18,2),
    "version" INTEGER NOT NULL DEFAULT 1,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "SalesTarget_pkey" PRIMARY KEY ("userId", "month")
);
CREATE INDEX "SalesTarget_month_idx" ON "SalesTarget"("month");
ALTER TABLE "SalesTarget" ADD CONSTRAINT "SalesTarget_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "SalesTarget" ADD CONSTRAINT "SalesTarget_values" CHECK (month ~ '^\d{4}-(0[1-9]|1[0-2])$' AND amount > 0);
