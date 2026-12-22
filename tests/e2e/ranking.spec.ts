import type { Page } from "@playwright/test";
import { createItem, createProject, expect, test, uniqueKey } from "./fixtures";

/** TT-34: projects with one strict order instead of priorities. */

const todo = (page: Page) =>
  page.getByRole("region", { name: "Todo", exact: true });

/** The Todo stage's keys, top to bottom. */
function order(page: Page) {
  return todo(page)
    .locator("li[data-key]")
    .evaluateAll((rows) => rows.map((row) => row.getAttribute("data-key")));
}

async function setOrder(page: Page, key: string, option: string) {
  await page.goto("/settings");
  const form = page.getByRole("form", { name: `${key} settings` });
  await form.getByLabel("Ticket order").click();
  await page.getByRole("option", { name: option }).click();
  await form.getByRole("button", { name: "Save" }).click();
  await expect(page.getByText(`Saved ${key}`)).toBeVisible();
  await page.goto(`/projects/${key}`);
}

test("a ranked project is ordered by dragging and from the keyboard", async ({
  page,
}) => {
  const key = uniqueKey("R");
  await createProject(page, key);
  const a = await createItem(page, "First in", { start: "Todo" });
  const b = await createItem(page, "Second in", { start: "Todo" });
  const c = await createItem(page, "Third in", { start: "Todo" });
  await page.goto(`/${b}`);
  await page.getByRole("combobox", { name: "Priority" }).click();
  await page.getByRole("option", { name: "High" }).click();
  await expect(page.getByRole("combobox", { name: "Priority" })).toContainText(
    "High",
  );

  await setOrder(page, key, "By ranking");
  // It starts in the order it had: priority, then age.
  await expect.poll(() => order(page)).toEqual([b, a, c]);
  const row = (item: string) => todo(page).locator(`li[data-key="${item}"]`);
  await expect(row(b)).toContainText("Rank 1");
  await expect(row(c)).toContainText("Rank 3");

  // No priority anywhere.
  await expect(todo(page).getByLabel("High")).toHaveCount(0);
  await page.getByRole("button", { name: "Filter" }).click();
  await expect(page.getByRole("menu")).toBeVisible();
  await expect(page.getByRole("menu").getByText("Priority")).toHaveCount(0);
  await page.keyboard.press("Escape");
  await page.getByRole("button", { name: "New item" }).click();
  await expect(page.getByRole("dialog").getByLabel("Title")).toBeVisible();
  await expect(page.getByRole("dialog").getByLabel("Priority")).toHaveCount(0);
  await page.keyboard.press("Escape");
  await expect(page.getByRole("dialog")).toHaveCount(0);

  // Dropping the last on the first puts it there.
  const from = await row(c).boundingBox();
  const to = await row(b).boundingBox();
  if (!from || !to) throw new Error("rows are not visible");
  const x = from.x + from.width / 2;
  await page.mouse.move(x, from.y + from.height / 2);
  await page.mouse.down();
  await page.mouse.move(x, from.y + from.height / 2 - 10, { steps: 5 });
  await page.mouse.move(x, to.y + to.height / 2, { steps: 15 });
  await expect(row(b)).toHaveAttribute("data-insert", "before");
  await page.mouse.up();
  await expect(page.getByText(`Ranked ${c} above ${b}`)).toBeVisible();
  await expect.poll(() => order(page)).toEqual([c, b, a]);

  // From the keyboard, twice in a row: the focus stays on the ticket.
  const menu = page.getByRole("button", { name: `Move ${c} to…` });
  await menu.focus();
  for (const expected of [
    [b, c, a],
    [b, a, c],
  ]) {
    await page.keyboard.press("Enter");
    await page.getByRole("menuitem", { name: "Down", exact: true }).focus();
    await page.keyboard.press("Enter");
    await expect.poll(() => order(page)).toEqual(expected);
    await expect(menu).toBeFocused();
  }
  await expect(page.getByText(`Ranked ${c} below ${a}`)).toBeVisible();

  // It's saved, and the ticket's page says where it stands.
  await page.reload();
  await expect.poll(() => order(page)).toEqual([b, a, c]);
  await page.goto(`/${c}`);
  await expect(page.getByText("Number 3 in Todo")).toBeVisible();
  await expect(page.getByRole("combobox", { name: "Priority" })).toHaveCount(0);
  await expect(page.getByRole("list", { name: "History" })).toContainText(
    `ranked it below ${a}`,
  );

  // Switching back restores the priorities.
  await setOrder(page, key, "By priority");
  await expect(row(b).getByLabel("High")).toBeVisible();
  await expect(row(b)).not.toContainText("Rank");
});
