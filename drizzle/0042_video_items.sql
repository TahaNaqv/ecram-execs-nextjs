-- The client's video of 28 Nov 2026: the payment window a partner asks for at sign-up, a record of each introducer
-- commission request, and the team's own email templates.
ALTER TABLE "corporate_contacts" ADD COLUMN IF NOT EXISTS "requested_payment_terms_days" integer;--> statement-breakpoint
DO $$ BEGIN
  ALTER TABLE "corporate_contacts" ADD CONSTRAINT "corporate_contacts_requested_terms" CHECK ("requested_payment_terms_days" is null or "requested_payment_terms_days" in (7, 14, 30));
EXCEPTION WHEN duplicate_object THEN NULL; END $$;--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "introducer_commission_requests" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "introducer_id" uuid NOT NULL REFERENCES "introducers"("id") ON DELETE CASCADE,
  "month" text NOT NULL,
  "net_cents" integer NOT NULL,
  "commission_cents" integer NOT NULL,
  "sent_at" timestamp with time zone DEFAULT now() NOT NULL,
  "sent_by" uuid REFERENCES "admin_users"("id") ON DELETE SET NULL
);--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "introducer_commission_requests_month_idx" ON "introducer_commission_requests" ("introducer_id", "month");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "introducer_commission_requests_sent_by_idx" ON "introducer_commission_requests" ("sent_by");--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "custom_email_templates" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "name" text NOT NULL,
  "subject" text NOT NULL,
  "body" text NOT NULL,
  "created_by" uuid REFERENCES "admin_users"("id") ON DELETE SET NULL,
  "updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
