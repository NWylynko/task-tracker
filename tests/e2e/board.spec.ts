import { createItem, createProject, expect, test, uniqueKey } from "./fixtures";

test("the board groups by stage and filters by search", async ({ page }) => {
  const key = uniqueKey();
  await createProject(page, key);
  await createItem(page, "Dark mode toggle", {
    description: "Respect the system colour scheme.",
  });
  await createItem(page, "Faster cold start", { start: "Todo" });

  await expect(page.getByRole("region", { name: "Backlog" })).toContainText(
    "Dark mode toggle",
  );
  await expect(page.getByRole("region", { name: "Todo" })).toContainText(
    "Faster cold start",
  );

  // Full-text search reaches the description.
  await page.getByLabel("Search this project").fill("colour scheme");
  await expect(page).toHaveURL(/q=colour/);
  await expect(
    page.getByRole("link", { name: "Dark mode toggle" }),
  ).toBeVisible();
  await expect(
    page.getByRole("link", { name: "Faster cold start" }),
  ).toBeHidden();

  // So does a pasted line with a long run of dashes in it.
  await page
    .getByLabel("Search this project")
    .fill(`colour ${"-".repeat(60)} scheme`);
  await expect(page).toHaveURL(/q=colour\S*-{60}/);
  await expect(
    page.getByRole("link", { name: "Dark mode toggle" }),
  ).toBeVisible();
  await expect(
    page.getByRole("link", { name: "Faster cold start" }),
  ).toBeHidden();

  await page.getByRole("button", { name: "Clear" }).click();
  await expect(
    page.getByRole("link", { name: "Faster cold start" }),
  ).toBeVisible();
});

test("the command palette finds tickets and opens them", async ({ page }) => {
  const key = uniqueKey();
  await createProject(page, key);
  const itemKey = await createItem(page, "Paginate the audit log");

  await page.keyboard.press("ControlOrMeta+k");
  await page
    .getByPlaceholder("Search tickets, or type a command…")
    .fill("audit log");
  await page.getByRole("option", { name: new RegExp(itemKey) }).click();
  await expect(page).toHaveURL(new RegExp(`/${itemKey}$`));
  await expect(page.getByRole("heading", { level: 1 })).toHaveText(
    "Paginate the audit log",
  );
});

test("unknown tickets show a not-found page", async ({ page }) => {
  // The status is already sent when the page streams, so check the content.
  await page.goto("/NOPE-404");
  await expect(
    page.getByText("There's no project or ticket here."),
  ).toBeVisible();
  await page.goto("/projects/NOPE");
  await expect(
    page.getByText("There's no project or ticket here."),
  ).toBeVisible();
});
