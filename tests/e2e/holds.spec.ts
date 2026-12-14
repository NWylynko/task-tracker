import { createItem, createProject, expect, test, uniqueKey } from "./fixtures";

test("parking keeps the stage, hides the item, and unparking brings it back", async ({
  page,
}) => {
  const key = uniqueKey();
  await createProject(page, key);
  const itemKey = await createItem(page, "Rewrite the importer", {
    start: "Triaged (ready ticket)",
  });
  await page.goto(`/${itemKey}`);

  await page.getByRole("button", { name: "More actions" }).click();
  await page.getByRole("menuitem", { name: "Park…" }).click();
  await page.getByLabel("Reason").fill("After the storage migration");
  await page.getByRole("dialog").getByRole("button", { name: "Park" }).click();

  await expect(page.getByTestId("hold-banner")).toContainText(
    "After the storage migration",
  );
  await page.getByRole("combobox", { name: "Stage" }).click();
  await expect(page.getByRole("option", { name: /^Todo/ })).toBeDisabled();
  await page.keyboard.press("Escape");

  // Off the board, onto the Parked list.
  await page.goto(`/projects/${key}`);
  await expect(
    page.getByRole("link", { name: "Rewrite the importer" }),
  ).toBeHidden();
  await expect(page.getByRole("link", { name: "1 parked" })).toBeVisible();
  await page.goto(`/parked?project=${key}`);
  const row = page
    .getByRole("listitem")
    .filter({ hasText: "Rewrite the importer" });
  await expect(row).toContainText("After the storage migration");

  await row.getByRole("button", { name: "Unpark" }).click();
  await expect(row).toBeHidden();
  await page.goto(`/projects/${key}`);
  await expect(page.getByRole("region", { name: "Triaged" })).toContainText(
    "Rewrite the importer",
  );
});

test("canceling needs a reason and shows on the Canceled list", async ({
  page,
}) => {
  const key = uniqueKey();
  await createProject(page, key);
  const itemKey = await createItem(page, "Support Internet Explorer");
  await page.goto(`/${itemKey}`);

  await page.getByRole("button", { name: "More actions" }).click();
  await page.getByRole("menuitem", { name: "Cancel…" }).click();
  const submit = page
    .getByRole("dialog")
    .getByRole("button", { name: "Cancel item" });
  await expect(submit).toBeDisabled();
  await page.getByLabel("Reason").fill("No users on IE");
  await submit.click();
  await expect(page.getByTestId("hold-banner")).toContainText("No users on IE");

  await page.goto(`/canceled?project=${key}`);
  await expect(
    page.getByRole("listitem").filter({ hasText: "Support Internet Explorer" }),
  ).toContainText("No users on IE");
});
