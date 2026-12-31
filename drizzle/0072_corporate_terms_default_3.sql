-- Corporate payment terms are 3 or 7 days only. Missing, 0, and the earlier Immediate window become 3.
-- Retail bookings keep a null invoice window. Idempotent.
UPDATE "corporate_contacts"
SET "payment_terms_days" = 3
WHERE "payment_terms_days" IS NULL
   OR "payment_terms_days" NOT IN (3, 7);--> statement-breakpoint
UPDATE "corporate_contacts"
SET "requested_payment_terms_days" = 3
WHERE "requested_payment_terms_days" IS NOT NULL
  AND "requested_payment_terms_days" NOT IN (3, 7);--> statement-breakpoint
UPDATE "quote_requests"
SET "invoice_terms_days" = 3
WHERE "corporate_contact_id" IS NOT NULL
  AND ("invoice_terms_days" IS NULL OR "invoice_terms_days" NOT IN (3, 7));--> statement-breakpoint
ALTER TABLE "corporate_contacts" ALTER COLUMN "payment_terms_days" SET DEFAULT 3;--> statement-breakpoint
ALTER TABLE "corporate_contacts" ALTER COLUMN "payment_terms_days" SET NOT NULL;--> statement-breakpoint
ALTER TABLE "corporate_contacts" DROP CONSTRAINT IF EXISTS "corporate_contacts_payment_terms";--> statement-breakpoint
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'corporate_contacts_payment_terms'
      AND conrelid = 'public.corporate_contacts'::regclass
  ) THEN
    ALTER TABLE "corporate_contacts"
      ADD CONSTRAINT "corporate_contacts_payment_terms"
      CHECK ("payment_terms_days" IN (3, 7));
  END IF;
END $$;
