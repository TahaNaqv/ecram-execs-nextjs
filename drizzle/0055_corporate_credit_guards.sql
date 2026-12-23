ALTER TABLE "corporate_contacts" ALTER COLUMN "payment_terms_days" SET DEFAULT 7;--> statement-breakpoint
UPDATE "corporate_contacts"
SET "billing_email" = lower(coalesce(nullif("invoice_email", ''), "email"))
WHERE "billing_email" IS NULL
  AND coalesce(nullif("invoice_email", ''), "email") IS NOT NULL;--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "corporate_contacts_introducer_idx" ON "corporate_contacts" ("introducer_id");--> statement-breakpoint
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'quote_requests_po_reference'
      AND conrelid = 'public.quote_requests'::regclass
  ) THEN
    ALTER TABLE "quote_requests"
      ADD CONSTRAINT "quote_requests_po_reference"
      CHECK ("po_reference" IS NULL OR char_length("po_reference") <= 60);
  END IF;
END $$;
