ALTER TABLE "memberships" ADD COLUMN IF NOT EXISTS "invite_token_hash" char(64);--> statement-breakpoint
ALTER TABLE "memberships" ADD COLUMN IF NOT EXISTS "invite_token_expires_at" timestamp with time zone;
