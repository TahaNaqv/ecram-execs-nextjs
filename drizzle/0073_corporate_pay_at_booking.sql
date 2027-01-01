-- A company whose payment terms the team withdrew pays at booking in full (the client, 30 Dec 2026): that is a NULL
-- payment window again. 0072 had made the column NOT NULL. New accounts still start on 3 days, and no row is changed.
-- Idempotent.
ALTER TABLE "corporate_contacts" ALTER COLUMN "payment_terms_days" DROP NOT NULL;--> statement-breakpoint
ALTER TABLE "corporate_contacts" ALTER COLUMN "payment_terms_days" SET DEFAULT 3;--> statement-breakpoint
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
      CHECK ("payment_terms_days" IS NULL OR "payment_terms_days" IN (3, 7));
  END IF;
END $$;
