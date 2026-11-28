-- Close protection companies (the client, 28 Nov 2026): who protects the guests on a booking with close protection.
CREATE TABLE IF NOT EXISTS "protection_companies" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "name" text NOT NULL,
  "contact_name" text,
  "email" text,
  "phone" text,
  "notes" text,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL
);--> statement-breakpoint
ALTER TABLE "quote_requests" ADD COLUMN IF NOT EXISTS "protection_company_id" uuid;--> statement-breakpoint
DO $$ BEGIN
  ALTER TABLE "quote_requests" ADD CONSTRAINT "quote_requests_protection_company_id_fk" FOREIGN KEY ("protection_company_id") REFERENCES "protection_companies"("id") ON DELETE SET NULL;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "quote_requests_protection_company_idx" ON "quote_requests" ("protection_company_id");
