-- Bookings carry the account's window too: 3 or 7 days (client, 30 Dec 2026). Idempotent.
ALTER TABLE "quote_requests" DROP CONSTRAINT IF EXISTS "quote_requests_invoice_terms";--> statement-breakpoint
UPDATE "quote_requests" SET "invoice_terms_days" = CASE WHEN "invoice_terms_days" = 7 THEN 7 ELSE 3 END WHERE "invoice_terms_days" IS NOT NULL AND "invoice_terms_days" NOT IN (3, 7);--> statement-breakpoint
ALTER TABLE "quote_requests" ADD CONSTRAINT "quote_requests_invoice_terms" CHECK ("invoice_terms_days" is null or "invoice_terms_days" in (3, 7));
