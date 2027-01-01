-- 业务员的提成比例,从 month 那个月起用,一直用到下一次改。以前月份的提成按当时的比例算
CREATE TABLE "CommissionRate" (
    "userId" UUID NOT NULL,
    "month" TEXT NOT NULL,
    "percent" DECIMAL(5,2) NOT NULL,
    "version" INTEGER NOT NULL DEFAULT 1,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "CommissionRate_pkey" PRIMARY KEY ("userId", "month")
);
ALTER TABLE "CommissionRate" ADD CONSTRAINT "CommissionRate_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "CommissionRate" ADD CONSTRAINT "CommissionRate_values" CHECK (month ~ '^\d{4}-(0[1-9]|1[0-2])$' AND percent >= 0 AND percent <= 100);
