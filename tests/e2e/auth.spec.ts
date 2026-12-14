import { expect, test } from "@playwright/test";
import { accessToken } from "./fixtures";

test.describe("Cloudflare Access", () => {
  test("refuses pages without an Access token", async ({ request }) => {
    const response = await request.get("/", { maxRedirects: 0 });
    expect(response.status()).toBe(403);
  });

  test("refuses an expired token", async ({ request }) => {
    const response = await request.get("/", {
      headers: {
        "cf-access-jwt-assertion": await accessToken({ expired: true }),
      },
    });
    expect(response.status()).toBe(403);
    expect(await response.text()).toContain("token expired");
  });

  test("refuses a token from another key", async ({ request }) => {
    const token = await accessToken();
    const [header, payload] = token.split(".");
    const forged = `${header ?? ""}.${payload ?? ""}.${"A".repeat(342)}`;
    const response = await request.get("/settings", {
      headers: { "cf-access-jwt-assertion": forged },
    });
    expect(response.status()).toBe(403);
  });

  test("lets a valid token through, by header or cookie", async ({
    request,
  }) => {
    const token = await accessToken();
    const byHeader = await request.get("/", {
      headers: { "cf-access-jwt-assertion": token },
    });
    expect(byHeader.status()).toBe(200);
    const byCookie = await request.get("/settings", {
      headers: { cookie: `CF_Authorization=${token}` },
    });
    expect(byCookie.status()).toBe(200);
  });

  test("keeps health checks public", async ({ request }) => {
    const health = await request.get("/healthz");
    expect(health.status()).toBe(200);
    // Built without GIT_SHA here, so the version is `dev`.
    expect(await health.json()).toEqual({
      status: "ok",
      version: expect.stringMatching(/^(dev|[0-9a-f]{7})$/) as unknown,
      builtAt: expect.stringMatching(/^\d{4}-\d\d-\d\dT/) as unknown,
    });
    expect((await request.get("/readyz")).status()).toBe(200);
  });
});
