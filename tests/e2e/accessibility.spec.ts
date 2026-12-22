import AxeBuilder from "@axe-core/playwright";
import type { Page } from "@playwright/test";
import { expect, test, uniqueKey } from "./fixtures";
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

async function audit(page: Page, label: string, found: string[]) {
  const results = await new AxeBuilder({ page }).withTags(TAGS).analyze();
  for (const violation of results.violations) {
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
    found.push(`${label}: ${violation.id} (${violation.help}) at ${targets}`);
  }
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

test("every screen meets WCAG 2.2 AA, in light and dark", async ({
  page,
  browser,
}) => {
  test.setTimeout(120_000);
  const key = uniqueKey("A");
  const name = `Accessible ${key}`;
  const label = `a11y-${key.toLowerCase()}`;
  // Branches are unique per repo, so a retry needs a repo of its own.
  const repo = `acme/${key.toLowerCase()}`;

  // A project with tickets in every state, filled in by an agent.
  const agent = await signInAgent(browser, page, `a11y-${key.toLowerCase()}`);
  await callTool(agent, "manage_project", {
    action: "create",
    key,
    name,
    description: "Every state a ticket can be in.",
    repos: [repo],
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
      "Deliveries **fail** and never retry.\n\n- [ ] backoff\n- [x] logging\n\n```ts\nconst attempts = 5;\n```\n\n>>> Agent notes\nThe worker is in `src/worker.ts`.\n>>>",
  });
  const base = await create("Webhook queue", { status: "todo" });
  const questioned = await create("Export a project as CSV", {
    type: "feature",
  });
  await callTool(agent, "ask_questions", {
    key: questioned,
    questions: ["Include comments? (a) yes (b) no. I recommend (b)."],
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
  const dup = await create("Webhooks don't retry");
  await callTool(agent, "hold_item", {
    key: dup,
    kind: "canceled",
    reason: "Same issue.",
    duplicateOf: ticket,
  });
  await agent.close();

  const found: string[] = [];
  for (const scheme of ["light", "dark"] as const) {
    await page.emulateMedia({ colorScheme: scheme, reducedMotion: "reduce" });

    await page.goto("/");
    await settled(page, name);
    await audit(page, `${scheme} home`, found);

    await page.goto(`/projects/${key}`);
    await settled(page, name);
    await audit(page, `${scheme} board`, found);

    await page.goto(`/${ticket}`);
    await settled(page, name);
    await audit(page, `${scheme} item`, found);

    await page.goto(`/${questioned}`);
    await settled(page, name);
    await audit(page, `${scheme} item with a question`, found);

    await page.goto("/parked");
    await settled(page, name);
    await audit(page, `${scheme} parked`, found);

    await page.goto("/canceled");
    await settled(page, name);
    await audit(page, `${scheme} canceled`, found);

    await page.goto("/settings");
    await settled(page, name);
    await audit(page, `${scheme} settings`, found);

    await page.goto(`/${key}-999`);
    await expect(
      page.getByRole("heading", { level: 1, name: "Not found" }),
    ).toBeVisible();
    await audit(page, `${scheme} not found`, found);

    await page.goto(`/projects/${key}`);
    await settled(page, name);
    await page.getByRole("button", { name: "New item" }).click();
    await expect(page.getByRole("dialog")).toBeVisible();
    await audit(page, `${scheme} new item dialog`, found);
    await page.keyboard.press("Escape");

    await page.keyboard.press("ControlOrMeta+k");
    await expect(page.getByRole("dialog")).toBeVisible();
    await page.keyboard.type("webhook");
    // Other tests' tickets can match too; wait for this one by its key.
    await expect(
      page.getByRole("option", { name: new RegExp(`${ticket}\\b`) }),
    ).toBeVisible();
    await audit(page, `${scheme} command palette`, found);
    await page.keyboard.press("Escape");
  }

  // A phone.
  await page.emulateMedia({ colorScheme: "light" });
  await page.setViewportSize({ width: 412, height: 915 });
  await page.goto(`/projects/${key}`);
  await settled(page, name);
  await audit(page, "phone board", found);
  await page.goto(`/${ticket}`);
  await settled(page, name);
  await audit(page, "phone item", found);

  // The page an agent's browser shows, without Access.
  const agentContext = await browser.newContext();
  const agentPage = await agentContext.newPage();
  await openConnect(agentPage, (await registerAgent("A11y")).authorizeUrl);
  await audit(agentPage, "connect", found);
  await agentPage.emulateMedia({ colorScheme: "dark" });
  await audit(agentPage, "dark connect", found);
  await agentContext.close();

  expect(found).toEqual([]);
});
