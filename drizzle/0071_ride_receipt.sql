-- The ride receipt (ritbewijs) prints the licence plate, the start and end time and the distance of the ride. A booking
-- records none of them as driven, so they are filled automatically (lib/receipt/rules.ts) and the team can correct each
-- one here (client, 30 Dec 2026). Null: the automatic value is printed. Times are Dutch wall clock, like pickup_at. Idempotent.
ALTER TABLE "quote_requests" ADD COLUMN IF NOT EXISTS "receipt_plate" text;--> statement-breakpoint
ALTER TABLE "quote_requests" ADD COLUMN IF NOT EXISTS "receipt_start_at" timestamp;--> statement-breakpoint
ALTER TABLE "quote_requests" ADD COLUMN IF NOT EXISTS "receipt_end_at" timestamp;--> statement-breakpoint
ALTER TABLE "quote_requests" ADD COLUMN IF NOT EXISTS "receipt_distance_km" numeric(7, 1);--> statement-breakpoint
ALTER TABLE "quote_requests" DROP CONSTRAINT IF EXISTS "quote_requests_receipt_distance";--> statement-breakpoint
ALTER TABLE "quote_requests" ADD CONSTRAINT "quote_requests_receipt_distance" CHECK ("receipt_distance_km" is null or "receipt_distance_km" >= 0);
