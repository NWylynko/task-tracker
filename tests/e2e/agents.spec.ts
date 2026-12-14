import type { Page } from "@playwright/test";
import { expect, test } from "./fixtures";
import {
  CALLBACK,
  MCP_URL,
  exchangeCode,
  registerAgent,
} from "./support/agent";

/** Opens the agent's sign-in in a browser without Cloudflare Access. */
async function openConnect(page: Page, authorizeUrl: string) {
  // The agent's loopback listener: answer the redirect so the page settles.
  await page.route(`${CALLBACK}**`, (route) =>
    route.fulfill({ contentType: "text/html", body: "<p>Signed in.</p>" }),
  );
  await page.goto(authorizeUrl);
  await expect(page).toHaveURL(/\/connect\?/);
  const code = page.getByTestId("connect-code");
  await expect(code).toHaveText(/^[A-Z2-9]{4}-[A-Z2-9]{4}$/);
  return (await code.textContent()) ?? "";
}

test("an agent connects after the owner approves its code in Settings", async ({
  page,
  browser,
}) => {
  const agent = await registerAgent("E2E Agent");
  const agentContext = await browser.newContext();
  const agentPage = await agentContext.newPage();
  const code = await openConnect(agentPage, agent.authorizeUrl);
  await expect(agentPage.getByText("Waiting for approval")).toBeVisible();

  await page.goto("/settings");
  const agents = page.getByRole("region", { name: "Agents" });
  await agents.getByLabel("Connection code").fill(code.toLowerCase());
  await agents.getByRole("button", { name: "Continue" }).click();
  const approve = agents.getByRole("form", { name: "Approve connection" });
  await expect(approve).toContainText("E2E Agent");
  await expect(approve).toContainText("localhost:47011");
  await approve.getByLabel("Connection name").fill("e2e-bot");
  await approve.getByRole("button", { name: "Approve" }).click();
  await expect(page.getByText("Approved E2E Agent as e2e-bot.")).toBeVisible();

  // The waiting page returns to the agent with an authorization code.
  await agentPage.waitForURL(new RegExp(`^${CALLBACK}\\?`));
  const callback = new URL(agentPage.url());
  expect(callback.searchParams.get("state")).toBe("e2e-state");
  const tokens = await exchangeCode(
    agent,
    callback.searchParams.get("code") ?? "",
  );
  await agentContext.close();

  const authorized = await fetch(MCP_URL, {
    method: "POST",
    headers: { authorization: `Bearer ${tokens.access_token}` },
  });
  expect(authorized.status).not.toBe(401);

  // The connection is listed, and revoking it locks the agent out.
  await page.reload();
  const row = page
    .getByRole("list", { name: "Connected agents" })
    .getByRole("listitem")
    .filter({ hasText: "e2e-bot" });
  await expect(row).toContainText("E2E Agent");
  await row.getByRole("button", { name: "Revoke" }).click();
  await page
    .getByRole("alertdialog")
    .getByRole("button", { name: "Revoke" })
    .click();
  await expect(page.getByText("Revoked e2e-bot.")).toBeVisible();
  await expect(row).toBeHidden();
  const revoked = await fetch(MCP_URL, {
    method: "POST",
    headers: { authorization: `Bearer ${tokens.access_token}` },
  });
  expect(revoked.status).toBe(401);
});

test("the waiting page says so when the owner denies the code", async ({
  page,
  browser,
}) => {
  const agent = await registerAgent("Unwanted Agent");
  const agentContext = await browser.newContext();
  const agentPage = await agentContext.newPage();
  const code = await openConnect(agentPage, agent.authorizeUrl);

  await page.goto("/settings");
  const agents = page.getByRole("region", { name: "Agents" });
  await agents.getByLabel("Connection code").fill(code);
  await agents.getByRole("button", { name: "Continue" }).click();
  await agents.getByRole("button", { name: "Deny" }).click();
  await expect(page.getByText("Denied Unwanted Agent.")).toBeVisible();

  await expect(agentPage.getByText("Connection denied")).toBeVisible();
  await agentContext.close();
});

test("/mcp challenges requests without a token", async () => {
  const response = await fetch(MCP_URL, { method: "POST" });
  expect(response.status).toBe(401);
  expect(response.headers.get("www-authenticate")).toContain(
    'resource_metadata="',
  );
});
