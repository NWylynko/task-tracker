CREATE TYPE "public"."project_ordering" AS ENUM('priority', 'rank');--> statement-breakpoint
ALTER TABLE "items" ADD COLUMN "rank" numeric;--> statement-breakpoint
ALTER TABLE "projects" ADD COLUMN "ordering" "project_ordering" DEFAULT 'priority' NOT NULL;--> statement-breakpoint
CREATE UNIQUE INDEX "items_project_id_rank_idx" ON "items" USING btree ("project_id","rank") WHERE "items"."rank" IS NOT NULL;