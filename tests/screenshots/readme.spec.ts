import { execFileSync } from "node:child_process";
import path from "node:path";
import { devices, type Page } from "@playwright/test";
import { accessToken, expect, test } from "../e2e/fixtures";
import { openConnect, registerAgent } from "../e2e/support/agent";
import { DATABASE_URL } from "../e2e/support/settings";

const OUT = path.resolve(import.meta.dirname, "../../docs/screenshots");

async function shoot(page: Page, name: string) {
  // Let fonts settle and the live indicator connect.
  await page.evaluate(() => document.fonts.ready);
  await page.screenshot({ path: path.join(OUT, `${name}.png`) });
}

async function live(page: Page) {
  await expect(page.getByTestId("live-status")).toHaveAttribute(
    "data-state",
    "live",
  );
}

test.beforeAll(() => {
  // The stub has just reset the e2e database; fill it with the demo project.
  execFileSync(
    "pnpm",
    ["exec", "tsx", "--tsconfig", "tsconfig.json", "scripts/seed.ts"],
    { env: { ...process.env, DATABASE_URL }, stdio: "inherit" },
  );
});

test("README screenshots", async ({ page, browser }) => {
  test.setTimeout(120_000);
  await page.emulateMedia({ colorScheme: "light", reducedMotion: "reduce" });

  await page.goto("/projects/APP");
  await live(page);
  await shoot(page, "board");

  await page
    .getByRole("link", { name: "Dark mode for the settings screens" })
    .click();
  await expect(page.getByTestId("latest-progress")).toBeVisible();
  await live(page);
  const itemUrl = page.url();
  await shoot(page, "item");

  await page.emulateMedia({ colorScheme: "dark", reducedMotion: "reduce" });
  await page.goto(itemUrl);
  await live(page);
  await shoot(page, "item-dark");

  // A phone, answering an agent's question.
  const phone = await browser.newContext({
    ...devices["Pixel 7"],
    colorScheme: "light",
  });
  await phone.addCookies([
    {
      name: "CF_Authorization",
      value: await accessToken(),
      domain: "127.0.0.1",
      path: "/",
      httpOnly: true,
      sameSite: "Lax",
    },
  ]);
  const phonePage = await phone.newPage();
  await phonePage.goto("/projects/APP");
  await phonePage
    .getByRole("link", {
      name: "Full-text search over comments and descriptions",
    })
    .click();
  await expect(phonePage.getByTestId("question-1")).toBeVisible();
  await live(phonePage);
  await shoot(phonePage, "phone");
  await phone.close();

  // Connecting an agent: the code on the agent's side, approval in Settings.
  const agent = await registerAgent("Claude Code");
  const agentContext = await browser.newContext({
    viewport: { width: 1280, height: 800 },
    deviceScaleFactor: 2,
    colorScheme: "light",
  });
  const agentPage = await agentContext.newPage();
  const code = await openConnect(agentPage, agent.authorizeUrl);
  await shoot(agentPage, "connect");

  await page.emulateMedia({ colorScheme: "light", reducedMotion: "reduce" });
  await page.goto("/settings#agents");
  const agents = page.getByRole("region", { name: "Agents" });
  await agents.getByLabel("Connection code").fill(code);
  await agents.getByRole("button", { name: "Continue" }).click();
  const approve = agents.getByRole("form", { name: "Approve connection" });
  await expect(approve).toContainText("Claude Code");
  await approve.getByLabel("Connection name").fill("laptop");
  // Back to where the link from /connect lands.
  await page.evaluate(() => {
    document.getElementById("agents")?.scrollIntoView();
  });
  await shoot(page, "approve");
  await agentContext.close();
});
