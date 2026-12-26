-- Which tickets the Start button started an agent on (TT-86). Only adds a table
-- and its enum; nothing that exists changes.
-- Previous version: still runs
CREATE TYPE "public"."agent_start_state" AS ENUM('sending', 'unanswered', 'starting', 'queued', 'running', 'failed');--> statement-breakpoint
CREATE TABLE "agent_starts" (
	"id" uuid PRIMARY KEY NOT NULL,
	"item_id" uuid NOT NULL,
	"state" "agent_start_state" NOT NULL,
	"agent" text,
	"error" text,
	"failures" integer DEFAULT 0 NOT NULL,
	"sent_at" timestamp with time zone DEFAULT now() NOT NULL,
	"finished_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "agent_starts" ADD CONSTRAINT "agent_starts_item_id_items_id_fk" FOREIGN KEY ("item_id") REFERENCES "public"."items"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "agent_starts_unfinished_idx" ON "agent_starts" USING btree ("item_id") WHERE "agent_starts"."finished_at" IS NULL;