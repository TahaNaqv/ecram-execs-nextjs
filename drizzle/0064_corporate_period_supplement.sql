ALTER TABLE "corporate_period_invoices" DROP CONSTRAINT IF EXISTS "corporate_period_invoices_period";
ALTER TABLE "corporate_period_invoices" ADD CONSTRAINT "corporate_period_invoices_period" CHECK ("period" ~ '^[0-9]{4}-[0-9]{2}(-[1-9][0-9]*)?$');
