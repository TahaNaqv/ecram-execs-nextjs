-- Payment windows are 3 or 7 days (client, 30 Dec 2026). Null: no credit terms, the account pays at booking.
-- New accounts start on 3 days. Existing accounts with no window, or 14/30 days, move to 3; 7 stays 7.
-- Idempotent, so it can run again on a database that already has it.
ALTER TABLE "corporate_contacts" DROP CONSTRAINT IF EXISTS "corporate_contacts_payment_terms";--> statement-breakpoint
ALTER TABLE "corporate_contacts" DROP CONSTRAINT IF EXISTS "corporate_contacts_requested_terms";--> statement-breakpoint
UPDATE "corporate_contacts" SET "payment_terms_days" = 3 WHERE "payment_terms_days" IS NULL OR "payment_terms_days" NOT IN (3, 7);--> statement-breakpoint
UPDATE "corporate_contacts" SET "requested_payment_terms_days" = CASE WHEN "requested_payment_terms_days" = 7 THEN 7 ELSE 3 END WHERE "requested_payment_terms_days" IS NOT NULL AND "requested_payment_terms_days" NOT IN (3, 7);--> statement-breakpoint
ALTER TABLE "corporate_contacts" ALTER COLUMN "payment_terms_days" SET DEFAULT 3;--> statement-breakpoint
ALTER TABLE "corporate_contacts" ADD CONSTRAINT "corporate_contacts_payment_terms" CHECK ("payment_terms_days" is null or "payment_terms_days" in (3, 7));--> statement-breakpoint
ALTER TABLE "corporate_contacts" ADD CONSTRAINT "corporate_contacts_requested_terms" CHECK ("requested_payment_terms_days" is null or "requested_payment_terms_days" in (3, 7));
