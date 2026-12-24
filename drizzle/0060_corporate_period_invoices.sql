CREATE TABLE IF NOT EXISTS "corporate_period_invoices" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"corporate_account_id" uuid NOT NULL,
	"period" text NOT NULL,
	"reference" text NOT NULL,
	"moneybird_id" text,
	"number" text,
	"state" text DEFAULT 'draft' NOT NULL,
	"total_cents" integer,
	"url" text,
	"payment_url" text,
	"last_error" text,
	"sent_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conrelid = 'public.corporate_period_invoices'::regclass
      AND contype = 'f'
  ) THEN
    ALTER TABLE "corporate_period_invoices"
      ADD CONSTRAINT "corporate_period_invoices_account_fk"
      FOREIGN KEY ("corporate_account_id") REFERENCES "public"."corporate_contacts"("id")
      ON DELETE cascade ON UPDATE no action;
  END IF;
END $$;
--> statement-breakpoint
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'corporate_period_invoices_period'
      AND conrelid = 'public.corporate_period_invoices'::regclass
  ) THEN
    ALTER TABLE "corporate_period_invoices"
      ADD CONSTRAINT "corporate_period_invoices_period"
      CHECK ("period" ~ '^[0-9]{4}-[0-9]{2}$');
  END IF;
END $$;
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "corporate_period_invoices_account_period_key" ON "corporate_period_invoices" USING btree ("corporate_account_id","period");
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "corporate_period_invoices_moneybird_key" ON "corporate_period_invoices" USING btree ("moneybird_id") WHERE "moneybird_id" IS NOT NULL;
