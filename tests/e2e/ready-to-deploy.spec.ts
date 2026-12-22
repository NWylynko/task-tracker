import { expect, test, uniqueKey } from "./fixtures";
import { callTool, signInAgent } from "./support/agent";

test("merged tickets are listed as ready to deploy and marked live together (TT-7)", async ({
  page,
  browser,
}) => {
  const key = uniqueKey("R");
  const repo = `acme/${key.toLowerCase()}`;
  const agent = await signInAgent(browser, page, `deploys-${key}`);
  await callTool(agent, "manage_project", {
    action: "create",
    key,
    name: `Deploys ${key}`,
    repos: [repo],
  });
  const reviewed = async (title: string, pr: number, state: string) => {
    const { key: ticket } = await callTool(agent, "create_item", {
      project: key,
      title,
      type: "feature",
      status: "todo",
    });
    const work = { key: ticket, agent: "builder" };
    await callTool(agent, "claim_item", { ...work, start: true });
    await callTool(agent, "record_work", {
      ...work,
      repo,
      branch: `feat/${String(pr)}`,
      pr: { number: pr, url: `https://github.com/${repo}/pull/${String(pr)}` },
      state,
    });
    await callTool(agent, "move_item", { ...work, to: "in_review" });
    return String(ticket);
  };
  const first = await reviewed("Faster search", 1, "merged");
  const second = await reviewed("Dark icons", 2, "merged");
  const third = await reviewed("Not deployed yet", 3, "merged");
  await reviewed("Still open", 4, "open");

  const listed = await callTool(agent, "search_items", {
    project: key,
    readyToDeploy: true,
  });
  expect(
    (listed.items as { key: string }[]).map((item) => item.key).sort(),
  ).toEqual([first, second, third].sort());
  await agent.close();

  await page.goto(`/projects/${key}`);
  const ready = page.getByRole("region", { name: "Ready to deploy" });
  await expect(ready.getByRole("listitem")).toHaveCount(3);
  await expect(
    ready.getByRole("listitem").filter({ hasText: "Faster search" }),
  ).toContainText("#1");
  await expect(ready).not.toContainText("Still open");

  await ready.getByRole("button", { name: "Mark live…" }).click();
  const dialog = page.getByRole("dialog");
  await dialog.getByRole("checkbox", { name: "Not deployed yet" }).uncheck();
  await dialog.getByRole("button", { name: "Mark 2 tickets live" }).click();
  await expect(page.getByText("Moved 2 tickets to Live")).toBeVisible();

  await expect(ready.getByRole("listitem")).toHaveCount(1);
  await expect(ready).toContainText("Not deployed yet");
  const live = page.getByRole("region", { name: "Live" });
  await expect(live).toContainText("Faster search");
  await expect(live).toContainText("Dark icons");
});
