ALTER TABLE "questions" ADD COLUMN "options" text[] DEFAULT '{}'::text[] NOT NULL;--> statement-breakpoint
ALTER TABLE "questions" ADD COLUMN "recommended" integer;--> statement-breakpoint
ALTER TABLE "questions" ADD CONSTRAINT "questions_recommended_is_an_option" CHECK ("questions"."recommended" IS NULL OR "questions"."recommended" BETWEEN 1 AND cardinality("questions"."options"));