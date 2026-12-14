import { createItem, createProject, expect, test, uniqueKey } from "./fixtures";

test("pages follow along as changes happen elsewhere", async ({
  page,
  context,
}) => {
  const key = uniqueKey();
  await createProject(page, key);

  // A second tab watching the same board, like a phone left open.
  const watcher = await context.newPage();
  await watcher.goto(`/projects/${key}`);
  await expect(watcher.getByTestId("live-status")).toHaveAttribute(
    "data-state",
    "live",
  );

  const itemKey = await createItem(page, "Appears without a reload");
  await expect(
    watcher.getByRole("link", { name: "Appears without a reload" }),
  ).toBeVisible();

  // Watch the item page while the other tab moves it.
  await watcher.goto(`/${itemKey}`);
  await expect(watcher.getByTestId("live-status")).toHaveAttribute(
    "data-state",
    "live",
  );
  await page.goto(`/${itemKey}`);
  await page.getByRole("combobox", { name: "Stage" }).click();
  await page.getByRole("option", { name: /^Todo/ }).click();
  await expect(watcher.getByRole("combobox", { name: "Stage" })).toHaveText(
    /Todo/,
  );
  await expect(watcher.getByRole("list", { name: "History" })).toContainText(
    "moved it from Backlog to Todo",
  );
});

test("the event stream needs an Access token", async ({ playwright }) => {
  const anonymous = await playwright.request.newContext({
    baseURL: test.info().project.use.baseURL,
  });
  const response = await anonymous.get("/api/events");
  expect(response.status()).toBe(403);
  expect(await response.json()).toMatchObject({ error: "forbidden" });
  await anonymous.dispose();
});
