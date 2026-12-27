import { createProject, expect, test, uniqueKey } from "./fixtures";
import { callTool, signInAgent } from "./support/agent";
import { BASE_URL, OVERVIEW_TOKEN } from "./support/settings";

/** TT-91: an agent says what its ticket waits for, outside the tracker too. */
test("an agent's ticket shows what it waits for until the owner clears it", async ({
  browser,
  page,
}) => {
  const session = "https://claude.ai/code/session_01MadeUpExample";
  const project = uniqueKey("AW");
  await createProject(page, project);
  const agent = await signInAgent(browser, page, `waits-${project}`);
  const created = await callTool(agent, "create_item", {
    project,
    title: "Show the weather on the start page",
    type: "feature",
    status: "todo",
  });
  const key = String(created.key);
  const mine = { key, agent: "painter" };
  await callTool(agent, "claim_item", {
    ...mine,
    start: true,
    sessionUrl: session,
  });

  /** What another program reads of this ticket. */
  const inOverview = async () => {
    const response = await fetch(`${BASE_URL}/api/overview`, {
      headers: { authorization: `Bearer ${OVERVIEW_TOKEN}` },
    });
    const { tickets } = (await response.json()) as {
      tickets: { shown: { key: string }[] };
    };
    return tickets.shown.find((ticket) => ticket.key === key);
  };

  await page.goto(`/${key}`);
  await expect(page.getByTestId("live-status")).toHaveAttribute(
    "data-state",
    "live",
  );
  const clear = page.getByRole("button", { name: "Clear what it waits for" });
  await expect(clear).toHaveCount(0);

  // The open page follows, also on a phone, however long the text is.
  const text = `the review of the new layout, ${"and-a-long-name".repeat(8)}`;
  await callTool(agent, "post_progress", {
    ...mine,
    body: "The page is built.",
    waitingFor: text,
  });
  const properties = page.getByRole("complementary").filter({ has: clear });
  await expect(properties.getByText(text)).toBeVisible();
  await page.setViewportSize({ width: 390, height: 844 });
  await expect(clear).toBeVisible();
  expect(
    await page.evaluate(() => document.documentElement.scrollWidth),
  ).toBeLessThanOrEqual(390);
  expect(await inOverview()).toMatchObject({
    waitingFor: text,
    claim: { by: "painter", session },
  });

  await clear.click();
  await expect(clear).toHaveCount(0);
  await expect(page.getByRole("list", { name: "History" })).toContainText(
    `noted that it no longer waits for ${text}`,
  );
  expect(await inOverview()).toMatchObject({ waitingFor: null });
});
