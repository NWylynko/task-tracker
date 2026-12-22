import { expect, test, uniqueKey } from "./fixtures";
import { callTool, signInAgent } from "./support/agent";

test("Settings lists the agents seen on a connection, with their history (TT-10)", async ({
  page,
  browser,
}) => {
  const key = uniqueKey("N");
  const connection = `shared-${key.toLowerCase()}`;
  const client = await signInAgent(browser, page, connection);
  await callTool(client, "manage_project", {
    action: "create",
    key,
    name: `Names ${key}`,
  });
  const { key: ticket } = await callTool(client, "create_item", {
    project: key,
    title: "Shared connection",
    type: "feature",
    status: "todo",
    agent: "triager",
  });
  await callTool(client, "claim_item", {
    key: ticket,
    agent: "builder",
    start: true,
  });
  await callTool(client, "add_comment", {
    key: ticket,
    agent: "builder",
    body: "Taking **this** one.",
  });
  await client.close();

  await page.goto("/settings");
  const seen = page.getByRole("list", { name: `Agents seen on ${connection}` });
  await expect(seen.getByRole("listitem")).toHaveCount(2);
  await expect(seen).toContainText(/builder.*last seen/);
  await expect(seen.getByRole("link", { name: "triager" })).toBeVisible();

  await seen.getByRole("link", { name: "builder" }).click();
  await expect(
    page.getByRole("heading", { level: 1, name: "builder" }),
  ).toBeVisible();
  await expect(page.getByText(`via ${connection}`)).toBeVisible();
  const history = page.getByRole("list", { name: "Agent history" });
  await expect(history).toContainText("claimed it");
  await expect(
    history.locator(".markdown strong", { hasText: "this" }),
  ).toBeVisible();
  // Only builder's own actions.
  await expect(history).not.toContainText("created it");

  await history
    .getByRole("link", { name: String(ticket) })
    .first()
    .click();
  await expect(page).toHaveURL(new RegExp(`/${String(ticket)}$`));
});
