CREATE TYPE "public"."introducer_account_status" AS ENUM('active', 'terminated');--> statement-breakpoint
CREATE TYPE "public"."introducer_invoice_status" AS ENUM('in_progress', 'pending_review', 'discrepancy_reported', 'approved', 'paid');--> statement-breakpoint
CREATE TYPE "public"."introducer_type" AS ENUM('individual', 'company');--> statement-breakpoint
CREATE TYPE "public"."introducer_vat_status" AS ENUM('nl_21', 'eu_reverse_charge', 'non_vat');--> statement-breakpoint
ALTER TABLE "introducers" ADD COLUMN "introducer_type" "introducer_type";--> statement-breakpoint
ALTER TABLE "introducers" ADD COLUMN "legal_name" text;--> statement-breakpoint
ALTER TABLE "introducers" ADD COLUMN "title_position" text;--> statement-breakpoint
ALTER TABLE "introducers" ADD COLUMN "company_name" text;--> statement-breakpoint
ALTER TABLE "introducers" ADD COLUMN "registration_number" text;--> statement-breakpoint
ALTER TABLE "introducers" ADD COLUMN "vat_number" text;--> statement-breakpoint
ALTER TABLE "introducers" ADD COLUMN "vat_status" "introducer_vat_status";--> statement-breakpoint
ALTER TABLE "introducers" ADD COLUMN "legal_billing_address" text;--> statement-breakpoint
ALTER TABLE "introducers" ADD COLUMN "country" text;--> statement-breakpoint
ALTER TABLE "introducers" ADD COLUMN "account_holder_name" text;--> statement-breakpoint
ALTER TABLE "introducers" ADD COLUMN "bank_name" text;--> statement-breakpoint
ALTER TABLE "introducers" ADD COLUMN "bank_address" text;--> statement-breakpoint
ALTER TABLE "introducers" ADD COLUMN "bank_country" text;--> statement-breakpoint
ALTER TABLE "introducers" ADD COLUMN "iban" text;--> statement-breakpoint
ALTER TABLE "introducers" ADD COLUMN "bic_swift" text;--> statement-breakpoint
ALTER TABLE "introducers" ADD COLUMN "currency" text DEFAULT 'EUR' NOT NULL;--> statement-breakpoint
ALTER TABLE "introducers" ADD COLUMN "payment_reference" text;--> statement-breakpoint
ALTER TABLE "introducers" ADD COLUMN "agreement_effective_date" date;--> statement-breakpoint
ALTER TABLE "introducers" ADD COLUMN "agreement_pdf_url" text;--> statement-breakpoint
ALTER TABLE "introducers" ADD COLUMN "status" "introducer_account_status" DEFAULT 'active' NOT NULL;--> statement-breakpoint
ALTER TABLE "introducers" ADD COLUMN "invite_token" text;--> statement-breakpoint
ALTER TABLE "introducers" ADD COLUMN "invite_token_expires_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "introducers" ADD COLUMN "password_hash" text;--> statement-breakpoint
ALTER TABLE "introducers" ADD COLUMN "password_set_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "introducers" ADD COLUMN "failed_logins" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "introducers" ADD COLUMN "locked_until" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "introducers" ADD COLUMN "last_login_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "introducers" ADD COLUMN "updated_at" timestamp with time zone DEFAULT now() NOT NULL;--> statement-breakpoint
CREATE TABLE "introducer_companies" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"introducer_id" uuid NOT NULL,
	"corporate_account_id" uuid NOT NULL,
	"date_of_introduction" date NOT NULL,
	"first_completed_booking_date" date,
	"schedule_a_pdf_url" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "introducer_invoices" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"invoice_number" text NOT NULL,
	"introducer_id" uuid NOT NULL,
	"billing_period_start" date NOT NULL,
	"billing_period_end" date NOT NULL,
	"line_items" jsonb NOT NULL,
	"subtotal_ex_vat" integer NOT NULL,
	"vat_rate" integer NOT NULL,
	"vat_amount" integer NOT NULL,
	"total_inc_vat" integer NOT NULL,
	"status" "introducer_invoice_status" DEFAULT 'pending_review' NOT NULL,
	"review_deadline_at" timestamp with time zone,
	"approved_at" timestamp with time zone,
	"due_date" date,
	"moneybird_sent_at" timestamp with time zone,
	"paid_at" timestamp with time zone,
	"pdf_url" text,
	"discrepancy_note" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "introducer_invoices_vat_rate" CHECK ("introducer_invoices"."vat_rate" in (0, 21))
);
--> statement-breakpoint
CREATE TABLE "introducer_sessions" (
	"id" text PRIMARY KEY NOT NULL,
	"introducer_id" uuid NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "introducer_companies" ADD CONSTRAINT "introducer_companies_introducer_id_introducers_id_fk" FOREIGN KEY ("introducer_id") REFERENCES "public"."introducers"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "introducer_companies" ADD CONSTRAINT "introducer_companies_corporate_account_id_corporate_contacts_id_fk" FOREIGN KEY ("corporate_account_id") REFERENCES "public"."corporate_contacts"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "introducer_invoices" ADD CONSTRAINT "introducer_invoices_introducer_id_introducers_id_fk" FOREIGN KEY ("introducer_id") REFERENCES "public"."introducers"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "introducer_sessions" ADD CONSTRAINT "introducer_sessions_introducer_id_introducers_id_fk" FOREIGN KEY ("introducer_id") REFERENCES "public"."introducers"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "introducer_companies_account_key" ON "introducer_companies" USING btree ("corporate_account_id");--> statement-breakpoint
CREATE INDEX "introducer_companies_introducer_idx" ON "introducer_companies" USING btree ("introducer_id");--> statement-breakpoint
CREATE UNIQUE INDEX "introducer_invoices_number_key" ON "introducer_invoices" USING btree ("invoice_number");--> statement-breakpoint
CREATE UNIQUE INDEX "introducer_invoices_period_key" ON "introducer_invoices" USING btree ("introducer_id","billing_period_start");--> statement-breakpoint
CREATE INDEX "introducer_invoices_status_idx" ON "introducer_invoices" USING btree ("status","review_deadline_at");--> statement-breakpoint
CREATE INDEX "introducer_invoices_introducer_idx" ON "introducer_invoices" USING btree ("introducer_id","billing_period_start");--> statement-breakpoint
CREATE INDEX "introducer_sessions_introducer_idx" ON "introducer_sessions" USING btree ("introducer_id");--> statement-breakpoint
CREATE UNIQUE INDEX "introducers_invite_token_key" ON "introducers" USING btree ("invite_token") WHERE "introducers"."invite_token" is not null;--> statement-breakpoint
CREATE INDEX "introducers_status_idx" ON "introducers" USING btree ("status");--> statement-breakpoint
ALTER TABLE "introducers" ADD CONSTRAINT "introducers_currency" CHECK ("introducers"."currency" = 'EUR');--> statement-breakpoint
UPDATE "introducers"
SET
  "legal_name" = COALESCE("legal_name", "name"),
  "company_name" = COALESCE("company_name", "company"),
  "introducer_type" = COALESCE("introducer_type", CASE WHEN NULLIF(BTRIM(COALESCE("company", '')), '') IS NULL THEN 'individual'::"introducer_type" ELSE 'company'::"introducer_type" END),
  "status" = CASE WHEN "active" THEN 'active'::"introducer_account_status" ELSE 'terminated'::"introducer_account_status" END,
  "agreement_effective_date" = COALESCE("agreement_effective_date", "start_date"),
  "country" = COALESCE("country", 'NL'),
  "currency" = 'EUR';--> statement-breakpoint
INSERT INTO "introducer_companies" ("introducer_id", "corporate_account_id", "date_of_introduction", "first_completed_booking_date")
SELECT
  c."introducer_id",
  c."id",
  COALESCE(c."created_at" AT TIME ZONE 'Europe/Amsterdam', now() AT TIME ZONE 'Europe/Amsterdam')::date,
  (
    SELECT MIN(COALESCE(q."pickup_at"::date, (q."created_at" AT TIME ZONE 'Europe/Amsterdam')::date))
    FROM "quote_requests" q
    WHERE q."corporate_contact_id" = c."id"
      AND q."status" = 'completed'
      AND q."declined_at" IS NULL
  )
FROM "corporate_contacts" c
WHERE c."introducer_id" IS NOT NULL
ON CONFLICT ("corporate_account_id") DO NOTHING;
