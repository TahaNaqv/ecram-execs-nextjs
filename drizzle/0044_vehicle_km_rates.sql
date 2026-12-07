-- Per-vehicle kilometre allowance (included km per booked hour) and extra-kilometre rates (euro cents per km).
ALTER TABLE "vehicles" ADD COLUMN IF NOT EXISTS "included_km_per_hour" integer;--> statement-breakpoint
ALTER TABLE "vehicles" ADD COLUMN IF NOT EXISTS "corporate_rate_per_km" integer;--> statement-breakpoint
ALTER TABLE "vehicles" ADD COLUMN IF NOT EXISTS "public_rate_per_km" integer;--> statement-breakpoint
ALTER TABLE "vehicles" DROP CONSTRAINT IF EXISTS "vehicles_included_km_nonneg";--> statement-breakpoint
ALTER TABLE "vehicles" ADD CONSTRAINT "vehicles_included_km_nonneg" CHECK ("included_km_per_hour" is null or "included_km_per_hour" >= 0);--> statement-breakpoint
ALTER TABLE "vehicles" DROP CONSTRAINT IF EXISTS "vehicles_km_rates_nonneg";--> statement-breakpoint
ALTER TABLE "vehicles" ADD CONSTRAINT "vehicles_km_rates_nonneg" CHECK (("corporate_rate_per_km" is null or "corporate_rate_per_km" >= 0) and ("public_rate_per_km" is null or "public_rate_per_km" >= 0));
