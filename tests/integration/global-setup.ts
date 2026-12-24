import path from "node:path";
import {
  PostgreSqlContainer,
  type StartedPostgreSqlContainer,
} from "@testcontainers/postgresql";
import postgres from "postgres";
import {
  GenericContainer,
  Wait,
  type StartedTestContainer,
} from "testcontainers";
import type { TestProject } from "vitest/node";
import { runMigrations } from "../../scripts/migrate";
import { POSTGRES_IMAGE } from "../support/postgres";
import { DEV_S3, ensureBucket } from "../support/s3";

export const TEMPLATE_DATABASE = "tracker_test_template";
export const TEST_BUCKET = "tracker-test";

declare module "vitest" {
  export interface ProvidedContext {
    adminDatabaseUrl: string;
    s3Endpoint: string;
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
 * Likewise starts an S3-compatible server for attachments (or uses
 * TEST_S3_ENDPOINT, which must accept the DEV_S3 credentials).
 */
export default async function setup(project: TestProject) {
  let container: StartedPostgreSqlContainer | undefined;
  let s3: StartedTestContainer | undefined;
  let adminUrl = process.env.TEST_DATABASE_URL;
  let s3Endpoint = process.env.TEST_S3_ENDPOINT;
  const [postgresContainer, s3Container] = await Promise.all([
    adminUrl ? undefined : new PostgreSqlContainer(POSTGRES_IMAGE).start(),
    s3Endpoint
      ? undefined
      : new GenericContainer(DEV_S3.image)
          .withEnvironment({
            VGW_BACKEND: "posix",
            VGW_BACKEND_ARG: "/data",
            VGW_HEALTH: "/health",
            ROOT_ACCESS_KEY_ID: DEV_S3.accessKeyId,
            ROOT_SECRET_ACCESS_KEY: DEV_S3.secretAccessKey,
          })
          .withTmpFs({ "/data": "rw" })
          .withExposedPorts(7070)
          .withWaitStrategy(Wait.forHttp("/health", 7070))
          .start(),
  ]);
  if (postgresContainer) {
    container = postgresContainer;
    adminUrl = postgresContainer.getConnectionUri();
  }
  if (s3Container) {
    s3 = s3Container;
    s3Endpoint = `http://${s3Container.getHost()}:${String(s3Container.getMappedPort(7070))}`;
  }
  if (!adminUrl || !s3Endpoint) throw new Error("test services not started");
  await ensureBucket(s3Endpoint, TEST_BUCKET);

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
  project.provide("s3Endpoint", s3Endpoint);

  return async () => {
    await Promise.all([container?.stop(), s3?.stop()]);
  };
}
