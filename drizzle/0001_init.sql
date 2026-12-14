CREATE TYPE "public"."actor_kind" AS ENUM('owner', 'agent');--> statement-breakpoint
CREATE TYPE "public"."comment_kind" AS ENUM('discussion', 'progress');--> statement-breakpoint
CREATE TYPE "public"."hold_kind" AS ENUM('parked', 'canceled');--> statement-breakpoint
CREATE TYPE "public"."item_priority" AS ENUM('urgent', 'high', 'medium', 'low', 'none');--> statement-breakpoint
CREATE TYPE "public"."item_status" AS ENUM('backlog', 'triaged', 'todo', 'in_progress', 'in_pr', 'in_review', 'live');--> statement-breakpoint
CREATE TYPE "public"."item_type" AS ENUM('bug', 'feature', 'improvement');--> statement-breakpoint
CREATE TYPE "public"."relation_kind" AS ENUM('blocks', 'related', 'duplicate');--> statement-breakpoint
CREATE TYPE "public"."work_state" AS ENUM('open', 'merged', 'closed');--> statement-breakpoint
CREATE TABLE "activity" (
	"id" uuid PRIMARY KEY NOT NULL,
	"item_id" uuid NOT NULL,
	"actor_kind" "actor_kind" NOT NULL,
	"actor_name" text NOT NULL,
	"actor_connection_id" uuid,
	"kind" text NOT NULL,
	"data" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "agent_connections" (
	"id" uuid PRIMARY KEY NOT NULL,
	"name" text NOT NULL,
	"oauth_client_id" text NOT NULL,
	"client_name" text NOT NULL,
	"approved_at" timestamp with time zone DEFAULT now() NOT NULL,
	"last_used_at" timestamp with time zone,
	"revoked_at" timestamp with time zone
);
--> statement-breakpoint
CREATE TABLE "comments" (
	"id" uuid PRIMARY KEY NOT NULL,
	"item_id" uuid NOT NULL,
	"kind" "comment_kind" NOT NULL,
	"body" text NOT NULL,
	"work_record_id" uuid,
	"author_kind" "actor_kind" NOT NULL,
	"author_name" text NOT NULL,
	"author_connection_id" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"edited_at" timestamp with time zone,
	"deleted_at" timestamp with time zone,
	"search" "tsvector" GENERATED ALWAYS AS (to_tsvector('english', coalesce("body", ''))) STORED
);
--> statement-breakpoint
CREATE TABLE "item_labels" (
	"item_id" uuid NOT NULL,
	"label_id" uuid NOT NULL,
	CONSTRAINT "item_labels_item_id_label_id_pk" PRIMARY KEY("item_id","label_id")
);
--> statement-breakpoint
CREATE TABLE "item_relations" (
	"id" uuid PRIMARY KEY NOT NULL,
	"from_item_id" uuid NOT NULL,
	"to_item_id" uuid NOT NULL,
	"kind" "relation_kind" NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "item_relations_not_self" CHECK ("item_relations"."from_item_id" <> "item_relations"."to_item_id")
);
--> statement-breakpoint
CREATE TABLE "items" (
	"id" uuid PRIMARY KEY NOT NULL,
	"project_id" uuid NOT NULL,
	"number" integer NOT NULL,
	"title" text NOT NULL,
	"description" text DEFAULT '' NOT NULL,
	"type" "item_type" NOT NULL,
	"priority" "item_priority" DEFAULT 'none' NOT NULL,
	"status" "item_status" DEFAULT 'backlog' NOT NULL,
	"parent_id" uuid,
	"hold_kind" "hold_kind",
	"hold_reason" text,
	"held_at" timestamp with time zone,
	"held_by_kind" "actor_kind",
	"held_by_name" text,
	"claimed_by" text,
	"claimed_at" timestamp with time zone,
	"claim_connection_id" uuid,
	"status_changed_at" timestamp with time zone DEFAULT now() NOT NULL,
	"revision" integer DEFAULT 1 NOT NULL,
	"created_by_kind" "actor_kind" NOT NULL,
	"created_by_name" text NOT NULL,
	"created_by_connection_id" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"search" "tsvector" GENERATED ALWAYS AS (setweight(to_tsvector('english', coalesce("title", '')), 'A') || setweight(to_tsvector('english', coalesce("description", '')), 'B')) STORED,
	CONSTRAINT "items_hold_consistent" CHECK (("items"."hold_kind" IS NULL) = ("items"."hold_reason" IS NULL)),
	CONSTRAINT "items_claim_consistent" CHECK (("items"."claimed_by" IS NULL) = ("items"."claimed_at" IS NULL)),
	CONSTRAINT "items_not_own_parent" CHECK ("items"."parent_id" IS DISTINCT FROM "items"."id")
);
--> statement-breakpoint
CREATE TABLE "labels" (
	"id" uuid PRIMARY KEY NOT NULL,
	"name" text NOT NULL,
	"color" text DEFAULT 'gray' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "projects" (
	"id" uuid PRIMARY KEY NOT NULL,
	"key" text NOT NULL,
	"name" text NOT NULL,
	"description" text DEFAULT '' NOT NULL,
	"repos" text[] DEFAULT '{}'::text[] NOT NULL,
	"next_number" integer DEFAULT 1 NOT NULL,
	"archived_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "projects_key_format" CHECK ("projects"."key" ~ '^[A-Z][A-Z0-9]{1,9}$')
);
--> statement-breakpoint
CREATE TABLE "questions" (
	"id" uuid PRIMARY KEY NOT NULL,
	"item_id" uuid NOT NULL,
	"number" integer NOT NULL,
	"body" text NOT NULL,
	"asked_by_kind" "actor_kind" NOT NULL,
	"asked_by_name" text NOT NULL,
	"asked_by_connection_id" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"answer" text,
	"answered_by_kind" "actor_kind",
	"answered_by_name" text,
	"answered_at" timestamp with time zone,
	"withdrawn_reason" text,
	"withdrawn_by_name" text,
	"withdrawn_at" timestamp with time zone,
	"search" "tsvector" GENERATED ALWAYS AS (to_tsvector('english', coalesce("body", '') || ' ' || coalesce("answer", ''))) STORED,
	CONSTRAINT "questions_answered_or_withdrawn" CHECK (NOT ("questions"."answer" IS NOT NULL AND "questions"."withdrawn_at" IS NOT NULL))
);
--> statement-breakpoint
CREATE TABLE "work_records" (
	"id" uuid PRIMARY KEY NOT NULL,
	"item_id" uuid NOT NULL,
	"repo" text NOT NULL,
	"branch" text NOT NULL,
	"pr_number" integer,
	"pr_url" text,
	"pr_title" text,
	"state" "work_state" DEFAULT 'open' NOT NULL,
	"stacked_on_id" uuid,
	"created_by_name" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "work_records_not_self_stacked" CHECK ("work_records"."stacked_on_id" IS DISTINCT FROM "work_records"."id")
);
--> statement-breakpoint
ALTER TABLE "activity" ADD CONSTRAINT "activity_item_id_items_id_fk" FOREIGN KEY ("item_id") REFERENCES "public"."items"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "activity" ADD CONSTRAINT "activity_actor_connection_id_agent_connections_id_fk" FOREIGN KEY ("actor_connection_id") REFERENCES "public"."agent_connections"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "comments" ADD CONSTRAINT "comments_item_id_items_id_fk" FOREIGN KEY ("item_id") REFERENCES "public"."items"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "comments" ADD CONSTRAINT "comments_work_record_id_work_records_id_fk" FOREIGN KEY ("work_record_id") REFERENCES "public"."work_records"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "comments" ADD CONSTRAINT "comments_author_connection_id_agent_connections_id_fk" FOREIGN KEY ("author_connection_id") REFERENCES "public"."agent_connections"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "item_labels" ADD CONSTRAINT "item_labels_item_id_items_id_fk" FOREIGN KEY ("item_id") REFERENCES "public"."items"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "item_labels" ADD CONSTRAINT "item_labels_label_id_labels_id_fk" FOREIGN KEY ("label_id") REFERENCES "public"."labels"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "item_relations" ADD CONSTRAINT "item_relations_from_item_id_items_id_fk" FOREIGN KEY ("from_item_id") REFERENCES "public"."items"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "item_relations" ADD CONSTRAINT "item_relations_to_item_id_items_id_fk" FOREIGN KEY ("to_item_id") REFERENCES "public"."items"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "items" ADD CONSTRAINT "items_project_id_projects_id_fk" FOREIGN KEY ("project_id") REFERENCES "public"."projects"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "items" ADD CONSTRAINT "items_parent_id_items_id_fk" FOREIGN KEY ("parent_id") REFERENCES "public"."items"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "items" ADD CONSTRAINT "items_claim_connection_id_agent_connections_id_fk" FOREIGN KEY ("claim_connection_id") REFERENCES "public"."agent_connections"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "items" ADD CONSTRAINT "items_created_by_connection_id_agent_connections_id_fk" FOREIGN KEY ("created_by_connection_id") REFERENCES "public"."agent_connections"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "questions" ADD CONSTRAINT "questions_item_id_items_id_fk" FOREIGN KEY ("item_id") REFERENCES "public"."items"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "questions" ADD CONSTRAINT "questions_asked_by_connection_id_agent_connections_id_fk" FOREIGN KEY ("asked_by_connection_id") REFERENCES "public"."agent_connections"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "work_records" ADD CONSTRAINT "work_records_item_id_items_id_fk" FOREIGN KEY ("item_id") REFERENCES "public"."items"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "work_records" ADD CONSTRAINT "work_records_stacked_on_id_work_records_id_fk" FOREIGN KEY ("stacked_on_id") REFERENCES "public"."work_records"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "activity_item_id_created_at_index" ON "activity" USING btree ("item_id","created_at");--> statement-breakpoint
CREATE INDEX "agent_connections_oauth_client_id_index" ON "agent_connections" USING btree ("oauth_client_id");--> statement-breakpoint
CREATE INDEX "comments_item_id_created_at_index" ON "comments" USING btree ("item_id","created_at");--> statement-breakpoint
CREATE INDEX "comments_search_idx" ON "comments" USING gin ("search");--> statement-breakpoint
CREATE INDEX "item_labels_label_id_index" ON "item_labels" USING btree ("label_id");--> statement-breakpoint
CREATE UNIQUE INDEX "item_relations_from_item_id_to_item_id_kind_index" ON "item_relations" USING btree ("from_item_id","to_item_id","kind");--> statement-breakpoint
CREATE INDEX "item_relations_to_item_id_index" ON "item_relations" USING btree ("to_item_id");--> statement-breakpoint
CREATE UNIQUE INDEX "items_project_id_number_index" ON "items" USING btree ("project_id","number");--> statement-breakpoint
CREATE INDEX "items_project_id_status_index" ON "items" USING btree ("project_id","status");--> statement-breakpoint
CREATE INDEX "items_parent_id_index" ON "items" USING btree ("parent_id");--> statement-breakpoint
CREATE INDEX "items_claimed_by_index" ON "items" USING btree ("claimed_by");--> statement-breakpoint
CREATE INDEX "items_search_idx" ON "items" USING gin ("search");--> statement-breakpoint
CREATE INDEX "items_title_trgm_idx" ON "items" USING gin ("title" gin_trgm_ops);--> statement-breakpoint
CREATE UNIQUE INDEX "labels_name_lower_idx" ON "labels" USING btree (lower("name"));--> statement-breakpoint
CREATE UNIQUE INDEX "projects_key_index" ON "projects" USING btree ("key");--> statement-breakpoint
CREATE UNIQUE INDEX "questions_item_id_number_index" ON "questions" USING btree ("item_id","number");--> statement-breakpoint
CREATE INDEX "questions_open_idx" ON "questions" USING btree ("item_id") WHERE "questions"."answer" IS NULL AND "questions"."withdrawn_at" IS NULL;--> statement-breakpoint
CREATE INDEX "questions_search_idx" ON "questions" USING gin ("search");--> statement-breakpoint
CREATE UNIQUE INDEX "work_records_repo_branch_index" ON "work_records" USING btree ("repo","branch");--> statement-breakpoint
CREATE UNIQUE INDEX "work_records_repo_pr_idx" ON "work_records" USING btree ("repo","pr_number") WHERE "work_records"."pr_number" IS NOT NULL;--> statement-breakpoint
CREATE INDEX "work_records_item_id_index" ON "work_records" USING btree ("item_id");--> statement-breakpoint
CREATE INDEX "work_records_stacked_on_id_index" ON "work_records" USING btree ("stacked_on_id");