import { createItem, createProject, expect, test, uniqueKey } from "./fixtures";
import { openConnect, registerAgent } from "./support/agent";

test("pages and endpoints send the security headers", async ({ request }) => {
  const page = await request.get("/");
  const headers = page.headers();
  expect(headers["content-security-policy"]).toContain(
    "frame-ancestors 'none'",
  );
  expect(headers["content-security-policy"]).not.toContain("unsafe-eval");
  expect(headers["x-frame-options"]).toBe("DENY");
  expect(headers["x-content-type-options"]).toBe("nosniff");
  expect(headers["referrer-policy"]).toBe("same-origin");
  expect(headers["cross-origin-opener-policy"]).toBe("same-origin");
  expect(headers["x-powered-by"]).toBeUndefined();

  const mcp = await request.post("/mcp", { data: {} });
  expect(mcp.status()).toBe(401);
  expect(mcp.headers()["x-content-type-options"]).toBe("nosniff");

  // Claude opens agent sign-in in a popup it must keep a handle on.
  for (const path of ["/connect", "/api/auth/oauth2/authorize"]) {
    const response = await request.get(path, { maxRedirects: 0 });
    expect(response.headers()["content-security-policy"], path).toBeTruthy();
    expect(response.headers()["cross-origin-opener-policy"], path).toBe(
      undefined,
    );
  }
});

test("the main pages load without a Permissions-Policy error", async ({
  page,
}) => {
  // The fixture fails the test on any such error in the console.
  const key = uniqueKey("PP");
  await createProject(page, key);
  const itemKey = await createItem(page, "Quiet console");
  for (const path of [
    `/projects/${key}`,
    `/${itemKey}`,
    "/inbox",
    "/settings",
  ]) {
    const response = await page.goto(path);
    expect(response?.status(), path).toBe(200);
  }
});

test("agent sign-in runs under the policy", async ({ browser }) => {
  const agent = await registerAgent("CSP Agent");
  const context = await browser.newContext();
  const violations: string[] = [];
  context.on("console", (message) => {
    if (/Content Security Policy/i.test(message.text())) {
      violations.push(message.text());
    }
  });
  const page = await context.newPage();
  await openConnect(page, agent.authorizeUrl);
  expect(violations).toEqual([]);
  await context.close();
});
