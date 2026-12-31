-- Bookings carry the account's window too: 3 or 7 days (client, 30 Dec 2026). Idempotent.
ALTER TABLE "quote_requests" DROP CONSTRAINT IF EXISTS "quote_requests_invoice_terms";--> statement-breakpoint
UPDATE "quote_requests" SET "invoice_terms_days" = NULL WHERE "invoice_terms_days" = 0;--> statement-breakpoint
UPDATE "quote_requests" SET "invoice_terms_days" = CASE WHEN "invoice_terms_days" = 7 THEN 7 ELSE 3 END WHERE "invoice_terms_days" IS NOT NULL AND "invoice_terms_days" NOT IN (3, 7);--> statement-breakpoint
ALTER TABLE "quote_requests" ADD CONSTRAINT "quote_requests_invoice_terms" CHECK ("invoice_terms_days" is null or "invoice_terms_days" in (3, 7));
--> statement-breakpoint
-- A company on a payment window gets two invoices per booking: the booking fee ("booking_fee") and the rest of the fare
-- ("rest"). Every other invoice is "full". Each row keeps the term it was made with and the due date Moneybird shows.
ALTER TABLE "moneybird_invoices" ADD COLUMN IF NOT EXISTS "part" text DEFAULT 'full' NOT NULL;--> statement-breakpoint
ALTER TABLE "moneybird_invoices" ADD COLUMN IF NOT EXISTS "term_days" integer;--> statement-breakpoint
ALTER TABLE "moneybird_invoices" ADD COLUMN IF NOT EXISTS "due_on" date;--> statement-breakpoint
ALTER TABLE "moneybird_invoices" ADD COLUMN IF NOT EXISTS "due_edited_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "moneybird_invoices" ADD COLUMN IF NOT EXISTS "due_edited_by" uuid;--> statement-breakpoint
ALTER TABLE "moneybird_invoices" DROP CONSTRAINT IF EXISTS "moneybird_invoices_due_edited_by_admin_users_id_fk";--> statement-breakpoint
ALTER TABLE "moneybird_invoices" ADD CONSTRAINT "moneybird_invoices_due_edited_by_admin_users_id_fk" FOREIGN KEY ("due_edited_by") REFERENCES "public"."admin_users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "moneybird_invoices" DROP CONSTRAINT IF EXISTS "moneybird_invoices_part";--> statement-breakpoint
ALTER TABLE "moneybird_invoices" ADD CONSTRAINT "moneybird_invoices_part" CHECK ("part" in ('full', 'booking_fee', 'rest'));--> statement-breakpoint
-- One live booking-fee invoice and one live main invoice (full or rest) per booking
DROP INDEX IF EXISTS "moneybird_invoices_live_key";--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "moneybird_invoices_live_key" ON "moneybird_invoices" ("request_id", (("part" = 'booking_fee'))) WHERE "kind" = 'invoice' AND "credited_at" IS NULL;
