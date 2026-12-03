-- A mobile number's country code follows its company: Jawwal (59) and Ooredoo (56) are +970, every other mobile (50, 52, 53,
-- 54, 55, 58...) is +972. Numbers typed as local "05x..." used to be saved as +970 whatever the company, so WhatsApp messages
-- went to a number that does not exist. Fix the saved ones (only the 9-digit mobiles; landlines are left alone).
UPDATE "Patient" SET "phone" = '+972' || substr("phone", 5)
  WHERE "phone" ~ '^\+9705[0-9]{8}$' AND "phone" !~ '^\+9705[69]';
UPDATE "Patient" SET "phone" = '+970' || substr("phone", 5)
  WHERE "phone" ~ '^\+9725[69][0-9]{7}$';
UPDATE "BookingLink" SET "phone" = '+972' || substr("phone", 5)
  WHERE "phone" ~ '^\+9705[0-9]{8}$' AND "phone" !~ '^\+9705[69]';
UPDATE "BookingLink" SET "phone" = '+970' || substr("phone", 5)
  WHERE "phone" ~ '^\+9725[69][0-9]{7}$';
