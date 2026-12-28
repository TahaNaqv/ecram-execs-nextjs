CREATE UNIQUE INDEX IF NOT EXISTS "corporate_users_email_live_key" ON "corporate_users" (lower("email")) WHERE "status" <> 'removed';
