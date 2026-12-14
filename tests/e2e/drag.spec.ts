import type { Locator, Page } from "@playwright/test";
import { createItem, createProject, expect, test, uniqueKey } from "./fixtures";

/** Drags with the mouse in small steps, as a person would. */
async function drag(page: Page, from: Locator, to: Locator) {
  const start = await from.boundingBox();
  const end = await to.boundingBox();
  if (!start || !end) throw new Error("drag target is not visible");
  await page.mouse.move(start.x + start.width / 2, start.y + start.height / 2);
  await page.mouse.down();
  await page.mouse.move(
    start.x + start.width / 2,
    start.y + start.height / 2 + 10,
    { steps: 5 },
  );
  await page.mouse.move(end.x + end.width / 2, end.y + end.height / 2, {
    steps: 15,
  });
}

function stage(page: Page, name: string) {
  return page.getByRole("region", { name, exact: true });
}

function header(page: Page, name: string) {
  return stage(page, name).getByRole("button", { name: new RegExp(name) });
}

test("drag a ticket from Todo to In Progress", async ({ page }) => {
  const key = uniqueKey();
  await createProject(page, key);
  const itemKey = await createItem(page, "Faster cold start", {
    start: "Todo",
  });
  const row = stage(page, "Todo").locator(`li[data-key="${itemKey}"]`);
  await expect(row).toBeVisible();

  // In Progress is empty, so collapsed: its header takes the drop.
  await drag(page, row, header(page, "In Progress"));
  await expect(stage(page, "In Progress")).toHaveAttribute(
    "data-drop",
    "allowed",
  );
  await page.mouse.up();

  await expect(page.getByText(`Moved ${itemKey} to In Progress`)).toBeVisible();
  await expect(stage(page, "In Progress")).toContainText("Faster cold start");
  await expect(stage(page, "Todo")).not.toContainText("Faster cold start");
  // Dropping didn't follow the row's link.
  await expect(page).toHaveURL(new RegExp(`/projects/${key}$`));

  // It's saved, not just shown.
  await page.reload();
  await expect(stage(page, "In Progress")).toContainText("Faster cold start");
});

test("a refused drag snaps back and says why", async ({ page }) => {
  const key = uniqueKey();
  await createProject(page, key);
  const itemKey = await createItem(page, "Crash when saving a draft", {
    start: "Triaged (ready ticket)",
  });

  await page.getByRole("link", { name: "Crash when saving a draft" }).click();
  await page.getByRole("button", { name: "Add question" }).click();
  await page
    .getByLabel("Questions", { exact: true })
    .fill("Does it happen on mobile too?");
  await page
    .getByRole("dialog")
    .getByRole("button", { name: "Add question" })
    .click();
  await expect(page.getByTestId("question-1")).toBeVisible();
  await page.goto(`/projects/${key}`);

  const row = stage(page, "Triaged").locator(`li[data-key="${itemKey}"]`);
  await drag(page, row, header(page, "Todo"));
  // Stages it can't move to look disabled while dragging.
  await expect(stage(page, "Todo")).toHaveAttribute("data-drop", "refused");
  await expect(stage(page, "Backlog")).toHaveAttribute("data-drop", "allowed");
  await page.mouse.up();

  await expect(
    page.getByText(
      `${itemKey} has 1 unanswered question, so it can't move to Todo yet.`,
    ),
  ).toBeVisible();
  await expect(stage(page, "Triaged")).toContainText(
    "Crash when saving a draft",
  );
  await expect(stage(page, "Todo")).not.toContainText(
    "Crash when saving a draft",
  );
  await expect(stage(page, "Todo")).not.toHaveAttribute("data-drop");
});

test("the Move to menu moves a ticket from the keyboard", async ({ page }) => {
  const key = uniqueKey();
  await createProject(page, key);
  const itemKey = await createItem(page, "Paginate the audit log", {
    start: "Todo",
  });

  const trigger = page.getByRole("button", { name: `Move ${itemKey} to…` });
  await trigger.focus();
  await page.keyboard.press("Enter");
  const menu = page.getByRole("menu");
  await expect(menu).toBeVisible();
  // The current stage is marked and can't be picked.
  await expect(menu.getByRole("menuitem", { name: "Todo" })).toHaveAttribute(
    "aria-disabled",
    "true",
  );
  await menu.getByRole("menuitem", { name: "In Review" }).focus();
  await page.keyboard.press("Enter");

  await expect(page.getByText(`Moved ${itemKey} to In Review`)).toBeVisible();
  await expect(stage(page, "In Review")).toContainText(
    "Paginate the audit log",
  );
});
