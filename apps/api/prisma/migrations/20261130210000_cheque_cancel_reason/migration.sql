-- Why a cheque was cancelled, and when.
ALTER TABLE "Cheque" ADD COLUMN "cancelReason" TEXT;
ALTER TABLE "Cheque" ADD COLUMN "cancelledAt" TIMESTAMPTZ(3);
