-- Returns: goods given back to a supplier (ExpenseReturn), with the money back in cash, by a supplier's cheque
-- (Cheque.expenseReturnId) or kept as credit with the supplier, used later on another bill (SupplierCreditUse).
-- Like payments, these rows are never deleted (voided with a reason), so fikra_app gets no DELETE.
-- CreateEnum
CREATE TYPE "ExpenseRefundMethod" AS ENUM ('CASH', 'CHEQUE', 'CREDIT');

-- AlterTable
ALTER TABLE "Cheque" ADD COLUMN     "expenseReturnId" UUID;

-- CreateTable
CREATE TABLE "ExpenseReturn" (
    "id" UUID NOT NULL,
    "clinicId" UUID NOT NULL,
    "expenseId" UUID NOT NULL,
    "amount" INTEGER NOT NULL,
    "refundAmount" INTEGER NOT NULL DEFAULT 0,
    "refundMethod" "ExpenseRefundMethod",
    "returnedAt" TIMESTAMPTZ(3) NOT NULL,
    "reason" TEXT NOT NULL,
    "status" "PaymentStatus" NOT NULL DEFAULT 'ACTIVE',
    "voidedAt" TIMESTAMPTZ(3),
    "voidReason" TEXT,
    "voidedByUserId" UUID,
    "createdByUserId" UUID NOT NULL,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ExpenseReturn_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "SupplierCreditUse" (
    "id" UUID NOT NULL,
    "clinicId" UUID NOT NULL,
    "supplierId" UUID NOT NULL,
    "expenseId" UUID NOT NULL,
    "amount" INTEGER NOT NULL,
    "usedAt" TIMESTAMPTZ(3) NOT NULL,
    "status" "PaymentStatus" NOT NULL DEFAULT 'ACTIVE',
    "voidedAt" TIMESTAMPTZ(3),
    "voidReason" TEXT,
    "voidedByUserId" UUID,
    "createdByUserId" UUID NOT NULL,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "SupplierCreditUse_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "ExpenseReturn_clinicId_returnedAt_idx" ON "ExpenseReturn"("clinicId", "returnedAt");

-- CreateIndex
CREATE INDEX "ExpenseReturn_expenseId_idx" ON "ExpenseReturn"("expenseId");

-- CreateIndex
CREATE INDEX "SupplierCreditUse_clinicId_supplierId_idx" ON "SupplierCreditUse"("clinicId", "supplierId");

-- CreateIndex
CREATE INDEX "SupplierCreditUse_expenseId_idx" ON "SupplierCreditUse"("expenseId");

-- CreateIndex
CREATE INDEX "Cheque_expenseReturnId_idx" ON "Cheque"("expenseReturnId");

-- AddForeignKey
ALTER TABLE "Cheque" ADD CONSTRAINT "Cheque_expenseReturnId_fkey" FOREIGN KEY ("expenseReturnId") REFERENCES "ExpenseReturn"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ExpenseReturn" ADD CONSTRAINT "ExpenseReturn_clinicId_fkey" FOREIGN KEY ("clinicId") REFERENCES "Clinic"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ExpenseReturn" ADD CONSTRAINT "ExpenseReturn_expenseId_fkey" FOREIGN KEY ("expenseId") REFERENCES "Expense"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "SupplierCreditUse" ADD CONSTRAINT "SupplierCreditUse_clinicId_fkey" FOREIGN KEY ("clinicId") REFERENCES "Clinic"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "SupplierCreditUse" ADD CONSTRAINT "SupplierCreditUse_supplierId_fkey" FOREIGN KEY ("supplierId") REFERENCES "Supplier"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "SupplierCreditUse" ADD CONSTRAINT "SupplierCreditUse_expenseId_fkey" FOREIGN KEY ("expenseId") REFERENCES "Expense"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE "ExpenseReturn" ADD CONSTRAINT "ExpenseReturn_amount_check" CHECK ("amount" > 0 AND "refundAmount" >= 0 AND "refundAmount" <= "amount");
ALTER TABLE "ExpenseReturn" ADD CONSTRAINT "ExpenseReturn_refund_method_check" CHECK (("refundAmount" = 0) = ("refundMethod" IS NULL));
ALTER TABLE "SupplierCreditUse" ADD CONSTRAINT "SupplierCreditUse_amount_check" CHECK ("amount" > 0);

ALTER TABLE "ExpenseReturn" ENABLE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "ExpenseReturn" FOR ALL TO fikra_app
  USING ("clinicId" = NULLIF(current_setting('app.clinic_id', true), '')::uuid)
  WITH CHECK ("clinicId" = NULLIF(current_setting('app.clinic_id', true), '')::uuid);
GRANT SELECT, INSERT, UPDATE ON "ExpenseReturn" TO fikra_app;

ALTER TABLE "SupplierCreditUse" ENABLE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "SupplierCreditUse" FOR ALL TO fikra_app
  USING ("clinicId" = NULLIF(current_setting('app.clinic_id', true), '')::uuid)
  WITH CHECK ("clinicId" = NULLIF(current_setting('app.clinic_id', true), '')::uuid);
GRANT SELECT, INSERT, UPDATE ON "SupplierCreditUse" TO fikra_app;
