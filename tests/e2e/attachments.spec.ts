import { request as playwrightRequest } from "@playwright/test";
import { createItem, createProject, expect, test, uniqueKey } from "./fixtures";
import { seedAttachment, TINY_PNG } from "./support/attachments";
import { BASE_URL } from "./support/settings";

test("attachments are served only to the owner, inert and sandboxed", async ({
  page,
}) => {
  const key = uniqueKey("AT");
  await createProject(page, key);
  const itemKey = await createItem(page, "Has a screenshot");
  const { url } = await seedAttachment(itemKey, {
    filename: "screen shot.png",
    contentType: "image/png",
    bytes: TINY_PNG,
  });

  const response = await page.request.get(url);
  expect(response.status()).toBe(200);
  const headers = response.headers();
  expect(headers["content-type"]).toBe("image/png");
  expect(headers["x-content-type-options"]).toBe("nosniff");
  expect(headers["content-disposition"]).toMatch(
    /^inline; filename="screen shot\.png"/,
  );
  expect(headers["cache-control"]).toBe("private, max-age=31536000, immutable");
  expect(headers["cross-origin-resource-policy"]).toBe("same-origin");
  // The sandboxing policy replaces the app's own for attachments.
  const policy = headers["content-security-policy"] ?? "";
  expect(policy).toContain("sandbox");
  expect(policy).toContain("default-src 'none'");
  expect(policy).not.toContain("script-src");
  expect(Buffer.from(await response.body())).toEqual(Buffer.from(TINY_PNG));

  const partial = await page.request.get(url, {
    headers: { range: "bytes=0-7" },
  });
  expect(partial.status()).toBe(206);
  expect(partial.headers()["content-range"]).toBe(
    `bytes 0-7/${String(TINY_PNG.length)}`,
  );

  // Without Cloudflare Access: refused by the proxy, never redirected.
  const anonymous = await playwrightRequest.newContext({ baseURL: BASE_URL });
  const refused = await anonymous.get(url, { maxRedirects: 0 });
  expect(refused.status()).toBe(403);
  await anonymous.dispose();

  // Opened directly, the image still renders under the sandbox policy.
  await page.goto(url);
  const size = await page
    .locator("img")
    .evaluate((image: HTMLImageElement) => image.naturalWidth);
  expect(size).toBe(1);

  // And the app embeds it under its own policy (img-src 'self').
  await page.goto(`/${itemKey}`);
  const embedded = await page.evaluate(async (src) => {
    const image = new Image();
    image.src = src;
    await image.decode();
    return image.naturalWidth;
  }, url);
  expect(embedded).toBe(1);
});

test("the app's policy allows video from itself only", async ({ request }) => {
  const policy = (await request.get("/")).headers()["content-security-policy"];
  expect(policy).toContain("media-src 'self'");
});

test("unknown attachments are 404s", async ({ page }) => {
  const response = await page.request.get(
    "/attachments/01a276d9-0000-7000-8000-000000000000",
  );
  expect(response.status()).toBe(404);
  expect(response.headers()["content-type"]).toContain("text/plain");
});
