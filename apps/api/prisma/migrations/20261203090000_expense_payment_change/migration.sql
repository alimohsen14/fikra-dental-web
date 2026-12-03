-- A bill paid with a cheque bigger than what was owed: the supplier gives the rest back,
-- in cash (ExpensePayment.changeCash) and/or as a cheque we receive (Cheque.changeForPaymentId).
-- No new table, so the existing RLS policies and grants on both tables already cover these columns.
ALTER TABLE "ExpensePayment" ADD COLUMN "changeCash" INTEGER NOT NULL DEFAULT 0;
ALTER TABLE "ExpensePayment" ADD CONSTRAINT "ExpensePayment_changeCash_check" CHECK ("changeCash" >= 0);

ALTER TABLE "Cheque" ADD COLUMN "changeForPaymentId" UUID;
CREATE INDEX "Cheque_changeForPaymentId_idx" ON "Cheque"("changeForPaymentId");
ALTER TABLE "Cheque" ADD CONSTRAINT "Cheque_changeForPaymentId_fkey" FOREIGN KEY ("changeForPaymentId") REFERENCES "ExpensePayment"("id") ON DELETE SET NULL ON UPDATE CASCADE;
