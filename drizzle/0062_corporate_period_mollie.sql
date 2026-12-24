ALTER TABLE "corporate_period_invoices" ADD COLUMN IF NOT EXISTS "mollie_payment_id" text;
CREATE UNIQUE INDEX IF NOT EXISTS "corporate_period_invoices_mollie_key" ON "corporate_period_invoices" USING btree ("mollie_payment_id") WHERE "mollie_payment_id" IS NOT NULL;
