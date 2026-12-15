-- Monthly starting cost and driver payout per car. Null starting cost keeps the fixed running cost.
CREATE TABLE IF NOT EXISTS "vehicle_month_costs" (
  "vehicle_id" text NOT NULL REFERENCES "vehicles"("id") ON DELETE CASCADE,
  "month" date NOT NULL,
  "starting_cost" numeric(12, 2),
  "driver_cost" numeric(12, 2),
  "updated_at" timestamp with time zone DEFAULT now() NOT NULL,
  CONSTRAINT "vehicle_month_costs_pkey" PRIMARY KEY ("vehicle_id", "month"),
  CONSTRAINT "vehicle_month_costs_month_first" CHECK ("month" = date_trunc('month', "month"::timestamp)::date),
  CONSTRAINT "vehicle_month_costs_nonneg" CHECK (("starting_cost" IS NULL OR "starting_cost" >= 0) AND ("driver_cost" IS NULL OR "driver_cost" >= 0))
);--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "vehicle_month_costs_month_idx" ON "vehicle_month_costs" ("month");
