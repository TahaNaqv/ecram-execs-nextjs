ALTER TABLE "corporate_contacts" ADD COLUMN IF NOT EXISTS "suspended_at" timestamp with time zone;
--> statement-breakpoint
UPDATE "corporate_contacts"
SET "suspended_at" = "locked_until"
WHERE "suspended_at" IS NULL
  AND "locked_until" IS NOT NULL
  AND "locked_until" > now()
  AND "archived_at" IS NULL;
--> statement-breakpoint
ALTER TABLE "corporate_challenges" ADD COLUMN IF NOT EXISTS "corporate_user_id" uuid;
--> statement-breakpoint
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'corporate_challenges_corporate_user_id_corporate_users_id_fk'
  ) THEN
    ALTER TABLE "corporate_challenges"
      ADD CONSTRAINT "corporate_challenges_corporate_user_id_corporate_users_id_fk"
      FOREIGN KEY ("corporate_user_id") REFERENCES "corporate_users"("id") ON DELETE SET NULL;
  END IF;
END $$;
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "corporate_challenges_user_idx" ON "corporate_challenges" ("corporate_user_id");
