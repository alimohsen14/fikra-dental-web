-- How much room (in MB) a clinic has for X-ray pictures. New clinics start with 2 GB.
ALTER TABLE "Clinic" ADD COLUMN "storageLimitMb" INTEGER NOT NULL DEFAULT 2048;
