import { createItem, createProject, expect, test, uniqueKey } from "./fixtures";

test("answering a question from a phone", async ({ page }) => {
  const key = uniqueKey();
  await createProject(page, key, `Phone ${key}`);
  const itemKey = await createItem(page, "Check the signup copy");
  await page.goto(`/${itemKey}`);
  await page.getByRole("button", { name: "Add question" }).click();
  await page
    .getByLabel("Questions", { exact: true })
    .fill("Formal or casual tone?");
  await page
    .getByRole("dialog")
    .getByRole("button", { name: "Add question" })
    .click();

  // Navigate there the way you would on a phone: through the sidebar sheet.
  await page.goto("/");
  await page.getByRole("button", { name: "Toggle Sidebar" }).click();
  await page.getByRole("link", { name: `Phone ${key}` }).click();
  await page.getByRole("link", { name: "Check the signup copy" }).click();

  const question = page.getByTestId("question-1");
  await expect(question).toBeInViewport();
  await question.getByLabel("Answer to Q1").fill("Casual.");
  await question.getByRole("button", { name: "Answer" }).click();
  await expect(question).toBeHidden();
});

test("attaching from a phone", async ({ page }) => {
  const key = uniqueKey();
  await createProject(page, key, `Phone ${key}`);
  const itemKey = await createItem(page, "Photo from my phone");
  await page.goto(`/${itemKey}`);
  const attach = page.getByRole("button", { name: "Attach" });
  await attach.scrollIntoViewIfNeeded();
  await expect(attach).toBeInViewport();
  // The picker offers photos and videos (the camera roll), not just files.
  const [chooser] = await Promise.all([
    page.waitForEvent("filechooser"),
    attach.click(),
  ]);
  expect(chooser.isMultiple()).toBe(true);
  await chooser.setFiles({
    name: "photo.png",
    mimeType: "image/png",
    buffer: Buffer.from(
      "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==",
      "base64",
    ),
  });
  await expect(page.getByRole("textbox", { name: "Comment" })).toHaveValue(
    /!\[photo\.png\]\(\/attachments\//,
  );
  const width = await page.evaluate(() => document.documentElement.scrollWidth);
  expect(width).toBeLessThanOrEqual(page.viewportSize()?.width ?? 0);
});

// Runs at the phone's width and a desktop one (TT-31).
for (const width of [390, 1280]) {
  test(`the header separator sits beside the sidebar button at ${String(width)} px`, async ({
    page,
  }) => {
    await page.setViewportSize({ width, height: 844 });
    await page.goto("/");
    const header = page.locator("header");
    const button = await header
      .getByRole("button", { name: "Toggle Sidebar" })
      .boundingBox();
    const line = await header.locator('[data-slot="separator"]').boundingBox();
    if (!button || !line) throw new Error("header not rendered");
    // A short vertical line, right of the button and centred on it.
    expect(line.width).toBeCloseTo(1, 1);
    expect(line.height).toBeCloseTo(16, 1);
    expect(line.x).toBeGreaterThanOrEqual(button.x + button.width);
    const centre = (box: typeof line) => box.y + box.height / 2;
    expect(Math.abs(centre(line) - centre(button))).toBeLessThanOrEqual(0.5);
  });
}

test("opening In progress from the phone sidebar", async ({ page }) => {
  await page.goto("/");
  await page.getByRole("button", { name: "Toggle Sidebar" }).click();
  await page.getByRole("link", { name: "In progress" }).click();
  await expect(
    page.getByRole("heading", { level: 1, name: "In progress" }),
  ).toBeVisible();
  // The sheet closes so the page is usable.
  await expect(page.getByRole("link", { name: "In progress" })).toBeHidden();
});
