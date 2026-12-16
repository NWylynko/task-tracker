import { createProject, expect, test, uniqueKey } from "./fixtures";
import { seedProjectWithWork } from "./support/seed";

/** TT-24: one page for everything being worked on, across projects. */
test("the sidebar's In progress link lists active tickets from every project", async ({
  page,
}) => {
  const key = uniqueKey("IP");
  await createProject(page, key, `First ${key}`);
  const second = uniqueKey("IQ");
  const itemKey = await seedProjectWithWork({
    key: second,
    name: `Second ${second}`,
    repos: [`acme/web-${second.toLowerCase()}`],
    title: `Review me ${second}`,
    prs: [77],
    status: "in_review",
  });

  await page.goto(`/projects/${key}`);
  const nav = page.getByRole("navigation", { name: "Main" });
  const link = nav.getByRole("link", { name: "In progress" });
  await link.click();
  await expect(page).toHaveURL(/\/in-progress$/);
  await expect(
    page.getByRole("heading", { level: 1, name: "In progress" }),
  ).toBeVisible();
  await expect(link).toHaveAttribute("data-active", "true");

  const row = page
    .getByRole("region", { name: "In review" })
    .getByRole("listitem")
    .filter({ hasText: `Review me ${second}` });
  await expect(row).toContainText(`Second ${second}`);
  await expect(row).toContainText("#77");

  await row.getByRole("link", { name: `Review me ${second}` }).click();
  await expect(page).toHaveURL(new RegExp(`/${itemKey}$`));
});
