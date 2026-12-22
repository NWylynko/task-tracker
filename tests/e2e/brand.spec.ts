import { expect, test } from "./fixtures";

/** TT-1: the icons and the manifest load for the signed-in owner. */
test("the app can be installed with its own icons", async ({ page }) => {
  await page.goto("/");
  await expect(
    page.getByRole("link", { name: "Task Tracker" }).locator("svg"),
  ).toBeVisible();

  const link = page.locator('link[rel="manifest"]');
  await expect(link).toHaveCount(1);
  // Without it, Cloudflare Access turns the browser's request away.
  await expect(link).toHaveAttribute("crossorigin", "use-credentials");
  const response = await page.request.get(
    (await link.getAttribute("href")) ?? "",
  );
  expect(response.ok()).toBe(true);
  const manifest = (await response.json()) as { icons: { src: string }[] };
  expect(manifest.icons).toHaveLength(4);

  const icons = await page
    .locator('link[rel="icon"], link[rel="apple-touch-icon"]')
    .evaluateAll((links) => links.map((icon) => icon.getAttribute("href")));
  expect(icons).toHaveLength(3);
  for (const src of [...icons, ...manifest.icons.map((icon) => icon.src)]) {
    const icon = await page.request.get(src ?? "");
    expect(icon.ok(), src ?? "").toBe(true);
    expect(icon.headers()["content-type"]).toMatch(/^image\//);
  }
});
