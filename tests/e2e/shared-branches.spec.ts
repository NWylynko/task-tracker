import { expect, test, uniqueKey } from "./fixtures";
import { callTool, signInAgent } from "./support/agent";

test("one PR that finishes two tickets shows on both (TT-75)", async ({
  page,
  browser,
}) => {
  const key = uniqueKey("S");
  const repo = `acme/${key.toLowerCase()}`;
  const agent = await signInAgent(browser, page, `shared-${key}`);
  await callTool(agent, "manage_project", {
    action: "create",
    key,
    name: `Shared ${key}`,
    repos: [repo],
  });
  const branch = { agent: "builder", repo, branch: "fix/both" };
  const tickets: string[] = [];
  for (const title of ["Sharper icons", "Bigger buttons"]) {
    const { key: ticket } = await callTool(agent, "create_item", {
      project: key,
      title,
      type: "bug",
      status: "todo",
    });
    tickets.push(String(ticket));
    await callTool(agent, "claim_item", {
      key: ticket,
      agent: "builder",
      start: true,
    });
  }
  const [first = "", second = ""] = tickets;
  await callTool(agent, "record_work", {
    key: first,
    ...branch,
    pr: {
      number: 7,
      url: `https://github.com/${repo}/pull/7`,
      title: "Icons and buttons",
    },
  });

  // The page of the first ticket is open while the second one gets the PR.
  await page.goto(`/${first}`);
  // Next.js keeps the page before this one in the document, hidden.
  const record = page.getByTestId("work-record").filter({ visible: true });
  await expect(record).toContainText("Icons and buttons");
  await expect(record).not.toContainText("Also on");
  await callTool(agent, "record_work", { key: second, ...branch });
  await expect(record).toContainText(`Also on ${second}`);

  await record.getByRole("link", { name: second }).click();
  await expect(page).toHaveURL(new RegExp(`/${second}$`));
  await expect(record).toContainText("#7");
  await expect(record).toContainText(`Also on ${first}`);

  // Merged through the first ticket: the open page of the second one follows.
  for (const ticket of tickets) {
    await callTool(agent, "move_item", {
      key: ticket,
      agent: "builder",
      to: "in_review",
    });
  }
  await callTool(agent, "record_work", {
    key: first,
    ...branch,
    state: "merged",
  });
  await expect(page.getByText("marked it merged")).toBeVisible();

  await page.goto(`/projects/${key}`);
  const ready = page.getByRole("region", { name: "Ready to deploy" });
  await expect(ready.getByRole("listitem")).toHaveCount(2);
  for (const title of ["Sharper icons", "Bigger buttons"]) {
    await expect(
      ready.getByRole("listitem").filter({ hasText: title }),
    ).toContainText("#7");
  }

  await callTool(agent, "remove_work", { key: first, ...branch });
  await expect(ready.getByRole("listitem")).toHaveCount(1);
  await expect(ready).toContainText("Bigger buttons");
  await agent.close();
});
