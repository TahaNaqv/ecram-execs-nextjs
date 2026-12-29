-- Payment windows are 3 or 7 days (client, 30 Dec 2026). Null: no credit terms, the account pays at booking.
-- New accounts start on 3 days. The first time this runs, existing accounts with no window, or 14/30 days, move to 3;
-- 7 stays 7. From then on an account with no window (null) is one that pays at booking, and must stay so: the move only
-- happens while the earlier check (7, 14, 30) is still on the table, so running this again changes no account.
-- Everything else here is idempotent.
DO $$
BEGIN
  IF EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'corporate_contacts_payment_terms'
      AND conrelid = 'corporate_contacts'::regclass
      AND pg_get_constraintdef(oid) ~ '(14|30)'
  ) THEN
    -- The earlier check would refuse 3, so it goes first
    ALTER TABLE "corporate_contacts" DROP CONSTRAINT "corporate_contacts_payment_terms";
    UPDATE "corporate_contacts" SET "payment_terms_days" = 3 WHERE "payment_terms_days" IS NULL OR "payment_terms_days" NOT IN (3, 7);
  END IF;
END $$;--> statement-breakpoint
ALTER TABLE "corporate_contacts" DROP CONSTRAINT IF EXISTS "corporate_contacts_payment_terms";--> statement-breakpoint
ALTER TABLE "corporate_contacts" DROP CONSTRAINT IF EXISTS "corporate_contacts_requested_terms";--> statement-breakpoint
-- A value the new check would refuse (only possible if the earlier check was already gone): 3, never touching null
UPDATE "corporate_contacts" SET "payment_terms_days" = 3 WHERE "payment_terms_days" IS NOT NULL AND "payment_terms_days" NOT IN (3, 7);--> statement-breakpoint
UPDATE "corporate_contacts" SET "requested_payment_terms_days" = CASE WHEN "requested_payment_terms_days" = 7 THEN 7 ELSE 3 END WHERE "requested_payment_terms_days" IS NOT NULL AND "requested_payment_terms_days" NOT IN (3, 7);--> statement-breakpoint
ALTER TABLE "corporate_contacts" ALTER COLUMN "payment_terms_days" SET DEFAULT 3;--> statement-breakpoint
ALTER TABLE "corporate_contacts" ADD CONSTRAINT "corporate_contacts_payment_terms" CHECK ("payment_terms_days" is null or "payment_terms_days" in (3, 7));--> statement-breakpoint
ALTER TABLE "corporate_contacts" ADD CONSTRAINT "corporate_contacts_requested_terms" CHECK ("requested_payment_terms_days" is null or "requested_payment_terms_days" in (3, 7));
