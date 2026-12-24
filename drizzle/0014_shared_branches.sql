-- One branch or PR can be on several tickets (TT-75). Only adds a table and a
-- view; no existing record changes. The version before shows a shared branch on
-- its first ticket only.
-- Previous version: still runs
CREATE TABLE "work_record_more_items" (
	"work_record_id" uuid NOT NULL,
	"item_id" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "work_record_more_items_work_record_id_item_id_pk" PRIMARY KEY("work_record_id","item_id")
);
--> statement-breakpoint
ALTER TABLE "work_record_more_items" ADD CONSTRAINT "work_record_more_items_work_record_id_work_records_id_fk" FOREIGN KEY ("work_record_id") REFERENCES "public"."work_records"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "work_record_more_items" ADD CONSTRAINT "work_record_more_items_item_id_items_id_fk" FOREIGN KEY ("item_id") REFERENCES "public"."items"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "work_record_more_items_item_id_index" ON "work_record_more_items" USING btree ("item_id");--> statement-breakpoint
CREATE VIEW "public"."work_record_items" AS (select "id" as "work_record_id", "item_id", "created_at" as "added_at" from "work_records" union all select "work_record_id", "item_id", "created_at" as "added_at" from "work_record_more_items");