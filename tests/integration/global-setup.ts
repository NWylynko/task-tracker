import path from "node:path";
import {
  PostgreSqlContainer,
  type StartedPostgreSqlContainer,
} from "@testcontainers/postgresql";
import postgres from "postgres";
import type { TestProject } from "vitest/node";
import { runMigrations } from "../../scripts/migrate";

export const TEMPLATE_DATABASE = "tracker_test_template";

declare module "vitest" {
  export interface ProvidedContext {
    adminDatabaseUrl: string;
  }
}

function withDatabase(url: string, database: string) {
  const parsed = new URL(url);
  parsed.pathname = `/${database}`;
  return parsed.toString();
}

/**
 * Starts Postgres (or uses TEST_DATABASE_URL, which must allow CREATE
 * DATABASE), migrates a template database once, and hands its admin URL to
 * the test files; each file clones the template (see tests/support/db.ts).
 */
export default async function setup(project: TestProject) {
  let container: StartedPostgreSqlContainer | undefined;
  let adminUrl = process.env.TEST_DATABASE_URL;
  if (!adminUrl) {
    container = await new PostgreSqlContainer("postgres:18-alpine").start();
    adminUrl = container.getConnectionUri();
  }

  const admin = postgres(adminUrl, { max: 1, onnotice: () => undefined });
  await admin.unsafe(
    `DROP DATABASE IF EXISTS ${TEMPLATE_DATABASE} WITH (FORCE)`,
  );
  await admin.unsafe(`CREATE DATABASE ${TEMPLATE_DATABASE}`);
  await admin.end();
  await runMigrations(
    withDatabase(adminUrl, TEMPLATE_DATABASE),
    path.resolve(import.meta.dirname, "../../drizzle"),
  );

  project.provide("adminDatabaseUrl", adminUrl);

  return async () => {
    await container?.stop();
  };
}
