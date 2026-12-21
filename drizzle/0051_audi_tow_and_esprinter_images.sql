-- Databases that already ran 0050 had the Audi tow bar switched off. Fresh setups keep it on in 0050; this restores it.
UPDATE "vehicles"
SET "can_tow_trailer" = true, "updated_at" = now()
WHERE "id" = 'audi' OR "model_key" = 'audi';--> statement-breakpoint

-- Public eSprinter photographs live on the vehicle row, the same way the other printed models store theirs,
-- so the admin Photographs gallery can show, reorder, and replace them. Rows that already have photos are left alone.
UPDATE "vehicles"
SET
  "images" = '[
    "/assets/Black_van_studio_render_1f48a4a8.jpg",
    "/assets/Sprinter_van_studio_render_5ce5b996.jpg",
    "/assets/Black_high-roof_Sprinter_van_022d1a11.jpg",
    "/assets/Studio_render_of_black_van_3e9c41b4.jpg",
    "/assets/esprinter-interior-16-seats-showroom.jpg",
    "/assets/Black_Sprinter_van_studio_render_00dc9925.jpg"
  ]'::jsonb,
  "updated_at" = now()
WHERE ("id" = 'mercedes_esprinter' OR "model_key" = 'mercedes_esprinter')
  AND (
    "images" IS NULL
    OR jsonb_typeof("images") <> 'array'
    OR jsonb_array_length("images") = 0
  );
