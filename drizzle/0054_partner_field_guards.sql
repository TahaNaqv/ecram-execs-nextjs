ALTER TABLE "introducers" ADD COLUMN IF NOT EXISTS "invite_sent_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "corporate_users" ADD COLUMN IF NOT EXISTS "invite_sent_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "corporate_users" ADD COLUMN IF NOT EXISTS "status" text;--> statement-breakpoint
UPDATE "corporate_users" SET "status" = CASE
  WHEN "active" = false THEN 'suspended'
  WHEN "password_hash" IS NULL THEN 'invited'
  ELSE 'active'
END
WHERE "status" IS NULL;--> statement-breakpoint
ALTER TABLE "corporate_users" ALTER COLUMN "status" SET DEFAULT 'invited';--> statement-breakpoint
ALTER TABLE "corporate_users" ALTER COLUMN "status" SET NOT NULL;--> statement-breakpoint
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'corporate_users_status_known'
      AND conrelid = 'public.corporate_users'::regclass
  ) THEN
    ALTER TABLE "corporate_users"
      ADD CONSTRAINT "corporate_users_status_known" CHECK ("status" IN ('invited', 'active', 'suspended'));
  END IF;
END $$;--> statement-breakpoint
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'introducer_companies_first_booking'
      AND conrelid = 'public.introducer_companies'::regclass
  ) THEN
    ALTER TABLE "introducer_companies"
      ADD CONSTRAINT "introducer_companies_first_booking"
      CHECK ("first_completed_booking_date" IS NULL OR "first_completed_booking_date" >= "date_of_introduction");
  END IF;
END $$;--> statement-breakpoint
CREATE OR REPLACE FUNCTION introducer_invoices_lock_financials()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  IF OLD.status IN ('approved', 'paid') AND (
    NEW.invoice_number IS DISTINCT FROM OLD.invoice_number
    OR NEW.line_items IS DISTINCT FROM OLD.line_items
    OR NEW.subtotal_ex_vat IS DISTINCT FROM OLD.subtotal_ex_vat
    OR NEW.vat_rate IS DISTINCT FROM OLD.vat_rate
    OR NEW.vat_amount IS DISTINCT FROM OLD.vat_amount
    OR NEW.total_inc_vat IS DISTINCT FROM OLD.total_inc_vat
    OR NEW.due_date IS DISTINCT FROM OLD.due_date
  ) THEN
    RAISE EXCEPTION 'Approved or paid introducer invoices cannot change financial fields';
  END IF;
  RETURN NEW;
END;
$$;--> statement-breakpoint
DROP TRIGGER IF EXISTS introducer_invoices_lock_financials ON "introducer_invoices";--> statement-breakpoint
CREATE TRIGGER introducer_invoices_lock_financials
BEFORE UPDATE ON "introducer_invoices"
FOR EACH ROW
EXECUTE PROCEDURE introducer_invoices_lock_financials();
