import { randomBytes } from "node:crypto";
import { rm } from "node:fs/promises";
import postgres from "postgres";
import { afterAll, beforeAll, expect, inject, it } from "vitest";
import { runMigrations } from "../../scripts/migrate";
import { MIGRATIONS, migrationsBefore } from "../support/migrations";

/** TT-75: the upgrade from 0013, with branches already recorded. */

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
  before = await migrationsBefore("0014_shared_branches");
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

it("keeps every record as it was, each on its one ticket", async () => {
  await sql`
    insert into projects (id, key, name) values (gen_random_uuid(), 'APP', 'App')`;
  await sql`
    insert into items (id, project_id, number, title, type, created_by_kind, created_by_name)
    select gen_random_uuid(), id, number, 'Item', 'bug', 'owner', 'Owner'
    from projects, generate_series(1, 2) as number`;
  // What the version before this one runs, before and after the migration.
  const record = (ticket: number, branch: string, pr: number | null) => sql`
    insert into work_records (id, item_id, repo, branch, pr_number, state, stacked_on_id, created_by_name)
    select gen_random_uuid(), id, 'acme/web', ${branch}, ${pr}, 'open',
      (select id from work_records where branch = 'feat-a'), 'fixer'
    from items where number = ${ticket}`;
  const tickets = () => sql`
    select work.branch, item.number from work_record_items link
    join work_records work on work.id = link.work_record_id
    join items item on item.id = link.item_id
    order by work.branch, item.number`;
  await record(1, "feat-a", 11);
  await record(2, "feat-b", null);
  const records = () => sql`select * from work_records order by branch`;
  const old = await records();
  expect(old).toHaveLength(2);

  await runMigrations(url, MIGRATIONS);

  expect([...(await records())]).toEqual([...old]);
  expect([...(await tickets())]).toEqual([
    { branch: "feat-a", number: 1 },
    { branch: "feat-b", number: 2 },
  ]);

  // During the rollout the old version still writes. The new one sees it.
  await record(2, "feat-c", 12);
  await sql`update work_records set state = 'merged' where branch = 'feat-a'`;
  expect([...(await tickets())]).toEqual([
    { branch: "feat-a", number: 1 },
    { branch: "feat-b", number: 2 },
    { branch: "feat-c", number: 2 },
  ]);
});
