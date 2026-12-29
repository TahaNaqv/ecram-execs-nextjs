ALTER TABLE "corporate_period_invoices" ADD COLUMN IF NOT EXISTS "attempt_count" integer NOT NULL DEFAULT 0;
