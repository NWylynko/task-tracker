import { defineConfig } from "@playwright/test";
import base from "./playwright.config";

/**
 * Regenerates the README screenshots in docs/screenshots from the demo seed,
 * against the production build and the same servers as the e2e tests:
 *
 *   pnpm build && pnpm screenshots
 */
export default defineConfig({
  ...base,
  testDir: "tests/screenshots",
  fullyParallel: false,
  workers: 1,
  retries: 0,
  reporter: "list",
  projects: [
    {
      name: "screenshots",
      use: {
        browserName: "chromium",
        viewport: { width: 1280, height: 800 },
        deviceScaleFactor: 2,
      },
    },
  ],
});
