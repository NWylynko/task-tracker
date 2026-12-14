import { drizzle } from "drizzle-orm/postgres-js";
import postgres from "postgres";
import { env } from "@/server/env";
import * as schema from "./schema";

export type Database = ReturnType<typeof createDatabase>["db"];
export type Transaction = Parameters<Parameters<Database["transaction"]>[0]>[0];
/** Either the database or an open transaction. */
export type Executor = Database | Transaction;

export function createDatabase(url: string, options: { max?: number } = {}) {
  const sql = postgres(url, {
    max: options.max ?? 10,
    // Keep logs quiet; NOTICEs from migrations are not interesting.
    onnotice: () => undefined,
  });
  const db = drizzle(sql, { schema, casing: "snake_case" });
  return { sql, db };
}

type Instance = ReturnType<typeof createDatabase>;

// Reuse one pool across dev hot reloads.
const globalForDb = globalThis as unknown as { __trackerDb?: Instance };

function instance(): Instance {
  globalForDb.__trackerDb ??= createDatabase(env().DATABASE_URL);
  return globalForDb.__trackerDb;
}

export function db(): Database {
  return instance().db;
}

/** The raw postgres.js client (LISTEN/NOTIFY, health checks). */
export function sql() {
  return instance().sql;
}

/** Tests swap in their own database. */
export function setDatabaseForTests(next: Instance | undefined) {
  globalForDb.__trackerDb = next;
}
