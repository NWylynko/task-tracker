CREATE TABLE "item_links" (
	"id" uuid PRIMARY KEY NOT NULL,
	"item_id" uuid NOT NULL,
	"url" text NOT NULL,
	"title" text,
	"added_by_kind" "actor_kind" NOT NULL,
	"added_by_name" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"search" "tsvector" GENERATED ALWAYS AS (setweight(to_tsvector('simple', regexp_replace(coalesce("url", ''), '[^[:alnum:]]+', ' ', 'g') || ' ' || coalesce("title", '')), 'C')) STORED,
	CONSTRAINT "item_links_https" CHECK ("item_links"."url" like 'https://%')
);
--> statement-breakpoint
ALTER TABLE "item_links" ADD CONSTRAINT "item_links_item_id_items_id_fk" FOREIGN KEY ("item_id") REFERENCES "public"."items"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "item_links_item_id_url_index" ON "item_links" USING btree ("item_id","url");--> statement-breakpoint
CREATE INDEX "item_links_search_idx" ON "item_links" USING gin ("search");