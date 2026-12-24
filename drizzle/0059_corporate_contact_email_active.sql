ALTER TABLE "corporate_contacts" DROP CONSTRAINT IF EXISTS "corporate_contacts_email_unique";--> statement-breakpoint
DROP INDEX IF EXISTS "corporate_contacts_email_unique";--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "corporate_contacts_email_active_key" ON "corporate_contacts" (lower("email")) WHERE "archived_at" IS NULL;
