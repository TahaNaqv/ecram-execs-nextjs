ALTER TABLE "corporate_contacts" ADD COLUMN IF NOT EXISTS "billing_email" text;--> statement-breakpoint
ALTER TABLE "corporate_contacts" ADD COLUMN IF NOT EXISTS "agreement_pdf_url" text;--> statement-breakpoint
UPDATE "corporate_contacts" SET "billing_email" = "invoice_email" WHERE "billing_email" IS NULL AND "invoice_email" IS NOT NULL;--> statement-breakpoint
ALTER TABLE "corporate_contacts" DROP CONSTRAINT IF EXISTS "corporate_contacts_payment_terms";--> statement-breakpoint
ALTER TABLE "corporate_contacts" DROP CONSTRAINT IF EXISTS "corporate_contacts_requested_terms";--> statement-breakpoint
UPDATE "corporate_contacts" SET "payment_terms_days" = 7 WHERE "payment_terms_days" IN (14, 30);--> statement-breakpoint
UPDATE "corporate_contacts" SET "requested_payment_terms_days" = 7 WHERE "requested_payment_terms_days" IN (14, 30);--> statement-breakpoint
ALTER TABLE "corporate_contacts" ADD CONSTRAINT "corporate_contacts_payment_terms" CHECK ("payment_terms_days" IS NULL OR "payment_terms_days" IN (3, 7));--> statement-breakpoint
ALTER TABLE "corporate_contacts" ADD CONSTRAINT "corporate_contacts_requested_terms" CHECK ("requested_payment_terms_days" IS NULL OR "requested_payment_terms_days" IN (3, 7));--> statement-breakpoint
ALTER TABLE "quote_requests" DROP CONSTRAINT IF EXISTS "quote_requests_invoice_terms";--> statement-breakpoint
ALTER TABLE "quote_requests" ADD CONSTRAINT "quote_requests_invoice_terms" CHECK ("invoice_terms_days" IS NULL OR "invoice_terms_days" IN (3, 7, 14, 30));--> statement-breakpoint
ALTER TABLE "quote_requests" ADD COLUMN IF NOT EXISTS "corporate_user_id" uuid;--> statement-breakpoint
ALTER TABLE "quote_requests" ADD COLUMN IF NOT EXISTS "po_reference" text;--> statement-breakpoint
DO $$ BEGIN
  CREATE TYPE "public"."corporate_user_role" AS ENUM('company_admin', 'authorised_booker');
EXCEPTION
  WHEN duplicate_object THEN NULL;
END $$;--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "corporate_users" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"corporate_account_id" uuid NOT NULL,
	"name" text NOT NULL,
	"email" text NOT NULL,
	"phone" text,
	"position" text,
	"role" "corporate_user_role" DEFAULT 'authorised_booker' NOT NULL,
	"password_hash" text,
	"password_set_at" timestamp with time zone,
	"invite_token" text,
	"invite_token_expires_at" timestamp with time zone,
	"failed_logins" integer DEFAULT 0 NOT NULL,
	"locked_until" timestamp with time zone,
	"last_login_at" timestamp with time zone,
	"active" boolean DEFAULT true NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "corporate_user_sessions" (
	"id" text PRIMARY KEY NOT NULL,
	"user_id" uuid NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);--> statement-breakpoint
DO $$ BEGIN
  ALTER TABLE "corporate_users" ADD CONSTRAINT "corporate_users_corporate_account_id_corporate_contacts_id_fk" FOREIGN KEY ("corporate_account_id") REFERENCES "public"."corporate_contacts"("id") ON DELETE cascade ON UPDATE no action;
EXCEPTION
  WHEN duplicate_object THEN NULL;
END $$;--> statement-breakpoint
DO $$ BEGIN
  ALTER TABLE "corporate_user_sessions" ADD CONSTRAINT "corporate_user_sessions_user_id_corporate_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."corporate_users"("id") ON DELETE cascade ON UPDATE no action;
EXCEPTION
  WHEN duplicate_object THEN NULL;
END $$;--> statement-breakpoint
DO $$ BEGIN
  ALTER TABLE "quote_requests" ADD CONSTRAINT "quote_requests_corporate_user_id_corporate_users_id_fk" FOREIGN KEY ("corporate_user_id") REFERENCES "public"."corporate_users"("id") ON DELETE set null ON UPDATE no action;
EXCEPTION
  WHEN duplicate_object THEN NULL;
END $$;--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "corporate_users_email_key" ON "corporate_users" (lower("email"));--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "corporate_users_invite_token_key" ON "corporate_users" ("invite_token") WHERE "invite_token" IS NOT NULL;--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "corporate_users_account_idx" ON "corporate_users" ("corporate_account_id");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "corporate_user_sessions_user_idx" ON "corporate_user_sessions" ("user_id");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "quote_requests_corporate_user_idx" ON "quote_requests" ("corporate_user_id");--> statement-breakpoint
INSERT INTO "corporate_users" ("corporate_account_id", "name", "email", "phone", "position", "role", "password_hash", "password_set_at")
SELECT c."id", c."name", lower(c."email"), c."phone", c."position", 'company_admin', c."password_hash", c."password_set_at"
FROM "corporate_contacts" c
WHERE NOT EXISTS (
  SELECT 1 FROM "corporate_users" u WHERE lower(u."email") = lower(c."email")
);--> statement-breakpoint
INSERT INTO "corporate_users" ("corporate_account_id", "name", "email", "phone", "position", "role")
SELECT b."contact_id", b."name", lower(b."email"), b."phone", b."position", 'authorised_booker'
FROM "corporate_bookers" b
WHERE b."email" IS NOT NULL AND b."email" <> ''
  AND NOT EXISTS (
    SELECT 1 FROM "corporate_users" u WHERE lower(u."email") = lower(b."email")
  );
