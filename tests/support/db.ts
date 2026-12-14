import { randomBytes } from "node:crypto";
import postgres from "postgres";
import { afterAll, beforeAll, inject } from "vitest";
import { createDatabase, setDatabaseForTests } from "@/server/db/client";

const TEMPLATE_DATABASE = "tracker_test_template";

function withDatabase(url: string, database: string) {
  const parsed = new URL(url);
  parsed.pathname = `/${database}`;
  return parsed.toString();
}

/**
 * Gives the calling test file its own migrated database, cloned from the
 * template, and installs it as the app's database. Dropped after the file.
 */
export function setupTestDatabase() {
  const adminUrl = inject("adminDatabaseUrl");
  const name = `tracker_test_${randomBytes(6).toString("hex")}`;
  const state: { instance?: ReturnType<typeof createDatabase>; url: string } = {
    url: withDatabase(adminUrl, name),
  };

  beforeAll(async () => {
    const admin = postgres(adminUrl, { max: 1, onnotice: () => undefined });
    await admin.unsafe(`CREATE DATABASE ${name} TEMPLATE ${TEMPLATE_DATABASE}`);
    await admin.end();
    state.instance = createDatabase(state.url, { max: 5 });
    setDatabaseForTests(state.instance);
  });

  afterAll(async () => {
    setDatabaseForTests(undefined);
    await state.instance?.sql.end();
    const admin = postgres(adminUrl, { max: 1, onnotice: () => undefined });
    await admin.unsafe(`DROP DATABASE IF EXISTS ${name} WITH (FORCE)`);
    await admin.end();
  });

  return {
    get db() {
      if (!state.instance) throw new Error("test database not ready");
      return state.instance.db;
    },
    get sql() {
      if (!state.instance) throw new Error("test database not ready");
      return state.instance.sql;
    },
    get url() {
      return state.url;
    },
  };
}
