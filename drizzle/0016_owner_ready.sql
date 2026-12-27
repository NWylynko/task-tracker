-- What the owner's ticket waits for, and the day it can be done from (TT-93).
-- Only adds two empty columns. The version before ignores them, so it still
-- lists and counts the tickets that wait.
-- Previous version: still runs
ALTER TABLE "items" ADD COLUMN "waiting_for" text;--> statement-breakpoint
ALTER TABLE "items" ADD COLUMN "ready_on" date;