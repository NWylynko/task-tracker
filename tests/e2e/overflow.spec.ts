import type { Page } from "@playwright/test";
import { expect, test, uniqueKey } from "./fixtures";
import { callTool, signInAgent } from "./support/agent";
import { seedProjectWithWork } from "./support/seed";

/** TT-20: long titles, repo lists and PR chips must not widen the page. */

const LONG_TITLE =
  "A ticket title that goes on and on, describing every last detail of the change in one breath so that it can never fit on a single row of the project view";

async function expectNoSideways(page: Page, where: string) {
  const { scrollWidth, clientWidth } = await page.evaluate(() => {
    const root = document.scrollingElement ?? document.documentElement;
    return { scrollWidth: root.scrollWidth, clientWidth: root.clientWidth };
  });
  expect(scrollWidth, `${where} scrolls sideways`).toBeLessThanOrEqual(
    clientWidth,
  );
}

async function expectInViewport(
  page: Page,
  locator: ReturnType<Page["locator"]>,
) {
  const viewport = page.viewportSize();
  if (!viewport) throw new Error("no viewport");
  const box = await locator.boundingBox();
  expect(box, "element is rendered").not.toBeNull();
  if (!box) return;
  expect(box.x).toBeGreaterThanOrEqual(0);
  expect(box.x + box.width).toBeLessThanOrEqual(viewport.width);
}

for (const width of [1280, 390]) {
  test(`the project view fits at ${String(width)} px`, async ({ page }) => {
    await page.setViewportSize({ width, height: 900 });
    const key = uniqueKey("OV");
    const itemKey = await seedProjectWithWork({
      key,
      name: "A project whose name is also far longer than anyone would sensibly choose for a project",
      repos: [
        "nwylynko/clubhouse-cli",
        "nwylynko/a-repository-with-a-very-long-name",
        "some-organisation-name/yet-another-long-repository-name",
        "acme/web",
        // PR numbers are unique per repo, and tests run in parallel.
      ].map((repo) => `${repo}-${key.toLowerCase()}`),
      website: `https://${"a-very-long-subdomain-label.".repeat(5)}example.com/${"path/".repeat(20)}`,
      title: LONG_TITLE,
      prs: [97, 7, 1234, 5678, 42, 4242, 31337, 8],
      links: [
        {
          url: "https://linear.app/some-workspace/issue/TASK-260/a-linear-issue-whose-slug-is-every-word-of-its-very-long-title",
          title: `Linear: ${LONG_TITLE}`,
        },
        {
          url: `https://example.com/${"a-path-segment-that-never-ends/".repeat(8)}?with=query&and=more-query-parameters`,
        },
      ],
      unclaimed: {
        title: `Unclaimed: ${LONG_TITLE}`,
        prs: [9001, 9002, 9003, 9004, 9005, 9006],
      },
    });

    await page.goto(`/projects/${key}`);
    // Within main: while the page streams in, React can briefly keep a hidden
    // second copy of the board outside it.
    const main = page.getByRole("main");
    const row = main.locator(`li[data-key="${itemKey}"]`);
    await expect(row).toBeVisible();
    await expectNoSideways(page, "project view");

    // Repo and website links truncate in the project header (TT-22).
    const outbound = page
      .getByRole("list", { name: `${key} links` })
      .getByRole("link");
    await expect(outbound).toHaveCount(5);
    for (const link of await outbound.all()) await expectInViewport(page, link);

    // The title truncates but stays whole for links and hover.
    const link = row.getByRole("link", { name: new RegExp(LONG_TITLE) });
    await expect(link).toHaveAttribute("title", LONG_TITLE);
    await expectInViewport(page, link);

    // A few chips, then "+N", all on screen; the Move menu stays reachable.
    const chips = row.locator("[data-work-chip]");
    const shown = await chips.count();
    expect(shown).toBeGreaterThan(0);
    expect(shown).toBeLessThan(8);
    const more = row.getByText(`+${String(8 - shown)}`, { exact: true });
    await expect(more).toBeVisible();
    for (let index = 0; index < shown; index++) {
      await expectInViewport(page, chips.nth(index));
    }
    await expectInViewport(page, more);
    await expectInViewport(page, row.getByRole("button", { name: /Move/ }));

    // An in-progress row nobody has claimed carries an "unclaimed" badge,
    // which must fit alongside its chips and menu too.
    const unclaimed = main.locator(`li[data-key="${key}-2"]`);
    await expect(
      unclaimed.getByText("unclaimed", { exact: true }),
    ).toBeVisible();
    await expectInViewport(
      page,
      unclaimed.getByText("unclaimed", { exact: true }),
    );
    await expectInViewport(page, unclaimed.getByText("+3", { exact: true }));
    await expectInViewport(
      page,
      unclaimed.getByRole("button", { name: /Move/ }),
    );
    await expectNoSideways(page, "project view with an unclaimed row");

    // The sticky stage header and the project header stay in the content area.
    await expectInViewport(
      page,
      page.getByRole("region", { name: "In PR" }).locator("div").first(),
    );
    await expectInViewport(page, page.getByRole("heading", { level: 1 }));

    // The item page with all eight work records.
    await page.goto(`/${itemKey}`);
    await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
    await expectNoSideways(page, "item page");
    // Long link titles and bare URLs truncate inside the Links section.
    const links = page.getByRole("list", { name: "External links" });
    await expect(links.getByRole("link")).toHaveCount(2);
    for (const link of await links.getByRole("link").all()) {
      await expectInViewport(page, link);
    }

    // The project's card on the home page, with the same links.
    await page.goto("/");
    await expect(outbound).toHaveCount(5);
    await expectNoSideways(page, "projects grid");
    for (const link of await outbound.all()) await expectInViewport(page, link);

    // Search results in the command palette.
    await page.goto(`/projects/${key}`);
    await page.getByRole("button", { name: /^Search/ }).click();
    await page
      .getByPlaceholder("Search tickets, or type a command…")
      .fill("breath");
    await expect(
      page.getByRole("option", { name: new RegExp(itemKey) }),
    ).toBeVisible();
    await expectNoSideways(page, "command palette");
    await expectInViewport(page, page.getByRole("dialog"));
  });
}

/** TT-43: the longest names and titles the tracker takes, without a space. */
test("unbroken names and titles wrap instead of widening the page", async ({
  page,
  browser,
}) => {
  test.setTimeout(60_000);
  const key = uniqueKey("UN");
  const connection = `${key}${"W".repeat(40 - key.length)}`;
  const name = `${key}${"M".repeat(100 - key.length)}`;
  const agent = `${key}${"W".repeat(64 - key.length)}`;
  const title = "W".repeat(300);
  const branch = "W".repeat(255);

  const client = await signInAgent(browser, page, connection);
  await callTool(client, "manage_project", {
    action: "create",
    key,
    name,
    description: "W".repeat(300),
    agent,
  });
  const create = async () => {
    const item = await callTool(client, "create_item", {
      project: key,
      title,
      type: "bug",
      status: "todo",
      agent,
    });
    return String(item.key);
  };
  const itemKey = await create();
  const blocker = await create();
  const on = { key: itemKey, agent };
  await callTool(client, "claim_item", { ...on, start: true });
  const work = { ...on, repo: `acme/${key.toLowerCase()}`, branch };
  await callTool(client, "record_work", work);
  await callTool(client, "post_progress", { ...work, body: "Started." });
  await callTool(client, "add_comment", { ...on, body: "Taking this one." });
  const options = ["W".repeat(500), "M".repeat(500)];
  await callTool(client, "ask_questions", {
    ...on,
    questions: [{ body: "Which one?", options, recommended: 1 }],
  });
  await callTool(client, "link_items", {
    from: blocker,
    to: itemKey,
    kind: "blocks",
    agent,
  });
  await client.close();

  const main = page.getByRole("main");
  for (const width of [1280, 390]) {
    await page.setViewportSize({ width, height: 900 });
    const at = `at ${String(width)} px`;

    await page.goto("/");
    const link = main.getByRole("link", { name: `${name} ${key}` });
    await expect(link).toBeVisible();
    await expectNoSideways(page, `projects page ${at}`);
    // The card cuts off what sticks out, so look at the name itself.
    const card = link.locator("xpath=ancestor::*[@data-slot='card']");
    const outer = await card.boundingBox();
    const inner = await link.getByText(name).boundingBox();
    if (!outer || !inner) throw new Error("the project's card isn't rendered");
    expect(inner.x + inner.width).toBeLessThanOrEqual(outer.x + outer.width);

    await page.goto(`/projects/${key}`);
    await expect(main.locator(`li[data-key="${itemKey}"]`)).toBeVisible();
    await expectNoSideways(page, `project view ${at}`);

    await page.goto(`/${itemKey}`);
    const heading = main.getByRole("heading", { level: 1 });
    await expect(heading).toHaveText(title);
    await expectInViewport(page, heading);
    await expect(main.getByTestId("claimed-by")).toHaveText(agent);
    const history = main.getByRole("list", { name: "History" });
    await expect(history).toContainText("claimed it");
    await history.getByRole("button", { name: /progress update/ }).click();
    await expect(history).toContainText("Started.");
    await expectNoSideways(page, `ticket ${at}`);

    await page.goto("/inbox");
    const asked = main.getByRole("list", {
      name: `Open questions on ${itemKey}`,
    });
    await expect(asked).toContainText(`from ${agent}`);
    for (const button of await asked
      .getByRole("group", { name: "Options for Q1" })
      .getByRole("button")
      .all()) {
      await expectInViewport(page, button);
    }
    await expectNoSideways(page, `inbox ${at}`);

    await page.goto("/settings");
    const seen = main
      .getByRole("list", { name: `Agents seen on ${connection}` })
      .getByRole("link", { name: agent });
    await expect(seen).toBeVisible();
    await expectInViewport(page, seen);
    await expectNoSideways(page, `settings ${at}`);

    await seen.click();
    await expect(
      main.getByRole("heading", { level: 1, name: agent }),
    ).toBeVisible();
    await expect(
      main.getByRole("list", { name: "Agent history" }),
    ).toBeVisible();
    await expectNoSideways(page, `agent history ${at}`);
  }
});
