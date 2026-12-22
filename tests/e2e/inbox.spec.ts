import { expect, test, uniqueKey } from "./fixtures";
import { callTool, signInAgent } from "./support/agent";

/** TT-9: everything waiting on the owner, on one page. Runs at a phone's width too. */

for (const width of [1280, 390]) {
  test(`questions from any project are answered in the inbox at ${String(width)} px`, async ({
    page,
    browser,
  }) => {
    await page.setViewportSize({ width, height: 844 });
    const first = uniqueKey("I");
    const second = uniqueKey("J");
    const agent = await signInAgent(
      browser,
      page,
      `inbox-${first.toLowerCase()}`,
    );
    for (const key of [first, second]) {
      await callTool(agent, "manage_project", {
        action: "create",
        key,
        name: `Inbox ${key}`,
      });
    }
    const create = async (project: string, title: string) =>
      String(
        (
          await callTool(agent, "create_item", {
            project,
            title,
            type: "improvement",
          })
        ).key,
      );
    const asked = await create(first, "Clean up invites");
    const review = await create(second, "Faster exports");
    await callTool(agent, "move_item", { key: review, to: "in_review" });

    // The page is open, on the way in through the sidebar, when an agent asks.
    await page.goto("/");
    if (width < 768)
      await page.getByRole("button", { name: "Toggle Sidebar" }).click();
    await page.getByRole("link", { name: "Inbox", exact: true }).click();
    await expect(page).toHaveURL(/\/inbox$/);
    const section = (key: string) =>
      page.getByRole("region", { name: `Inbox ${key}` });
    await expect(section(second)).toContainText("Faster exports");
    await expect(section(first)).toHaveCount(0);
    await expect(page.getByTestId("live-status")).toHaveAttribute(
      "data-state",
      "live",
    );
    await callTool(agent, "ask_questions", {
      key: asked,
      questions: [
        {
          body: "Delete or keep them?",
          options: ["Delete them after 30 days", "Keep them"],
          recommended: 1,
        },
        "Who should hear about it?",
      ],
    });
    const questions = section(first).getByRole("list", {
      name: `Open questions on ${asked}`,
    });
    await expect(questions).toBeVisible();

    const listed = await callTool(agent, "waiting_on_owner", {
      project: first,
    });
    expect(listed).toMatchObject({
      total: 1,
      projects: [{ items: [{ key: asked, questions: [{}, {}] }] }],
    });

    const scrollWidth = await page.evaluate(
      () => document.documentElement.scrollWidth,
    );
    expect(scrollWidth).toBeLessThanOrEqual(width);

    // One tap for an option, or a typed answer; then it's off the list.
    await questions
      .getByRole("button", { name: "Delete them after 30 days" })
      .click();
    await expect(questions.getByTestId("question-1")).toHaveCount(0);
    const typed = questions.getByTestId("question-2");
    await typed.getByLabel("Answer to Q2").fill("Nobody.");
    await typed.getByRole("button", { name: "Answer", exact: true }).click();
    await expect(section(first)).toHaveCount(0);
    await expect(section(second)).toContainText("Faster exports");

    const item = await callTool(agent, "get_item", { key: asked });
    expect(item.questions).toMatchObject([
      { answer: "Delete them after 30 days", answeredBy: "Owner" },
      { answer: "Nobody.", answeredBy: "Owner" },
    ]);
    await callTool(agent, "move_item", { key: review, to: "live" });
    await expect(section(second)).toHaveCount(0);
    await agent.close();
  });
}

test("the sidebar's inbox count follows along on other pages", async ({
  page,
  browser,
}) => {
  const key = uniqueKey("K");
  const agent = await signInAgent(browser, page, `count-${key.toLowerCase()}`);
  await callTool(agent, "manage_project", {
    action: "create",
    key,
    name: `Count ${key}`,
  });
  await page.goto("/settings");
  await expect(page.getByTestId("live-status")).toHaveAttribute(
    "data-state",
    "live",
  );
  const entry = page
    .getByRole("navigation", { name: "Main" })
    .getByRole("listitem")
    .filter({ has: page.getByRole("link", { name: "Inbox", exact: true }) });
  // Other tests change the count too, so ask until it goes up.
  const count = async () =>
    Number((await entry.innerText()).replace(/\D/g, "") || "0");
  const before = await count();
  for (let index = 0; index < 5; index++) {
    const { key: ticket } = await callTool(agent, "create_item", {
      project: key,
      title: `Review ${String(index)}`,
      type: "bug",
    });
    await callTool(agent, "move_item", { key: ticket, to: "in_review" });
  }
  await expect.poll(count).toBeGreaterThan(before);
  await agent.close();
});
