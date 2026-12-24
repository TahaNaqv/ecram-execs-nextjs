ALTER TABLE "corporate_users" DROP CONSTRAINT IF EXISTS "corporate_users_status_known";--> statement-breakpoint
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'corporate_users_status_known'
      AND conrelid = 'public.corporate_users'::regclass
  ) THEN
    ALTER TABLE "corporate_users"
      ADD CONSTRAINT "corporate_users_status_known"
      CHECK ("status" IN ('invited', 'active', 'suspended', 'removed'));
  END IF;
END $$;
