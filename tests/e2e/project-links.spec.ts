import type { Locator } from "@playwright/test";
import { createProject, expect, test, uniqueKey } from "./fixtures";

/** TT-22: projects link to their GitHub repos and website. */

async function expectOutbound(link: Locator, href: string) {
  await expect(link).toHaveAttribute("href", href);
  await expect(link).toHaveAttribute("target", "_blank");
  await expect(link).toHaveAttribute("rel", "noopener noreferrer");
}

test("a project's card and header link to its repos and website", async ({
  page,
  context,
}) => {
  // Nothing leaves the test: outbound pages are answered here.
  await context.route(/github\.com|example\.com/, (route) =>
    route.fulfill({ contentType: "text/html", body: "<p>Outside</p>" }),
  );
  const key = uniqueKey("L");
  const name = `Linked ${key}`;
  await createProject(page, key, name);
  const links = page.getByRole("list", { name: `${key} links` });
  await expect(links).toHaveCount(0);

  await page.goto("/settings");
  const form = page.getByRole("form", { name: `${key} settings` });
  await form.getByLabel("Repositories").fill("acme/web, acme/api");
  await form.getByLabel("Website").fill("https://www.example.com/app");
  await form.getByRole("button", { name: "Save" }).click();
  await expect(page.getByText(`Saved ${key}`)).toBeVisible();

  for (const path of [`/projects/${key}`, "/"]) {
    await page.goto(path);
    await expect(links.getByRole("link")).toHaveCount(3);
    await expectOutbound(
      links.getByRole("link", { name: "GitHub acme/web" }),
      "https://github.com/acme/web",
    );
    await expectOutbound(
      links.getByRole("link", { name: "GitHub acme/api" }),
      "https://github.com/acme/api",
    );
    await expectOutbound(
      links.getByRole("link", { name: "Website www.example.com" }),
      "https://www.example.com/app",
    );
  }

  // On the grid: a link opens its own tab and leaves the grid where it is.
  const [popup] = await Promise.all([
    page.waitForEvent("popup"),
    links.getByRole("link", { name: "GitHub acme/web" }).click(),
  ]);
  await expect(popup).toHaveURL("https://github.com/acme/web");
  await popup.close();
  await expect(page).toHaveURL(/\/$/);

  // By keyboard: from the card's own link, through each outbound link.
  const main = page.getByRole("main");
  const card = main.getByRole("link", { name: `${name} ${key}` });
  await card.focus();
  for (const label of ["acme/web", "acme/api", "www.example.com"]) {
    await page.keyboard.press("Tab");
    await expect(links.getByRole("link", { name: label })).toBeFocused();
  }

  // Between two links, the card itself opens the project.
  const first = await links
    .getByRole("link", { name: "GitHub acme/web" })
    .boundingBox();
  const second = await links
    .getByRole("link", { name: "GitHub acme/api" })
    .boundingBox();
  if (!first || !second) throw new Error("links not rendered");
  const gap = first.x + first.width;
  expect(second.x).toBeGreaterThan(gap);
  await page.mouse.click((gap + second.x) / 2, first.y + first.height / 2);
  await expect(page).toHaveURL(new RegExp(`/projects/${key}$`));
  await page.goto("/");

  // The rest of the card still opens the project. Click the stage counts, not
  // the centre: a taller neighbour stretches the card, which can put a link there.
  await main
    .locator('[data-slot="card"]')
    .filter({ has: page.getByRole("link", { name: `${name} ${key}` }) })
    .click({ position: { x: 200, y: 60 } });
  await expect(page).toHaveURL(new RegExp(`/projects/${key}$`));

  // Clearing the website removes its link.
  await page.goto("/settings");
  await form.getByLabel("Website").fill("");
  await form.getByRole("button", { name: "Save" }).click();
  await expect(page.getByText(`Saved ${key}`)).toBeVisible();
  await page.goto(`/projects/${key}`);
  await expect(links.getByRole("link")).toHaveCount(2);
});
