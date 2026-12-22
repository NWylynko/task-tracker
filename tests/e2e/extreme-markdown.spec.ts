import { expect, test, uniqueKey } from "./fixtures";
import { callTool, signInAgent } from "./support/agent";

/** TT-39: text that markdown can't take must not take the ticket with it. */
test("a ticket with extreme markdown opens and can be fixed", async ({
  page,
  browser,
}) => {
  const key = uniqueKey("X");
  const agent = await signInAgent(browser, page, `extreme-${key}`);
  await callTool(agent, "manage_project", {
    action: "create",
    key,
    name: `Extreme ${key}`,
  });
  const { key: ticket } = await callTool(agent, "create_item", {
    project: key,
    title: "Deep quotes",
    type: "bug",
    description: `${"> ".repeat(4_000)}the end`,
  });
  await callTool(agent, "add_comment", {
    key: ticket,
    body: `${">>> a\n".repeat(9_900)}${"+++\n".repeat(9_900)}`,
  });
  await callTool(agent, "add_comment", { key: ticket, body: "**Fine** here" });
  await agent.close();

  await page.goto(`/${String(ticket)}`);
  await expect(
    page.getByRole("heading", { level: 1, name: "Deep quotes" }),
  ).toBeVisible();
  const plain = page.getByTestId("markdown-plain");
  await expect(plain).toHaveCount(2);
  await expect(plain.filter({ hasText: "the end" })).toBeVisible();
  await expect(
    page.locator("strong").filter({ hasText: "Fine" }),
  ).toBeVisible();

  // The editor's preview takes it too, and the owner can replace the text.
  await page.getByRole("button", { name: "Edit description" }).click();
  const editor = page.getByRole("textbox", { name: "Description" });
  await expect(editor).toBeVisible();
  await page.getByRole("tab", { name: "Preview" }).first().click();
  await expect(plain.filter({ hasText: "the end" })).toBeVisible();
  await page.getByRole("tab", { name: "Write" }).first().click();
  await editor.fill("Short *again*.");
  await page.getByRole("button", { name: "Save", exact: true }).click();
  await expect(page.locator("em").filter({ hasText: "again" })).toBeVisible();
  await expect(plain).toHaveCount(1);
});
