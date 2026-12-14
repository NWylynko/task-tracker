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
