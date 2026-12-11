ALTER TABLE "vehicles" ADD COLUMN IF NOT EXISTS "electric_range" text;--> statement-breakpoint
ALTER TABLE "vehicles" ADD COLUMN IF NOT EXISTS "min_booking_hours" integer;--> statement-breakpoint
ALTER TABLE "vehicles" ADD COLUMN IF NOT EXISTS "max_booking_hours" integer;--> statement-breakpoint
ALTER TABLE "vehicles" ADD COLUMN IF NOT EXISTS "luxury_features" text;--> statement-breakpoint
ALTER TABLE "vehicles" ADD COLUMN IF NOT EXISTS "luggage_description" text;--> statement-breakpoint
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'vehicles_booking_hours'
      AND conrelid = 'public.vehicles'::regclass
  ) THEN
    ALTER TABLE "vehicles"
      ADD CONSTRAINT "vehicles_booking_hours"
      CHECK (
        ("min_booking_hours" is null or "min_booking_hours" between 1 and 72)
        and ("max_booking_hours" is null or "max_booking_hours" between 1 and 72)
        and ("min_booking_hours" is null or "max_booking_hours" is null or "min_booking_hours" <= "max_booking_hours")
      );
  END IF;
END $$;
