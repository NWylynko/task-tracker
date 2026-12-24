/**
 * Applies Drizzle migrations from ./drizzle (or MIGRATIONS_DIR).
 * Runs as the Deployment's init container (bundled to dist/migrate.mjs) and
 * locally via `pnpm db:migrate`. An advisory lock keeps two pods from
 * migrating at once during a rolling update.
 */
import { existsSync } from "node:fs";
import path from "node:path";
import { drizzle } from "drizzle-orm/postgres-js";
import { migrate } from "drizzle-orm/postgres-js/migrator";
import postgres from "postgres";

const MIGRATION_LOCK_ID = 727_431_001;

/**
 * With lc_ctype C, Postgres knows only ASCII letters, so search quietly misses
 * words next to characters such as — and “. It can't be changed later: a new
 * install stops here, and one that already has its tables is only warned.
 * The locale provider doesn't matter, as the text parser goes by lc_ctype.
 */
async function checkLocale(sql: postgres.Sql) {
  const [database] = await sql<
    { name: string; ctype: string; installed: boolean }[]
  >`
    select datname as name, datctype as ctype,
      to_regclass('work_records') is not null as installed
    from pg_database where datname = current_database()`;
  if (!database) throw new Error("the current database is not in pg_database");
  const { name, ctype, installed } = database;
  if (ctype !== "C" && ctype !== "POSIX") return;
  const problem =
    `The database "${name}" can't be searched properly: its lc_ctype is "${ctype}", ` +
    "so search misses words next to characters such as — and “. " +
    "The locale of an existing database can't be changed. ";
  const example =
    "create database tracker template template0 encoding 'UTF8' locale 'C.utf8';";
  if (!installed) {
    throw new Error(
      `${problem}Nothing was created in it. Create a new database with a UTF-8 locale, for example: ${example}`,
    );
  }
  console.warn(
    JSON.stringify({
      event: "database_locale_unsupported",
      message: `${problem}The tracker still runs. To fix search, restore a dump into a new database with a UTF-8 locale, for example: ${example}`,
    }),
  );
}

export async function runMigrations(
  databaseUrl: string,
  migrationsFolder: string,
) {
  if (!existsSync(path.join(migrationsFolder, "meta", "_journal.json"))) {
    throw new Error(`no migrations found in ${migrationsFolder}`);
  }
  const sql = postgres(databaseUrl, { max: 1, onnotice: () => undefined });
  try {
    await sql`select pg_advisory_lock(${MIGRATION_LOCK_ID})`;
    await checkLocale(sql);
    await migrate(drizzle(sql), { migrationsFolder });
    await sql`select pg_advisory_unlock(${MIGRATION_LOCK_ID})`;
  } finally {
    await sql.end();
  }
}

const isMain =
  process.argv[1] !== undefined &&
  /migrate\.(ts|mjs|js)$/.test(path.basename(process.argv[1]));

if (isMain) {
  const url = process.env.DATABASE_URL;
  if (!url) {
    console.error("DATABASE_URL is required");
    process.exit(1);
  }
  const folder = path.resolve(process.env.MIGRATIONS_DIR ?? "drizzle");
  const started = Date.now();
  runMigrations(url, folder)
    .then(() => {
      console.log(
        JSON.stringify({
          event: "migrations_applied",
          folder,
          ms: Date.now() - started,
        }),
      );
    })
    .catch((error: unknown) => {
      console.error(error);
      process.exit(1);
    });
}
