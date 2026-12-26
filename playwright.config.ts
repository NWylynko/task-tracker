import { availableParallelism } from "node:os";
import { defineConfig, devices } from "@playwright/test";
import { appEnv } from "./tests/e2e/support/app-env";
import {
  BASE_URL,
  E2E_PORT,
  NO_READER_PORT,
  NO_READER_URL,
  OVERVIEW_TOKEN,
  REVIEW_AGENT_CLIENT_ID,
  STUB_URL,
} from "./tests/e2e/support/settings";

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
  // Half the CPUs, as the app needs the rest: 2 on CI's runner. Unlike "50%", which counts
  // the host's cores, availableParallelism() respects a container's CPU limit (TT-30).
  workers: Math.max(1, Math.floor(availableParallelism() / 2)),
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
        OVERVIEW_TOKEN,
      },
    },
    {
      // The same build with the reader and overview settings empty.
      command: "node .next/standalone/server.js",
      url: `${NO_READER_URL}/healthz`,
      reuseExistingServer: false,
      timeout: 120_000,
      env: {
        ...appEnv,
        PORT: String(NO_READER_PORT),
        PUBLIC_URL: NO_READER_URL,
        CF_ACCESS_REVIEW_AGENT_CLIENT_ID: "",
        OVERVIEW_TOKEN: "",
      },
    },
  ],
});
