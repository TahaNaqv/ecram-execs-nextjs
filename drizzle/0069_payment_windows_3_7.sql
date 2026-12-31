-- Payment windows are 3 or 7 days. Null (and the earlier Immediate value 0) means pay at booking.
-- New accounts start on 3 days. Staging is already past 0055/0056, so this runs after those guards:
-- 0 is normalised to NULL, leftover 14/30 windows become 3, and the column default is 3. Idempotent.
ALTER TABLE "corporate_contacts" DROP CONSTRAINT IF EXISTS "corporate_contacts_payment_terms";--> statement-breakpoint
ALTER TABLE "corporate_contacts" DROP CONSTRAINT IF EXISTS "corporate_contacts_requested_terms";--> statement-breakpoint
UPDATE "corporate_contacts" SET "payment_terms_days" = NULL WHERE "payment_terms_days" = 0;--> statement-breakpoint
UPDATE "corporate_contacts" SET "requested_payment_terms_days" = NULL WHERE "requested_payment_terms_days" = 0;--> statement-breakpoint
UPDATE "corporate_contacts" SET "payment_terms_days" = 3 WHERE "payment_terms_days" IS NOT NULL AND "payment_terms_days" NOT IN (3, 7);--> statement-breakpoint
UPDATE "corporate_contacts" SET "requested_payment_terms_days" = CASE WHEN "requested_payment_terms_days" = 7 THEN 7 ELSE 3 END WHERE "requested_payment_terms_days" IS NOT NULL AND "requested_payment_terms_days" NOT IN (3, 7);--> statement-breakpoint
ALTER TABLE "corporate_contacts" ALTER COLUMN "payment_terms_days" SET DEFAULT 3;--> statement-breakpoint
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'corporate_contacts_payment_terms'
      AND conrelid = 'public.corporate_contacts'::regclass
  ) THEN
    ALTER TABLE "corporate_contacts"
      ADD CONSTRAINT "corporate_contacts_payment_terms"
      CHECK ("payment_terms_days" IS NULL OR "payment_terms_days" IN (3, 7));
  END IF;
END $$;--> statement-breakpoint
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'corporate_contacts_requested_terms'
      AND conrelid = 'public.corporate_contacts'::regclass
  ) THEN
    ALTER TABLE "corporate_contacts"
      ADD CONSTRAINT "corporate_contacts_requested_terms"
      CHECK ("requested_payment_terms_days" IS NULL OR "requested_payment_terms_days" IN (3, 7));
  END IF;
END $$;
