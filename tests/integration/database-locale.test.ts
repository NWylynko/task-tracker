import { execFile } from "node:child_process";
import { randomBytes } from "node:crypto";
import { rm } from "node:fs/promises";
import path from "node:path";
import { drizzle } from "drizzle-orm/postgres-js";
import { migrate } from "drizzle-orm/postgres-js/migrator";
import postgres from "postgres";
import { afterAll, expect, inject, it } from "vitest";
import { createDatabase, setDatabaseForTests } from "@/server/db/client";
import { createItem } from "@/server/domain/items";
import { createProject } from "@/server/domain/projects";
import { searchItems } from "@/server/domain/queries";
import { owner } from "../support/actors";
import { migrationsBefore } from "../support/migrations";

/** TT-63: runs the migration step itself on databases of different locales. */

const ROOT = path.resolve(import.meta.dirname, "../..");
const adminUrl = inject("adminDatabaseUrl");
const quiet = { max: 1, onnotice: () => undefined };
const created: string[] = [];

async function createWithLocale(options: string) {
  const name = `tracker_test_${randomBytes(6).toString("hex")}`;
  const admin = postgres(adminUrl, quiet);
  await admin.unsafe(
    `CREATE DATABASE ${name} TEMPLATE template0 ENCODING 'UTF8' ${options}`,
  );
  await admin.end();
  created.push(name);
  return Object.assign(new URL(adminUrl), { pathname: `/${name}` }).toString();
}

afterAll(async () => {
  const admin = postgres(adminUrl, quiet);
  for (const name of created) {
    await admin.unsafe(`DROP DATABASE IF EXISTS ${name} WITH (FORCE)`);
  }
  await admin.end();
});

/** What the Deployment's init container and `pnpm db:migrate` run. */
function runMigrateScript(url: string) {
  return new Promise<{ failed: boolean; stdout: string; stderr: string }>(
    (resolve) => {
      execFile(
        path.join(ROOT, "node_modules/.bin/tsx"),
        ["scripts/migrate.ts"],
        { cwd: ROOT, env: { ...process.env, DATABASE_URL: url } },
        (error, stdout, stderr) => {
          resolve({ failed: error !== null, stdout, stderr });
        },
      );
    },
  );
}

async function relations(url: string) {
  const sql = postgres(url, quiet);
  const rows = await sql<{ name: string }[]>`
    select n.nspname || '.' || c.relname as name
    from pg_class c join pg_namespace n on n.oid = c.relnamespace
    where n.nspname not in ('pg_catalog', 'information_schema', 'pg_toast')`;
  await sql.end();
  return rows.map((row) => row.name);
}

it.each([
  "LOCALE 'C'",
  // Postgres stores this one as "C".
  "LOCALE 'POSIX'",
  // The provider knows Unicode, but the text parser still goes by lc_ctype.
  "LOCALE_PROVIDER builtin BUILTIN_LOCALE 'C.UTF-8' LOCALE 'C'",
])("stops on an empty database made with %s", async (options) => {
  const url = await createWithLocale(options);
  const result = await runMigrateScript(url);
  expect(result.failed).toBe(true);
  expect(result.stderr).toContain('lc_ctype is "C"');
  expect(result.stderr).toContain(
    "create database tracker template template0 encoding 'UTF8' locale 'C.utf8';",
  );
  expect(result.stdout).not.toContain("migrations_applied");
  expect(await relations(url)).toEqual([]);
});

it("only warns when a database with lc_ctype C already has the tracker's tables", async () => {
  const url = await createWithLocale("LOCALE 'C'");
  const older = await migrationsBefore("0013_claim_session");
  const sql = postgres(url, quiet);
  await migrate(drizzle(sql), { migrationsFolder: older });
  const applied = async () => {
    const [row] = await sql<{ count: number }[]>`
      select count(*)::int as count from drizzle.__drizzle_migrations`;
    return row?.count ?? 0;
  };
  const before = await applied();

  const result = await runMigrateScript(url);
  expect(result.failed).toBe(false);
  expect(result.stderr).toContain("database_locale_unsupported");
  expect(result.stderr).toContain('lc_ctype is \\"C\\"');
  expect(result.stdout).toContain("migrations_applied");
  expect(await applied()).toBeGreaterThan(before);

  await sql.end();
  await rm(older, { recursive: true });
});

it("finds words next to a dash and inside curly quotes in a database made as the README says", async () => {
  const url = await createWithLocale("LOCALE 'C.utf8'");
  const result = await runMigrateScript(url);
  expect(result.failed).toBe(false);
  expect(result.stderr).not.toContain("lc_ctype");
  expect(result.stdout).toContain("migrations_applied");

  const instance = createDatabase(url, { max: 5 });
  setDatabaseForTests(instance);
  await createProject({ key: "APP", name: "App", repos: [] });
  // In the description: titles are also matched by substring, which hides this.
  const { key } = await createItem(owner, {
    project: "APP",
    title: "Something to do",
    type: "feature",
    description: "The move—done at last. “Quoted words” here.",
  });
  for (const query of ["move", "done", "quoted", "words"]) {
    const { items } = await searchItems(instance.db, { query });
    expect(
      items.map((item) => item.key),
      query,
    ).toEqual([key]);
  }
  setDatabaseForTests(undefined);
  await instance.sql.end();
});
