import { availableParallelism } from "node:os";
import { defineConfig, devices } from "@playwright/test";
import { DEV_S3 } from "./tests/support/s3";
import {
  AUDIENCE,
  BASE_URL,
  DATABASE_URL,
  E2E_PORT,
  NO_READER_PORT,
  NO_READER_URL,
  REVIEW_AGENT_CLIENT_ID,
  S3_BUCKET,
  S3_ENDPOINT,
  STUB_URL,
  TEAM_DOMAIN,
} from "./tests/e2e/support/settings";

const appEnv = {
  NODE_ENV: "production",
  HOSTNAME: "127.0.0.1",
  AUTH_DEV_BYPASS: "false",
  DATABASE_URL,
  BETTER_AUTH_SECRET: "e2e-secret-e2e-secret-e2e-secret-e2e",
  CF_ACCESS_TEAM_DOMAIN: TEAM_DOMAIN,
  CF_ACCESS_AUD: AUDIENCE,
  CF_ACCESS_CERTS_URL: `${STUB_URL}/cdn-cgi/access/certs`,
  OWNER_NAME: "Owner",
  LOG_LEVEL: "warn",
  S3_ENDPOINT,
  S3_BUCKET,
  S3_ACCESS_KEY_ID: DEV_S3.accessKeyId,
  S3_SECRET_ACCESS_KEY: DEV_S3.secretAccessKey,
};

/**
 * End-to-end tests against the production (standalone) build. Cloudflare Access is replaced
 * by a local stub that signs tokens with a throwaway key (tests/e2e/support).
 *
 *   pnpm build && pnpm test:e2e
 */
export default defineConfig({
  testDir: "tests/e2e",
  fullyParallel: true,
  forbidOnly: Boolean(process.env.CI),
  retries: process.env.CI ? 1 : 0,
  // Half the CPUs locally, as the app needs the rest. Unlike "50%", which counts the
  // host's cores, availableParallelism() respects a container's CPU limit (TT-30).
  workers: process.env.CI
    ? 2
    : Math.max(1, Math.floor(availableParallelism() / 2)),
  reporter: process.env.CI ? [["list"], ["html", { open: "never" }]] : "list",
  timeout: process.env.CI ? 60_000 : 30_000,
  expect: { timeout: 10_000 },
  use: {
    baseURL: BASE_URL,
    trace: "retain-on-failure",
    screenshot: "only-on-failure",
  },
  projects: [
    {
      name: "desktop",
      use: { ...devices["Desktop Chrome"] },
      testIgnore: /mobile\.spec\.ts/,
    },
    {
      name: "mobile",
      use: { ...devices["Pixel 7"] },
      testMatch: /mobile\.spec\.ts/,
    },
  ],
  webServer: [
    {
      command: "pnpm exec tsx tests/e2e/support/access-stub.ts",
      url: `${STUB_URL}/healthz`,
      reuseExistingServer: false,
      stdout: "pipe",
      timeout: 60_000,
    },
    {
      // The standalone server, as in the image (no .env files are loaded).
      command:
        "cp -R .next/static .next/standalone/.next/ && cp -R public .next/standalone/ && node .next/standalone/server.js",
      url: `${BASE_URL}/healthz`,
      reuseExistingServer: false,
      timeout: 120_000,
      env: {
        ...appEnv,
        PORT: String(E2E_PORT),
        PUBLIC_URL: BASE_URL,
        CF_ACCESS_REVIEW_AGENT_CLIENT_ID: REVIEW_AGENT_CLIENT_ID,
      },
    },
    {
      // The same build with the reader setting empty.
      command: "node .next/standalone/server.js",
      url: `${NO_READER_URL}/healthz`,
      reuseExistingServer: false,
      timeout: 120_000,
      env: {
        ...appEnv,
        PORT: String(NO_READER_PORT),
        PUBLIC_URL: NO_READER_URL,
        CF_ACCESS_REVIEW_AGENT_CLIENT_ID: "",
      },
    },
  ],
});
