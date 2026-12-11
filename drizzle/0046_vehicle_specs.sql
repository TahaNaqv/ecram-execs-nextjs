ALTER TABLE "vehicles" ALTER COLUMN "ev_range_km" DROP NOT NULL;--> statement-breakpoint
ALTER TABLE "vehicles" ALTER COLUMN "ev_range_km" DROP DEFAULT;--> statement-breakpoint
ALTER TABLE "vehicles" ADD COLUMN IF NOT EXISTS "amenities" jsonb DEFAULT '[]'::jsonb NOT NULL;--> statement-breakpoint
UPDATE "vehicles" SET "name" = regexp_replace("name", 'preimium', 'PREMIUM', 'gi') WHERE "name" ~* 'preimium';
