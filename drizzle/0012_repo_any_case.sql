-- Records whose repo differs only in case are about the same branch (TT-41).
-- On one ticket, with at most one PR between them, they become one record: the
-- first with the PR, or else the oldest. It is merged if any of them was, and
-- otherwise keeps the latest state. Progress updates and stacks move to it.
DO $$
DECLARE
	same record;
BEGIN
	FOR same IN
		SELECT array_agg("id" ORDER BY ("pr_number" IS NULL), "created_at", "id") AS "ids"
		FROM "work_records"
		GROUP BY lower("repo"), "branch", "item_id"
		HAVING count(*) > 1 AND count(DISTINCT "pr_number") <= 1
	LOOP
		UPDATE "comments" SET "work_record_id" = same."ids"[1]
		WHERE "work_record_id" = ANY (same."ids"[2:]);
		UPDATE "work_records" SET "stacked_on_id" = same."ids"[1]
		WHERE "stacked_on_id" = ANY (same."ids"[2:]) AND "id" <> ALL (same."ids");
		UPDATE "work_records" AS "kept" SET
			"state" = "all"."state",
			"pr_url" = coalesce("kept"."pr_url", "all"."pr_url"),
			"pr_title" = coalesce("kept"."pr_title", "all"."pr_title"),
			"stacked_on_id" = "all"."stacked_on_id",
			"created_at" = "all"."created_at",
			"updated_at" = "all"."updated_at"
		FROM (
			SELECT
				CASE WHEN bool_or("state" = 'merged') THEN 'merged'
					ELSE (array_agg("state" ORDER BY "updated_at" DESC))[1] END AS "state",
				(array_agg("pr_url" ORDER BY "updated_at" DESC) FILTER (WHERE "pr_url" IS NOT NULL))[1] AS "pr_url",
				(array_agg("pr_title" ORDER BY "updated_at" DESC) FILTER (WHERE "pr_title" IS NOT NULL))[1] AS "pr_title",
				(array_agg("stacked_on_id" ORDER BY "updated_at" DESC) FILTER (WHERE "stacked_on_id" <> ALL (same."ids")))[1] AS "stacked_on_id",
				min("created_at") AS "created_at",
				max("updated_at") AS "updated_at"
			FROM "work_records" WHERE "id" = ANY (same."ids")
		) AS "all"
		WHERE "kept"."id" = same."ids"[1];
		DELETE FROM "work_records" WHERE "id" = ANY (same."ids"[2:]);
	END LOOP;
END $$;--> statement-breakpoint
-- What is left has two PRs, or is on two tickets. Every record stays, with its
-- PR and state: the latest keeps the branch name, and the others get a note
-- after theirs (Git allows no spaces in a branch name, so it can't be taken).
UPDATE "work_records" SET "branch" = "work_records"."branch" || ' (older record ' || ("ranked"."place" - 1) || ')'
FROM (
	SELECT "id", row_number() OVER (PARTITION BY lower("repo"), "branch" ORDER BY "updated_at" DESC, "created_at" DESC, "id") AS "place"
	FROM "work_records"
) AS "ranked"
WHERE "ranked"."id" = "work_records"."id" AND "ranked"."place" > 1;--> statement-breakpoint
-- One PR under two branches or tickets: it has one state, and the latest record
-- keeps the number. The others keep its URL and title.
UPDATE "work_records" SET "state" = 'merged'
WHERE "pr_number" IS NOT NULL AND EXISTS (
	SELECT 1 FROM "work_records" AS "other"
	WHERE lower("other"."repo") = lower("work_records"."repo")
		AND "other"."pr_number" = "work_records"."pr_number"
		AND "other"."state" = 'merged'
);--> statement-breakpoint
UPDATE "work_records" SET "pr_number" = NULL
FROM (
	SELECT "id", row_number() OVER (PARTITION BY lower("repo"), "pr_number" ORDER BY "updated_at" DESC, "created_at" DESC, "id") AS "place"
	FROM "work_records" WHERE "pr_number" IS NOT NULL
) AS "ranked"
WHERE "ranked"."id" = "work_records"."id" AND "ranked"."place" > 1;--> statement-breakpoint
DROP INDEX "work_records_repo_branch_index";--> statement-breakpoint
DROP INDEX "work_records_repo_pr_idx";--> statement-breakpoint
CREATE UNIQUE INDEX "work_records_repo_branch_idx" ON "work_records" USING btree (lower("repo"),"branch");--> statement-breakpoint
CREATE UNIQUE INDEX "work_records_repo_pr_idx" ON "work_records" USING btree (lower("repo"),"pr_number") WHERE "work_records"."pr_number" IS NOT NULL;