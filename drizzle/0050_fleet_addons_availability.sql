-- Coming soon and tow-bar compatibility live on each vehicle row.
-- Add-on availability, including the luggage trailer, lives on addons.
ALTER TABLE "vehicles" ADD COLUMN IF NOT EXISTS "coming_soon" boolean NOT NULL DEFAULT false;--> statement-breakpoint
ALTER TABLE "vehicles" ADD COLUMN IF NOT EXISTS "coming_soon_expected" text;--> statement-breakpoint
ALTER TABLE "vehicles" ADD COLUMN IF NOT EXISTS "can_tow_trailer" boolean NOT NULL DEFAULT true;--> statement-breakpoint

UPDATE "vehicles"
SET
  "coming_soon" = true,
  "coming_soon_expected" = CASE
    WHEN coalesce(settings.value ->> "vehicles"."id", settings.value ->> "vehicles"."model_key", '') ~* '^qa[0-9]+$' THEN NULL
    ELSE nullif(btrim(coalesce(settings.value ->> "vehicles"."id", settings.value ->> "vehicles"."model_key", '')), '')
  END,
  "updated_at" = now()
FROM "app_settings" AS settings
WHERE settings.key = 'coming_soon'
  AND jsonb_typeof(settings.value) = 'object'
  AND (
    settings.value ? "vehicles"."id"
    OR ("vehicles"."model_key" IS NOT NULL AND settings.value ? "vehicles"."model_key")
  );--> statement-breakpoint

UPDATE "vehicles"
SET "can_tow_trailer" = false, "updated_at" = now()
WHERE "model_key" = 'audi' OR "id" = 'audi';--> statement-breakpoint

CREATE TABLE IF NOT EXISTS "addons" (
  "key" text PRIMARY KEY,
  "name" text NOT NULL,
  "availability" text NOT NULL DEFAULT 'available',
  "coming_soon_expected" text,
  "updated_at" timestamp with time zone NOT NULL DEFAULT now()
);--> statement-breakpoint

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'addons_availability_known'
      AND conrelid = 'public.addons'::regclass
  ) THEN
    ALTER TABLE "addons"
      ADD CONSTRAINT "addons_availability_known"
      CHECK ("availability" IN ('available', 'unavailable', 'coming_soon'));
  END IF;
END $$;--> statement-breakpoint

INSERT INTO "addons" ("key", "name", "availability", "coming_soon_expected")
SELECT stock.key,
  CASE stock.key
    WHEN 'champagne' THEN 'Champagne'
    WHEN 'chocolates' THEN 'Chocolates'
    WHEN 'flowers' THEN 'Flowers'
    WHEN 'newspapers' THEN 'Newspapers'
    ELSE initcap(replace(stock.key, '_', ' '))
  END,
  'available',
  NULL
FROM "addon_stock" AS stock
ON CONFLICT ("key") DO NOTHING;--> statement-breakpoint

INSERT INTO "addons" ("key", "name", "availability", "coming_soon_expected")
SELECT
  'trailer',
  coalesce(nullif(btrim(trailer.name), ''), 'Luggage trailer'),
  CASE
    WHEN settings.value IS NOT NULL
      AND jsonb_typeof(settings.value) = 'object'
      AND (settings.value ? 'trailer' OR settings.value ? coalesce(trailer.model_key, ''))
      THEN 'coming_soon'
    WHEN trailer.status IS NOT NULL AND trailer.status <> 'available' THEN 'unavailable'
    ELSE 'available'
  END,
  CASE
    WHEN coalesce(settings.value ->> 'trailer', settings.value ->> coalesce(trailer.model_key, ''), '') ~* '^qa[0-9]+$' THEN NULL
    ELSE nullif(btrim(coalesce(settings.value ->> 'trailer', settings.value ->> coalesce(trailer.model_key, ''), '')), '')
  END
FROM (SELECT 1) AS seed
LEFT JOIN "vehicles" AS trailer
  ON trailer.id = 'trailer' OR trailer.model_key = 'trailer'
LEFT JOIN "app_settings" AS settings
  ON settings.key = 'coming_soon'
ON CONFLICT ("key") DO NOTHING;--> statement-breakpoint

DELETE FROM "vehicles"
WHERE "id" = 'trailer'
   OR "model_key" = 'trailer'
   OR "id" = 'audi_e_tron_gt_demo';--> statement-breakpoint

UPDATE "app_settings"
SET
  "value" = coalesce((
    SELECT jsonb_object_agg(entry.key, entry.value)
    FROM jsonb_each_text("app_settings"."value") AS entry
    WHERE entry.key <> 'trailer'
      AND entry.key <> 'audi_e_tron_gt_demo'
      AND EXISTS (
        SELECT 1 FROM "vehicles"
        WHERE "vehicles"."id" = entry.key OR "vehicles"."model_key" = entry.key
      )
  ), '{}'::jsonb),
  "updated_at" = now()
WHERE "key" = 'coming_soon'
  AND jsonb_typeof("value") = 'object';
