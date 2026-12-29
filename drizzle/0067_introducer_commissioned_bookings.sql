ALTER TABLE "introducer_invoices" ADD COLUMN IF NOT EXISTS "commissioned_booking_ids" jsonb NOT NULL DEFAULT '[]'::jsonb;
