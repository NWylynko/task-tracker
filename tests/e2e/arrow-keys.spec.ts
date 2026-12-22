import type { Page } from "@playwright/test";
import { createItem, createProject, expect, test, uniqueKey } from "./fixtures";

/** TT-26: left and right step through the list a ticket was opened from. */

async function expectOn(page: Page, itemKey: string, title: string) {
  await expect(page).toHaveURL(new RegExp(`/${itemKey}$`));
  await expect(page.getByRole("heading", { level: 1 })).toHaveText(title);
}

test("arrow keys walk the filtered column a ticket was opened from", async ({
  page,
}) => {
  const key = uniqueKey();
  await createProject(page, key);
  // Newest first within a priority, so the column reads third, second, first.
  const first = await createItem(page, "Webhook first", { start: "Todo" });
  await createItem(page, "Unrelated", { start: "Todo" });
  const second = await createItem(page, "Webhook second", { start: "Todo" });
  // The dialog remembers the last stage picked, so say Backlog.
  await createItem(page, "Webhook in the backlog", {
    start: "Backlog (raw issue)",
  });
  const third = await createItem(page, "Webhook third", { start: "Todo" });

  await page.getByLabel("Search this project").fill("webhook");
  await expect(page).toHaveURL(/q=webhook/);
  await expect(page.getByRole("link", { name: "Unrelated" })).toBeHidden();
  const board = page.url();
  const column = page.getByRole("region", { name: "Todo" });
  const order = await column
    .getByRole("link")
    .evaluateAll((links) =>
      links.map((link) => link.getAttribute("href")?.slice(1)),
    );
  expect([...order].sort()).toEqual([first, second, third].sort());
  const titles: Record<string, string> = {
    [first]: "Webhook first",
    [second]: "Webhook second",
    [third]: "Webhook third",
  };
  const at = (index: number) => {
    const itemKey = order[index] ?? "";
    return [itemKey, titles[itemKey] ?? ""] as const;
  };

  await column.getByRole("link").first().click();
  await expectOn(page, ...at(0));
  // The start of the list: nothing before it.
  await expect(
    page.getByRole("button", { name: "Previous ticket" }),
  ).toBeDisabled();
  await page.keyboard.press("ArrowLeft");
  await page.keyboard.press("ArrowRight");
  await expectOn(page, ...at(1));
  await page.keyboard.press("ArrowRight");
  await expectOn(page, ...at(2));
  // The end: no wrapping round, and the backlog isn't in this list.
  await expect(
    page.getByRole("button", { name: "Next ticket" }),
  ).toBeDisabled();
  await page.keyboard.press("ArrowRight");
  await page.keyboard.press("ArrowLeft");
  await expectOn(page, ...at(1));
  // The list survives a reload.
  await page.reload();
  await expectOn(page, ...at(1));
  // Retried: the keys work once the reloaded page has hydrated.
  await expect(async () => {
    await page.keyboard.press("ArrowLeft");
    await expect(page).toHaveURL(new RegExp(`/${at(0)[0]}$`), {
      timeout: 1000,
    });
  }).toPass();
  await expectOn(page, ...at(0));
  // Quick presses aren't lost while a page loads.
  await page.keyboard.press("ArrowRight");
  await page.keyboard.press("ArrowRight");
  await expectOn(page, ...at(2));

  // The buttons do the same, for touch.
  await page.getByRole("link", { name: /^Previous ticket/ }).click();
  await expectOn(page, ...at(1));

  // Steps replace the history entry: Back is the list, filters and all.
  await page.goBack();
  await expect(page).toHaveURL(board);
  await expect(column.getByRole("link")).toHaveCount(3);
});

test("arrow keys are left alone in text, menus and dialogs", async ({
  page,
}) => {
  const key = uniqueKey();
  await createProject(page, key);
  await createItem(page, "One");
  await createItem(page, "Two");
  await createItem(page, "Three");
  await page
    .getByRole("region", { name: "Backlog" })
    .getByRole("link")
    .nth(1)
    .click();
  const heading = page.getByRole("heading", { level: 1 });
  await expect(heading).toBeVisible();
  const title = (await heading.textContent()) ?? "";
  const url = page.url();
  async function pressBoth() {
    await page.keyboard.press("ArrowLeft");
    await page.keyboard.press("ArrowRight");
    await page.keyboard.press("ArrowRight");
  }

  const comment = page.getByRole("textbox", { name: "Comment" });
  await comment.fill("Typing");
  await pressBoth();
  await expect(comment).toBeFocused();
  await comment.blur();

  await page.getByRole("button", { name: "Add question" }).click();
  await expect(page.getByRole("dialog")).toBeVisible();
  await page.getByRole("dialog").getByRole("button", { name: "Close" }).focus();
  await pressBoth();
  await page.keyboard.press("Escape");
  await expect(page.getByRole("dialog")).toBeHidden();

  for (const modifier of ["Shift", "Control", "Alt", "Meta"]) {
    // Dispatched, so the browser's own Alt+Left (Back) isn't involved.
    await page.evaluate((name) => {
      document.body.dispatchEvent(
        new KeyboardEvent("keydown", {
          key: "ArrowRight",
          bubbles: true,
          [`${name.toLowerCase().replace("control", "ctrl")}Key`]: true,
        }),
      );
    }, modifier);
  }
  // Long enough for a stray navigation to show.
  await page.waitForTimeout(500);
  await expect(page).toHaveURL(url);
  await expect(heading).toHaveText(title);

  await page.keyboard.press("ArrowRight");
  await expect(page).not.toHaveURL(url);
});

test("a direct link steps through the project's order", async ({ page }) => {
  const key = uniqueKey();
  await createProject(page, key);
  const backlog = await createItem(page, "In the backlog");
  const todo = await createItem(page, "Ready to go", { start: "Todo" });

  await page.goto(`/${backlog}`);
  await expect(
    page.getByRole("link", { name: `Next ticket: ${todo}` }),
  ).toBeVisible();
  // Retried: the keys work once the page has hydrated.
  await expect(async () => {
    await page.keyboard.press("ArrowRight");
    await expect(page).toHaveURL(new RegExp(`/${todo}$`), { timeout: 1000 });
  }).toPass();
  await expectOn(page, todo, "Ready to go");
  await page.keyboard.press("ArrowLeft");
  await expectOn(page, backlog, "In the backlog");
});
