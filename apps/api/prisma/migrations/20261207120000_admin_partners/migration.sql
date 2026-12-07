-- Several platform admins (the partners): every admin action shows who did it.
-- Platform tables only (Clinic row, subscription cheques): no tenant table changes, no new grants.

ALTER TABLE "Clinic" ADD COLUMN "createdByUserId" UUID;
ALTER TABLE "SubscriptionCheque" ADD COLUMN "cashedByUserId" UUID;
ALTER TABLE "SubscriptionCheque" ADD COLUMN "returnedByUserId" UUID;

-- Fill the old rows from the audit log, which already recorded who did each of these.
UPDATE "Clinic" c SET "createdByUserId" = a."actorUserId"
FROM "AuditLog" a
WHERE a."action" = 'CLINIC_CREATED' AND a."entityType" = 'Clinic' AND a."entityId" = c."id"::text;

UPDATE "SubscriptionCheque" ch SET "cashedByUserId" = a."actorUserId"
FROM "AuditLog" a
WHERE a."action" = 'SUBSCRIPTION_CHEQUE_CASHED' AND a."entityType" = 'SubscriptionCheque' AND a."entityId" = ch."id"::text;

UPDATE "SubscriptionCheque" ch SET "returnedByUserId" = a."actorUserId"
FROM "AuditLog" a
WHERE a."action" = 'SUBSCRIPTION_CHEQUE_RETURNED' AND a."entityType" = 'SubscriptionCheque' AND a."entityId" = ch."id"::text;
