import { expect, test, uniqueKey } from "./fixtures";
import { callTool, signInAgent } from "./support/agent";

test("a merged blocker stops blocking before it is live (TT-14)", async ({
  page,
  browser,
}) => {
  const key = uniqueKey("B");
  // Branches and PR numbers are unique per repo, so a retry needs its own.
  const repo = `acme/${key.toLowerCase()}`;
  const agent = await signInAgent(browser, page, `blockers-${key}`);
  await callTool(agent, "manage_project", {
    action: "create",
    key,
    name: `Blockers ${key}`,
    repos: [repo],
  });
  const create = async (title: string) =>
    String(
      (
        await callTool(agent, "create_item", {
          project: key,
          title,
          type: "feature",
          status: "todo",
        })
      ).key,
    );
  const blocker = await create("Storage layer");
  const blocked = await create("Upload images");
  await callTool(agent, "link_items", {
    from: blocker,
    to: blocked,
    kind: "blocks",
  });
  await callTool(agent, "claim_item", {
    key: blocker,
    agent: "builder",
    start: true,
  });
  await callTool(agent, "record_work", {
    key: blocker,
    agent: "builder",
    repo,
    branch: "feat/storage",
    pr: { number: 1 },
  });
  await callTool(agent, "move_item", {
    key: blocker,
    agent: "builder",
    to: "in_review",
  });

  const ready = async () =>
    (
      (await callTool(agent, "find_work", { project: key })).items as {
        key: string;
      }[]
    ).map((item) => item.key);

  // Open PR in In Review: still blocking.
  expect(await ready()).not.toContain(blocked);
  await page.goto(`/${blocked}`);
  await expect(page.getByText("Blocked", { exact: true })).toBeVisible();
  await expect(page.getByText("merged, not yet live")).toBeHidden();

  // Merged but not deployed: no longer blocking.
  await callTool(agent, "record_work", {
    key: blocker,
    agent: "builder",
    repo,
    branch: "feat/storage",
    state: "merged",
  });
  expect(await ready()).toContain(blocked);
  const detail = await callTool(agent, "get_item", { key: blocked });
  expect(detail.blockedBy).toEqual([]);
  await page.reload();
  await expect(page.getByText("Blocked", { exact: true })).toBeHidden();
  await expect(page.getByText("merged, not yet live")).toBeVisible();
});
