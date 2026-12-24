ALTER TABLE "corporate_contacts" DROP CONSTRAINT IF EXISTS "corporate_contacts_payment_terms";--> statement-breakpoint
ALTER TABLE "corporate_contacts" DROP CONSTRAINT IF EXISTS "corporate_contacts_requested_terms";--> statement-breakpoint
ALTER TABLE "quote_requests" DROP CONSTRAINT IF EXISTS "quote_requests_invoice_terms";--> statement-breakpoint
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'corporate_contacts_payment_terms'
      AND conrelid = 'public.corporate_contacts'::regclass
  ) THEN
    ALTER TABLE "corporate_contacts"
      ADD CONSTRAINT "corporate_contacts_payment_terms"
      CHECK ("payment_terms_days" IS NULL OR "payment_terms_days" IN (0, 3, 7));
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
      CHECK ("requested_payment_terms_days" IS NULL OR "requested_payment_terms_days" IN (0, 3, 7));
  END IF;
END $$;--> statement-breakpoint
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'quote_requests_invoice_terms'
      AND conrelid = 'public.quote_requests'::regclass
  ) THEN
    ALTER TABLE "quote_requests"
      ADD CONSTRAINT "quote_requests_invoice_terms"
      CHECK ("invoice_terms_days" IS NULL OR "invoice_terms_days" IN (0, 3, 7, 14, 30));
  END IF;
END $$;
