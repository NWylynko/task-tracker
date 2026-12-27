import type { Page } from "@playwright/test";
import { createItem, createProject, expect, test, uniqueKey } from "./fixtures";
import { callTool, signInAgent } from "./support/agent";

/**
 * TT-78: a change saved after a page was rendered but before the browser would
 * hear of it. Each test holds back a request or a response, so the change
 * always falls in that moment. The last ones are about pages that Next.js
 * kept while another was open (TT-79).
 */

/** A promise and the function that fulfils it. */
function signal() {
  let fire: () => void = () => undefined;
  const fired = new Promise<void>((resolve) => {
    fire = resolve;
  });
  return { fire, fired };
}

/** Records the changes the page's own event stream has delivered. */
async function recordChanges(page: Page) {
  await page.addInitScript(() => {
    const changes: string[] = [];
    Object.assign(window, { changes });
    window.EventSource = class extends EventSource {
      constructor(url: string | URL) {
        super(url);
        this.addEventListener("change", (message: MessageEvent<string>) =>
          changes.push(message.data),
        );
      }
    };
  });
}

/** Waits until the page has heard of a change to this item. */
async function heardOf(page: Page, itemKey: string, change: string) {
  await page.waitForFunction(
    ([key, kind]) =>
      (window as unknown as { changes: string[] }).changes.some((data) => {
        const event = JSON.parse(data) as { itemKey?: string; change?: string };
        return event.itemKey === key && event.change === kind;
      }),
    [itemKey, change],
  );
}

/**
 * Replaces the page's event stream with one the test sends changes on. Others
 * write to the same database, and a refresh for them would hide a missed one.
 */
async function replaceStream(page: Page) {
  await page.addInitScript(() => {
    window.EventSource = class extends EventTarget {
      constructor() {
        super();
        Object.assign(window, { stream: this });
      }
      close() {
        // Nothing to close.
      }
    } as unknown as typeof EventSource;
  });
  /** The page hears of a comment on a ticket of this project. */
  return async (projectKey: string) => {
    await page.waitForFunction(() => "stream" in window);
    await page.evaluate((project) => {
      const data = JSON.stringify({
        type: "item",
        projectKey: project,
        itemKey: `${project}-1`,
        change: "comment",
      });
      (window as unknown as { stream: EventTarget }).stream.dispatchEvent(
        new MessageEvent("change", { data }),
      );
    }, projectKey);
  };
}

const liveStatus = (page: Page) => page.getByTestId("live-status");

test("a change saved before the event stream opens shows up on the ticket, board and inbox", async ({
  page,
  context,
  browser,
}) => {
  const key = uniqueKey();
  await createProject(page, key);
  const itemKey = await createItem(page, "Loading while it changes");
  const agent = await signInAgent(browser, page, `early-${key}`);

  const moments = [
    {
      path: `/${itemKey}`,
      change: () =>
        callTool(agent, "post_progress", {
          key: itemKey,
          agent: "early-bird",
          body: "Posted before the stream",
        }),
      shows: "Posted before the stream",
    },
    {
      path: `/projects/${key}`,
      change: () =>
        callTool(agent, "create_item", {
          project: key,
          agent: "early-bird",
          title: "Created before the stream",
          type: "bug",
        }),
      shows: "Created before the stream",
    },
    {
      path: "/inbox",
      change: () =>
        callTool(agent, "ask_questions", {
          key: itemKey,
          agent: "early-bird",
          questions: [`Asked before the stream of ${key}?`],
        }),
      shows: `Asked before the stream of ${key}?`,
    },
  ];
  for (const { path, change, shows } of moments) {
    const tab = await context.newPage();
    const changed = signal();
    await tab.route("**/api/events", async (route) => {
      await changed.fired;
      await route.continue();
    });
    // Resolves once all parts of the page are in place, without the change.
    const title = tab.getByRole("dialog").getByLabel("Title");
    await tab.goto(path);
    await expect(tab.getByText(shows)).toHaveCount(0);
    if (path === `/projects/${key}`) {
      await tab.getByRole("button", { name: "New item" }).click();
      await title.fill("Half a title");
    }
    await change();
    await expect(liveStatus(tab)).toHaveAttribute("data-state", "connecting");
    changed.fire();
    await expect(liveStatus(tab)).toHaveAttribute("data-state", "live");
    await expect(tab.getByText(shows).first(), path).toBeVisible();
    if (path === `/projects/${key}`)
      await expect(title).toHaveValue("Half a title");
    await tab.close();
  }
  await agent.close();
});

test("a change saved while a link opens another page shows up there", async ({
  page,
  context,
  browser,
}) => {
  const key = uniqueKey();
  await createProject(page, key);
  const itemKey = await createItem(page, "Opened while it changes");
  const agent = await signInAgent(browser, page, `link-${key}`);
  await page.goto(`/${itemKey}`);
  await page.getByRole("button", { name: "More actions" }).click();
  await page.getByRole("menuitem", { name: "Park…" }).click();
  await page.getByLabel("Reason").fill("Waiting for its test");
  await page.getByRole("dialog").getByRole("button", { name: "Park" }).click();
  await expect(page.getByTestId("hold-banner")).toBeVisible();

  const tab = await context.newPage();
  await recordChanges(tab);
  const rendered = signal();
  const changed = signal();
  // Holds the prefetch back too: once Next.js has it, the address changes at
  // once, and the change is checked against the right page.
  await tab.route(
    (url) => url.pathname === `/${itemKey}`,
    async (route) => {
      const response = await route.fetch();
      if (!route.request().headers()["next-router-prefetch"]) rendered.fire();
      await changed.fired;
      await route.fulfill({ response });
    },
  );
  // A page that a comment doesn't concern.
  await tab.goto(`/parked?project=${key}`);
  await expect(liveStatus(tab)).toHaveAttribute("data-state", "live");
  await tab.getByRole("link", { name: "Opened while it changes" }).click();
  await rendered.fired;
  await callTool(agent, "add_comment", {
    key: itemKey,
    agent: "early-bird",
    body: "Said while the link opened",
  });
  await heardOf(tab, itemKey, "comment");
  expect(new URL(tab.url()).pathname).toBe("/parked");
  changed.fire();
  await expect(tab).toHaveURL(new RegExp(`/${itemKey}$`));
  await expect(tab.getByText("Said while the link opened")).toBeVisible();
  await agent.close();
});

test("a link followed right after a change still updates the sidebar", async ({
  page,
  context,
  browser,
}) => {
  const key = uniqueKey();
  await createProject(page, key);
  await createItem(page, "The first");
  const agent = await signInAgent(browser, page, `sidebar-${key}`);

  const tab = await context.newPage();
  await recordChanges(tab);
  await tab.clock.install();
  await tab.goto(`/projects/${key}`);
  await expect(liveStatus(tab)).toHaveAttribute("data-state", "live");
  // Stops the page's clock, so its refresh waits until the link was followed.
  await tab.clock.pauseAt(Date.now() + 60_000);
  const created = await callTool(agent, "create_item", {
    project: key,
    agent: "early-bird",
    title: "The second",
    type: "bug",
  });
  await heardOf(tab, String(created.key), "created");
  const sidebar = tab.getByRole("navigation", { name: "Main" });
  await sidebar.getByRole("link", { name: "Settings" }).click();
  await expect(tab).toHaveURL(/\/settings$/);
  await tab.clock.resume();
  await expect(
    sidebar.getByRole("listitem").filter({ hasText: `Project ${key}` }),
  ).toHaveText(/2$/);
  await agent.close();
});

test("a page is rendered again only if something was saved, and keeps what is typed", async ({
  page,
  context,
}) => {
  const key = uniqueKey();
  await createProject(page, key);
  const itemKey = await createItem(page, "Typed on while it loads", {
    description: Array.from({ length: 80 }, (_, n) => `Line ${String(n)}`).join(
      "\n\n",
    ),
  });

  const tab = await context.newPage();
  let refreshes = 0;
  tab.on("request", (request) => {
    const headers = request.headers();
    if (headers.rsc && !headers["next-router-prefetch"]) refreshes += 1;
  });
  // The test answers for the stream, because other tests write to the same
  // database: first with the page's own marker, later with another one.
  let ready: (marker: string) => void = () => undefined;
  const marker = new Promise<string>((resolve) => {
    ready = resolve;
  });
  const saved = signal();
  let streams = 0;
  await tab.route("**/api/events", async (route) => {
    streams += 1;
    let answer = await marker;
    if (streams > 1) {
      await saved.fired;
      answer = "0:0:";
    }
    await route.fulfill({
      contentType: "text/event-stream",
      body: `retry: 1000\nevent: ready\ndata: ${JSON.stringify({ marker: answer })}\n\n`,
    });
  });
  await tab.goto(`/${itemKey}`);
  const comment = tab.getByPlaceholder(/^Leave a comment/);
  await comment.fill("Half a thought");
  await tab.evaluate(() => {
    window.scrollTo(0, 300);
  });

  const rendered = /marker\W+(\d{4}-\d\d-\d\d \d+:\d+:[\d,]*)/.exec(
    await tab.content(),
  )?.[1];
  if (!rendered) throw new Error("the page has no marker");
  ready(rendered);
  // The answer ends, so the browser connects again a second later. By then a
  // refresh for the first answer would have been sent.
  await expect.poll(() => streams).toBe(2);
  expect(refreshes, "nothing was saved").toBe(0);

  await page.goto(`/${itemKey}`);
  await page.getByPlaceholder(/^Leave a comment/).fill("A whole thought");
  await page.getByRole("button", { name: "Comment", exact: true }).click();
  await expect(page.getByText("A whole thought")).toBeVisible();
  saved.fire();
  await expect(tab.getByText("A whole thought")).toBeVisible();
  await expect(comment).toHaveValue("Half a thought");
  expect(await tab.evaluate(() => window.scrollY)).toBe(300);
});

test("going back shows what changed while another page was open", async ({
  page,
  context,
  browser,
}) => {
  const key = uniqueKey();
  await createProject(page, key);
  const itemKey = await createItem(page, "Left while it changes", {
    description: Array.from({ length: 80 }, (_, n) => `Line ${String(n)}`).join(
      "\n\n",
    ),
  });
  const agent = await signInAgent(browser, page, `back-${key}`);

  const tab = await context.newPage();
  const hear = await replaceStream(tab);
  await tab.goto(`/${itemKey}`);
  const comment = tab.getByPlaceholder(/^Leave a comment/);
  await comment.fill("Half a thought");
  await tab.evaluate(() => {
    window.scrollTo(0, 300);
  });
  const sidebar = tab.getByRole("navigation", { name: "Main" });
  await sidebar.getByRole("link", { name: "Settings" }).click();
  await expect(tab).toHaveURL(/\/settings$/);
  await expect(tab.getByText(`back-${key}`)).toBeVisible();

  await callTool(agent, "add_comment", {
    key: itemKey,
    agent: "early-bird",
    body: "Said while Settings was open",
  });
  await hear(key);
  // Holds the new version of the ticket back until a dialog is open.
  const typed = signal();
  await tab.route(
    (url) => url.pathname === `/${itemKey}`,
    async (route) => {
      await typed.fired;
      await route.continue();
    },
  );
  await tab.goBack();
  await expect(comment).toHaveValue("Half a thought");
  await expect.poll(() => tab.evaluate(() => window.scrollY)).toBe(300);
  await tab.keyboard.press("ControlOrMeta+k");
  const search = tab.getByRole("dialog").getByRole("combobox");
  await search.fill("half a search");
  typed.fire();
  await expect(tab.getByText("Said while Settings was open")).toBeAttached();
  await expect(search).toHaveValue("half a search");
  await tab.keyboard.press("Escape");
  await expect(comment).toHaveValue("Half a thought");
  expect(await tab.evaluate(() => window.scrollY)).toBe(300);
  await agent.close();
});

test("going forward shows what changed while another page was open", async ({
  page,
  context,
  browser,
}) => {
  const key = uniqueKey();
  await createProject(page, key);
  const itemKey = await createItem(page, "Returned to while it changes");
  const agent = await signInAgent(browser, page, `forward-${key}`);

  const tab = await context.newPage();
  const hear = await replaceStream(tab);
  await tab.goto("/settings");
  await tab
    .getByRole("navigation", { name: "Main" })
    .getByRole("link", { name: new RegExp(`Project ${key}`) })
    .click();
  await tab.getByRole("link", { name: "Returned to while it changes" }).click();
  await expect(tab).toHaveURL(new RegExp(`/${itemKey}$`));
  await expect(tab.getByPlaceholder(/^Leave a comment/)).toBeVisible();
  // Past the board: a comment concerns it too, but not Settings.
  await tab.evaluate(() => {
    window.history.go(-2);
  });
  await expect(tab).toHaveURL(/\/settings$/);

  await callTool(agent, "add_comment", {
    key: itemKey,
    agent: "early-bird",
    body: "Said while Settings was open",
  });
  await hear(key);
  await tab.evaluate(() => {
    window.history.go(2);
  });
  await expect(tab).toHaveURL(new RegExp(`/${itemKey}$`));
  await expect(tab.getByText("Said while Settings was open")).toBeVisible();
  await agent.close();
});

test("going back renders a page again only if it may have changed since", async ({
  page,
  context,
}) => {
  const key = uniqueKey();
  await createProject(page, key);

  const tab = await context.newPage();
  const hear = await replaceStream(tab);
  let renders = 0;
  tab.on("request", (request) => {
    const headers = request.headers();
    if (headers.rsc && !headers["next-router-prefetch"]) renders += 1;
  });
  const sidebar = tab.getByRole("navigation", { name: "Main" });
  const settings = tab.getByRole("heading", { name: "Settings", level: 1 });
  const board = tab.getByRole("heading", {
    name: new RegExp(`Project ${key}`),
  });
  const openSettings = async () => {
    await sidebar.getByRole("link", { name: "Settings" }).click();
    await expect(settings).toBeVisible();
  };
  /** Goes back to the board, and lets every refresh that is due go out. */
  const rendersOnBack = async () => {
    await tab.waitForLoadState("networkidle");
    const before = renders;
    await tab.goBack();
    await expect(board).toBeVisible();
    await tab.clock.runFor(5_000);
    await tab.waitForLoadState("networkidle");
    return renders - before;
  };

  await tab.clock.install();
  await tab.goto(`/projects/${key}`);
  await openSettings();
  expect(await rendersOnBack(), "nothing changed").toBe(0);

  await openSettings();
  await hear("OTHER");
  expect(await rendersOnBack(), "another project changed").toBe(0);

  await openSettings();
  await hear(key);
  await sidebar
    .getByRole("link", { name: new RegExp(`Project ${key}`) })
    .click();
  await expect(board).toBeVisible();
  await openSettings();
  expect(await rendersOnBack(), "opened after the change").toBe(0);

  await openSettings();
  await hear(key);
  expect(await rendersOnBack(), "changed since").toBe(1);
  await openSettings();
  expect(await rendersOnBack(), "already shown").toBe(0);
});
