import { randomBytes } from "node:crypto";
import { cp, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import postgres from "postgres";
import { afterAll, beforeAll, expect, inject, it } from "vitest";
import { runMigrations } from "../../scripts/migrate";

/** TT-41: existing records that differ only in their repo's case. */

const MIGRATIONS = path.resolve(import.meta.dirname, "../../drizzle");
const name = `tracker_test_${randomBytes(6).toString("hex")}`;
const adminUrl = inject("adminDatabaseUrl");
const url = Object.assign(new URL(adminUrl), {
  pathname: `/${name}`,
}).toString();
const quiet = { max: 1, onnotice: () => undefined };
let before: string;
let sql: postgres.Sql;

beforeAll(async () => {
  const admin = postgres(adminUrl, quiet);
  await admin.unsafe(`CREATE DATABASE ${name}`);
  await admin.end();
  // The migrations up to the one under test.
  before = await mkdtemp(path.join(tmpdir(), "migrations-"));
  await cp(MIGRATIONS, before, { recursive: true });
  const file = path.join(before, "meta", "_journal.json");
  const journal = JSON.parse(await readFile(file, "utf8")) as {
    entries: { tag: string }[];
  };
  const at = journal.entries.findIndex(
    (entry) => entry.tag === "0012_repo_any_case",
  );
  expect(at).toBeGreaterThan(0);
  journal.entries = journal.entries.slice(0, at);
  await writeFile(file, JSON.stringify(journal));
  await runMigrations(url, before);
  sql = postgres(url, quiet);
});

afterAll(async () => {
  await sql.end();
  await rm(before, { recursive: true });
  const admin = postgres(adminUrl, quiet);
  await admin.unsafe(`DROP DATABASE IF EXISTS ${name} WITH (FORCE)`);
  await admin.end();
});

it("merges records whose repo differs only in case, and loses no PR", async () => {
  const [project] = await sql<{ id: string }[]>`
    insert into projects (id, key, name) values (gen_random_uuid(), 'APP', 'App')
    returning id`;
  const item = async (number: number) => {
    const [row] = await sql<{ id: string }[]>`
      insert into items (id, project_id, number, title, type, created_by_kind, created_by_name)
      values (gen_random_uuid(), ${project?.id ?? ""}, ${number}, 'Item', 'bug', 'owner', 'Owner')
      returning id`;
    return row?.id ?? "";
  };
  const [one, two] = [await item(1), await item(2)];
  /** Each record is an hour newer than the one before. */
  let hour = 0;
  const record = async (
    itemId: string,
    repo: string,
    branch: string,
    state: string,
    pr: number | null = null,
    stackedOn: string | null = null,
  ) => {
    hour += 1;
    const at = new Date(Date.UTC(2026, 0, 1, hour));
    const [row] = await sql<{ id: string }[]>`
      insert into work_records (id, item_id, repo, branch, pr_number, pr_title, state, stacked_on_id, created_by_name, created_at, updated_at)
      values (gen_random_uuid(), ${itemId}, ${repo}, ${branch}, ${pr}, ${pr === null ? null : `PR ${String(pr)}`}, ${state}, ${stackedOn}, 'dev', ${at}, ${at})
      returning id`;
    return row?.id ?? "";
  };

  // TT-7's pair: the merge was recorded apart from the PR.
  const base = await record(one, "acme/web", "base", "open", 1);
  const pr = await record(one, "acme/web", "feat", "open", 7);
  const merge = await record(one, "Acme/Web", "feat", "merged", null, base);
  const child = await record(two, "acme/web", "child", "open", null, merge);
  await sql`
    insert into comments (id, item_id, kind, body, work_record_id, author_kind, author_name)
    values (gen_random_uuid(), ${one}, 'progress', 'Merged.', ${merge}, 'agent', 'dev')`;
  // The PR came with the second spelling.
  await record(one, "acme/web", "late", "open");
  const late = await record(one, "ACME/web", "late", "closed", 8);
  // Two PRs from one branch, and one branch on two tickets.
  await record(one, "acme/web", "twice", "merged", 9);
  await record(one, "Acme/web", "twice", "open", 10);
  await record(one, "acme/web", "shared", "open");
  await record(two, "Acme/web", "shared", "closed");
  // One PR under two branches.
  await record(one, "acme/web", "typo", "open", 11);
  await record(one, "Acme/web", "fixed", "merged", 11);
  // Branches do differ by case, and so do owners by name.
  await record(one, "acme/web", "Feat", "open");
  await record(one, "other/web", "feat", "open", 7);

  await sql.end();
  await runMigrations(url, MIGRATIONS);
  sql = postgres(url, quiet);

  const rows = await sql<
    { id: string; stacked_on_id: string | null; line: string }[]
  >`
    select w.id, w.stacked_on_id,
      concat_ws(' ', w.repo, w.branch, '#' || w.pr_number, w.state, 'APP-' || i.number, w.pr_title) as line
    from work_records w join items i on i.id = w.item_id order by w.created_at, w.id`;
  expect(rows.map((row) => row.line)).toEqual([
    "acme/web base #1 open APP-1 PR 1",
    "acme/web feat #7 merged APP-1 PR 7",
    "acme/web child open APP-2",
    "ACME/web late #8 closed APP-1 PR 8",
    "acme/web twice (older record 1) #9 merged APP-1 PR 9",
    "Acme/web twice #10 open APP-1 PR 10",
    "acme/web shared (older record 1) open APP-1",
    "Acme/web shared closed APP-2",
    "acme/web typo merged APP-1 PR 11",
    "Acme/web fixed #11 merged APP-1 PR 11",
    "acme/web Feat open APP-1",
    "other/web feat #7 open APP-1 PR 7",
  ]);
  const byId = new Map(rows.map((row) => [row.id, row]));
  expect(byId.get(pr)?.stacked_on_id).toBe(base);
  expect(byId.get(child)?.stacked_on_id).toBe(pr);
  expect(byId.has(late)).toBe(true);
  const comments = await sql<{ work_record_id: string }[]>`
    select work_record_id from comments`;
  expect(comments.map((row) => row.work_record_id)).toEqual([pr]);
});
