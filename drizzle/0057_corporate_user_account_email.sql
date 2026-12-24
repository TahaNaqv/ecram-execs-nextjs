DROP INDEX IF EXISTS "corporate_users_email_key";--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "corporate_users_account_email_key" ON "corporate_users" ("corporate_account_id", lower("email"));
