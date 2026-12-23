import AxeBuilder from "@axe-core/playwright";
import type { Browser, Page } from "@playwright/test";
import { expect, signInOwner, test as base, uniqueKey } from "./fixtures";
import {
  callTool,
  openConnect,
  registerAgent,
  signInAgent,
} from "./support/agent";

/** WCAG 2.2 A and AA, plus axe's best practices (landmarks, headings). */
const TAGS = [
  "wcag2a",
  "wcag2aa",
  "wcag21a",
  "wcag21aa",
  "wcag22aa",
  "best-practice",
];

/** Fails with every violation on the page, and where it is. */
async function audit(page: Page) {
  const results = await new AxeBuilder({ page }).withTags(TAGS).analyze();
  const found = results.violations.map((violation) => {
    const targets = violation.nodes
      .slice(0, 5)
      .map((node) => {
        // Contrast findings carry the measured colours and ratio.
        const data = node.any[0]?.data as
          | { fgColor?: string; bgColor?: string; contrastRatio?: number }
          | undefined;
        const contrast = data?.contrastRatio
          ? ` [${data.fgColor ?? ""} on ${data.bgColor ?? ""} = ${String(data.contrastRatio)}]`
          : "";
        return `${node.target.join(" ")}${contrast}`;
      })
      .join(" | ");
    return `${violation.id} (${violation.help}) at ${targets}`;
  });
  expect(found).toEqual([]);
}

/**
 * Waits until the page has finished streaming: live updates connected, the
 * page's heading in, and (on wide screens) the sidebar's project list loaded.
 */
async function settled(page: Page, project: string) {
  await expect(page.getByTestId("live-status")).toHaveAttribute(
    "data-state",
    "live",
  );
  await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
  const nav = page.getByRole("navigation", { name: "Main" });
  if (await nav.isVisible()) {
    await expect(nav.getByRole("link", { name: project })).toBeVisible();
  }
}

type Seeded = {
  /** A project ordered by rank. */
  ranked: { key: string; name: string };
  /** The project's key and name. */
  key: string;
  name: string;
  /** A claimed ticket in a PR, with a stack, progress and discussion. */
  ticket: string;
  /** A ticket with an open question and a parked sub-item. */
  questioned: string;
};

/** A project with tickets in every state, filled in by an agent. */
async function seedEveryState(browser: Browser, owner: Page): Promise<Seeded> {
  const key = uniqueKey("A");
  const name = `Accessible ${key}`;
  const label = `a11y-${key.toLowerCase()}`;
  // Branches are unique per repo, so a retry needs a repo of its own.
  const repo = `acme/${key.toLowerCase()}`;

  const agent = await signInAgent(browser, owner, `a11y-${key.toLowerCase()}`);
  await callTool(agent, "manage_project", {
    action: "create",
    key,
    name,
    description: "Every state a ticket can be in.",
    repos: [repo],
    website: `https://${key.toLowerCase()}.example.com`,
  });
  await callTool(agent, "manage_labels", {
    action: "create",
    name: label,
    color: "purple",
  });
  const create = async (title: string, extra: Record<string, unknown> = {}) =>
    String(
      (
        await callTool(agent, "create_item", {
          project: key,
          title,
          type: "feature",
          ...extra,
        })
      ).key,
    );
  const ticket = await create("Retry failed webhook deliveries", {
    type: "bug",
    priority: "urgent",
    labels: [label],
    status: "todo",
    description:
      "Deliveries **fail** and never retry.\n\n- [ ] backoff\n- [x] logging\n\n```ts\nconst attempts = 5;\n// A parameter, a comment and a line that has to scroll (TT-44).\nexport const backoff = (attempt: number, baseMs: number, maxMs: number) => Math.min(maxMs, baseMs * 2 ** attempt) + Math.round(Math.random() * baseMs);\n```\n\n>>> Agent notes\nThe worker is in `src/worker.ts`.\n>>>",
  });
  const base = await create("Webhook queue", { status: "todo" });
  const questioned = await create("Export a project as CSV", {
    type: "feature",
  });
  await callTool(agent, "ask_questions", {
    key: questioned,
    questions: [
      "Which columns?",
      {
        body: "Include comments? I'd leave them out.",
        options: ["Include comments", "Leave comments out"],
        recommended: 2,
      },
    ],
  });
  const child = await create("Escape commas in titles", {
    parent: questioned,
    priority: "low",
  });
  await callTool(agent, "link_items", {
    from: base,
    to: ticket,
    kind: "blocks",
  });
  await callTool(agent, "claim_item", {
    key: base,
    agent: "builder",
    start: true,
  });
  await callTool(agent, "record_work", {
    key: base,
    agent: "builder",
    repo,
    branch: "feat/queue",
    pr: { number: 3, url: `https://github.com/${repo}/pull/3` },
  });
  await callTool(agent, "claim_item", {
    key: ticket,
    agent: "builder",
    start: true,
  });
  await callTool(agent, "record_work", {
    key: ticket,
    agent: "builder",
    repo,
    branch: "fix/retry",
    pr: {
      number: 4,
      url: `https://github.com/${repo}/pull/4`,
      title: "Retry with backoff",
    },
    stackedOn: "#3",
  });
  await callTool(agent, "post_progress", {
    key: ticket,
    agent: "builder",
    repo,
    branch: "fix/retry",
    body: "Backoff in place; CI running.",
  });
  await callTool(agent, "add_comment", {
    key: ticket,
    agent: "reviewer",
    body: "Should we cap the delay at **1 hour**?",
  });
  await callTool(agent, "move_item", {
    key: ticket,
    agent: "builder",
    to: "in_pr",
  });
  await callTool(agent, "hold_item", {
    key: child,
    kind: "parked",
    reason: "Waiting on the CSV library.",
  });
  // Steps for the owner: one holds up the ticket, one is just linked to it.
  for (const kind of ["blocks", "related"]) {
    const manual = await create(`Set the webhook secret (${kind})`, {
      owner: true,
      status: "todo",
    });
    await callTool(agent, "link_items", { from: manual, to: ticket, kind });
  }
  const dup = await create("Webhooks don't retry");
  await callTool(agent, "hold_item", {
    key: dup,
    kind: "canceled",
    reason: "Same issue.",
    duplicateOf: ticket,
  });
  const ranked = { key: `${key}R`, name: `Ranked ${key}` };
  await callTool(agent, "manage_project", {
    action: "create",
    ...ranked,
    ordering: "rank",
  });
  for (const title of ["Ship the importer", "Then the exporter"]) {
    await callTool(agent, "create_item", {
      project: ranked.key,
      title,
      type: "feature",
      status: "todo",
    });
  }
  await agent.close();
  return { key, name, ticket, questioned, ranked };
}

/**
 * The seeded project is only read by the tests, so they share it: each test
 * is one screen in one colour scheme, and seeding has a time budget of its
 * own.
 */
const test = base.extend<object, { seeded: Seeded }>({
  seeded: [
    async ({ browser }, use) => {
      const context = await browser.newContext();
      await signInOwner(context);
      const seeded = await seedEveryState(browser, await context.newPage());
      await context.close();
      await use(seeded);
    },
    { scope: "worker", timeout: 60_000 },
  ],
});

type Open = (page: Page, seeded: Seeded) => Promise<void>;

async function visit(page: Page, path: string, project: string) {
  await page.goto(path);
  await settled(page, project);
}

const openBoard: Open = (page, { key, name }) =>
  visit(page, `/projects/${key}`, name);
const openItem: Open = (page, { ticket, name }) =>
  visit(page, `/${ticket}`, name);

/** What a code block looks like, apart from its syntax colours. */
function boxStyle(element: Element) {
  const style = getComputedStyle(element);
  return Object.fromEntries(
    [
      "color",
      "background-color",
      "border",
      "border-radius",
      "padding",
      "margin",
      "font-size",
      "line-height",
      "overflow-x",
    ].map((name) => [name, style.getPropertyValue(name)]),
  );
}

// The preview has no syntax colours, but its code blocks look the same
// otherwise (TT-40).
const openPreview: Open = async (page, seeded) => {
  await openItem(page, seeded);
  const block = page
    .locator(".markdown pre")
    .filter({ hasText: "const attempts" });
  await expect(block).toHaveCount(1);
  const saved = await block.evaluate(boxStyle);
  await page.getByRole("button", { name: "Edit description" }).click();
  await page.getByRole("tab", { name: "Preview" }).first().click();
  await expect(page.locator(".shiki")).toHaveCount(0);
  await expect(block).toBeVisible();
  expect(await block.evaluate(boxStyle)).toEqual(saved);
};

/** Every screen of the app, and how to get it ready to audit. */
const SCREENS: Record<string, Open> = {
  home: (page, { name }) => visit(page, "/", name),
  board: openBoard,
  item: openItem,
  "description preview": openPreview,
  "success message": async (page, { name }) => {
    await visit(page, "/settings", name);
    // Unique, so a retry can create it again.
    const label = uniqueKey("toast-");
    await page.getByRole("textbox", { name: "New label name" }).fill(label);
    await page.getByRole("button", { name: "Add", exact: true }).click();
    const toast = page
      .locator("[data-sonner-toast][data-type=success]")
      .filter({ hasText: `Created ${label}` });
    // It stays for as long as the pointer is on it.
    await toast.hover();
    await expect(toast).toHaveCSS("opacity", "1");
  },
  "ranked board": (page, { ranked }) =>
    visit(page, `/projects/${ranked.key}`, ranked.name),
  "item with a question": (page, { questioned, name }) =>
    visit(page, `/${questioned}`, name),
  inbox: (page, { name }) => visit(page, "/inbox", name),
  manual: (page, { name }) => visit(page, "/manual", name),
  parked: (page, { name }) => visit(page, "/parked", name),
  canceled: (page, { name }) => visit(page, "/canceled", name),
  settings: (page, { name }) => visit(page, "/settings", name),
  "not found": async (page, { key }) => {
    await page.goto(`/${key}-999`);
    await expect(
      page.getByRole("heading", { level: 1, name: "Not found" }),
    ).toBeVisible();
  },
  "new item dialog": async (page, seeded) => {
    await openBoard(page, seeded);
    await page.getByRole("button", { name: "New item" }).click();
    await expect(page.getByRole("dialog")).toBeVisible();
  },
  "command palette": async (page, seeded) => {
    await openBoard(page, seeded);
    await page.keyboard.press("ControlOrMeta+k");
    await expect(page.getByRole("dialog")).toBeVisible();
    await page.keyboard.type("webhook");
    // Other tests' tickets can match too; wait for this one by its key.
    await expect(
      page.getByRole("option", { name: new RegExp(`${seeded.ticket}\\b`) }),
    ).toBeVisible();
  },
};

test.describe("WCAG 2.2 AA", () => {
  // One worker, in order: seeding once instead of once per worker is faster,
  // and stays under the server's limit on agent registrations.
  test.describe.configure({ mode: "default" });

  for (const scheme of ["light", "dark"] as const) {
    for (const [name, open] of Object.entries(SCREENS)) {
      test(`${name}, ${scheme}`, async ({ page, seeded }) => {
        await page.emulateMedia({
          colorScheme: scheme,
          reducedMotion: "reduce",
        });
        await open(page, seeded);
        await audit(page);
      });
    }

    // The page an agent's browser shows, without Access.
    test(`connect, ${scheme}`, async ({ browser }) => {
      const context = await browser.newContext({ colorScheme: scheme });
      const page = await context.newPage();
      await openConnect(page, (await registerAgent("A11y")).authorizeUrl);
      await audit(page);
      await context.close();
    });
  }

  for (const [name, open] of [
    ["board", openBoard],
    ["item", openItem],
    ["description preview", openPreview],
  ] as const) {
    test(`${name} on a phone`, async ({ page, seeded }) => {
      await page.emulateMedia({
        colorScheme: "light",
        reducedMotion: "reduce",
      });
      await page.setViewportSize({ width: 412, height: 915 });
      await open(page, seeded);
      await audit(page);
    });
  }
});
