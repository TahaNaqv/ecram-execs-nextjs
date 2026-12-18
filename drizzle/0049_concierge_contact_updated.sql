-- Contact fields on concierge chats. visitor_name / visitor_email were added in 0035;
-- contact_updated_at stamps when either value actually changes. All three are idempotent
-- so a database that already has the 0035 columns can take this migration cleanly.
ALTER TABLE "concierge_conversations" ADD COLUMN IF NOT EXISTS "visitor_name" text;--> statement-breakpoint
ALTER TABLE "concierge_conversations" ADD COLUMN IF NOT EXISTS "visitor_email" text;--> statement-breakpoint
ALTER TABLE "concierge_conversations" ADD COLUMN IF NOT EXISTS "contact_updated_at" timestamp with time zone;
