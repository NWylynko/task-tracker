import { createItem, createProject, expect, test, uniqueKey } from "./fixtures";

test("open questions gate the move to Todo", async ({ page }) => {
  const key = uniqueKey();
  await createProject(page, key);
  const itemKey = await createItem(page, "Crash when saving a draft");
  expect(itemKey).toBe(`${key}-1`);

  await page.getByRole("link", { name: "Crash when saving a draft" }).click();
  await expect(page).toHaveURL(new RegExp(`/${itemKey}$`));

  // Triage: write the ticket and ask a question.
  await page.getByRole("button", { name: "Add a description…" }).click();
  await page
    .getByLabel("Description")
    .fill("Steps:\n\n1. Open a draft\n2. Press **Save**");
  await page.getByRole("button", { name: "Save", exact: true }).click();
  await expect(
    page.locator(".markdown strong", { hasText: "Save" }),
  ).toBeVisible();

  await page.getByRole("button", { name: "Add question" }).click();
  await page
    .getByLabel("Questions", { exact: true })
    .fill("Does it happen on mobile too?");
  await page
    .getByRole("dialog")
    .getByRole("button", { name: "Add question" })
    .click();
  await expect(page.getByTestId("question-1")).toContainText(
    "Does it happen on mobile too?",
  );

  await page.getByRole("combobox", { name: "Stage" }).click();
  await page.getByRole("option", { name: /^Triaged/ }).click();
  await expect(page.getByRole("combobox", { name: "Stage" })).toHaveText(
    /Triaged/,
  );

  // Todo is refused while the question is open, and says why.
  await page.getByRole("combobox", { name: "Stage" }).click();
  const todo = page.getByRole("option", { name: /^Todo/ });
  await expect(todo).toBeDisabled();
  await expect(todo).toContainText("1 unanswered question");
  await page.keyboard.press("Escape");

  // Answer it; now the move goes through.
  await page
    .getByTestId("question-1")
    .getByLabel("Answer to Q1")
    .fill("Yes, on iOS Safari.");
  await page
    .getByTestId("question-1")
    .getByRole("button", { name: "Answer" })
    .click();
  await expect(page.getByTestId("question-1")).toBeHidden();

  await page.getByRole("combobox", { name: "Stage" }).click();
  await page.getByRole("option", { name: /^Todo/ }).click();
  await expect(page.getByRole("combobox", { name: "Stage" })).toHaveText(
    /Todo/,
  );

  const history = page.getByRole("list", { name: "History" });
  await expect(history).toContainText("answered Q1");
  await expect(history).toContainText("moved it from Triaged to Todo");

  // The board shows it under Todo.
  await page.getByRole("link", { name: key, exact: true }).click();
  await expect(page.getByRole("region", { name: "Todo" })).toContainText(
    "Crash when saving a draft",
  );
});

test("comments render markdown and can be edited", async ({ page }) => {
  const key = uniqueKey();
  await createProject(page, key);
  const itemKey = await createItem(page, "Tidy up the settings copy");
  await page.goto(`/${itemKey}`);

  await page
    .getByLabel("Comment", { exact: true })
    .fill("Looks good, see `settings.tsx`");
  await page.getByRole("button", { name: "Comment", exact: true }).click();
  const comment = page.getByTestId("comment");
  await expect(comment.locator("code")).toHaveText("settings.tsx");

  await comment.getByRole("button", { name: "Comment actions" }).click();
  await page.getByRole("menuitem", { name: "Edit" }).click();
  await page.getByLabel("Edit comment").fill("Actually, let's rename it.");
  await comment.getByRole("button", { name: "Save" }).click();
  await expect(comment).toContainText("Actually, let's rename it.");
  await expect(comment).toContainText("edited");
});

test("an in-progress ticket nobody has claimed says so", async ({ page }) => {
  const key = uniqueKey();
  await createProject(page, key);
  const itemKey = await createItem(page, "Imported mid-flight", {
    start: "Todo",
  });
  await page.goto(`/${itemKey}`);

  // The owner's stage control moves without claiming, as before.
  await page.getByRole("combobox", { name: "Stage" }).click();
  await page.getByRole("option", { name: /^In Progress/ }).click();
  await expect(page.getByRole("combobox", { name: "Stage" })).toHaveText(
    /In Progress/,
  );
  await expect(
    page.getByText("In progress, but nobody has claimed it."),
  ).toBeVisible();

  await page.goto(`/projects/${key}`);
  const row = page
    .getByRole("listitem")
    .filter({ hasText: "Imported mid-flight" });
  await expect(row).toContainText("unclaimed");
});

test("external links open in a new tab and can be removed", async ({
  page,
}) => {
  const key = uniqueKey();
  await createProject(page, key);
  const itemKey = await createItem(page, "Came from Linear");
  await page.goto(`/${itemKey}`);

  const url = "https://linear.app/acme/issue/TASK-260/came-from-linear";
  await page.getByRole("button", { name: "Add link" }).click();
  const form = page.getByRole("form", { name: "Add a link" });
  await form.getByLabel("Link URL").fill(url);
  await form.getByLabel("Link title").fill("TASK-260 in Linear");
  await form.getByRole("button", { name: "Add" }).click();

  const links = page.getByRole("list", { name: "External links" });
  const link = links.getByRole("link", { name: "TASK-260 in Linear" });
  await expect(link).toHaveAttribute("href", url);
  await expect(link).toHaveAttribute("target", "_blank");
  await expect(link).toHaveAttribute("rel", "noopener noreferrer");
  await expect(links.getByRole("img", { name: "Linear" })).toBeVisible();

  // Searching by the Linear key finds the ticket.
  await page.goto(`/projects/${key}?q=TASK-260`);
  await expect(
    page.getByRole("link", { name: "Came from Linear" }),
  ).toBeVisible();

  await page.goto(`/${itemKey}`);
  await page
    .getByRole("button", { name: "Remove link TASK-260 in Linear" })
    .click();
  await expect(page.getByText("No external links.")).toBeVisible();
});
