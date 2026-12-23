ALTER TABLE "items" ADD COLUMN "claim_session_url" text;--> statement-breakpoint
ALTER TABLE "items" ADD COLUMN "claim_session_claimed_at" timestamp with time zone;