import { beforeEach, describe, expect, it, vi } from "vitest";
import * as uploadRoute from "@/app/api/uploads/[id]/route";
import * as uploadsRoute from "@/app/api/uploads/route";
import { readerMaySend } from "@/server/auth/reader";
import { getOwner, getViewer } from "@/server/auth/session";
import type { Viewer } from "@/server/domain/actor";

/**
 * The two gates a reader meets, each on its own. In the running app the proxy
 * stops an upload first, so the end-to-end tests can't show that the route
 * would refuse it too (tests/e2e/review-agent.spec.ts covers the rest).
 */

const signedIn = vi.hoisted((): { viewer?: unknown } => ({}));

vi.mock("next/headers", () => ({
  headers: () => Promise.resolve(new Headers()),
  cookies: () => Promise.resolve({ get: () => undefined }),
}));
vi.mock("next/cache", () => ({ io: () => Promise.resolve() }));
vi.mock(import("@/server/auth/access"), async (original) => ({
  ...(await original()),
  identifyViewer: () => Promise.resolve(signedIn.viewer as Viewer),
}));
vi.mock("@/server/realtime/change-marker", () => ({
  changeMarker: () => Promise.resolve("1:1:"),
}));
vi.mock("@/server/logger", () => ({ logger: { warn: () => undefined } }));

const reader: Viewer = { kind: "reader", name: "review-agent" };

beforeEach(() => {
  signedIn.viewer = reader;
});

describe("the data access layer", () => {
  it("refuses a reader wherever the owner is asked for", async () => {
    await expect(getViewer()).resolves.toEqual(reader);
    await expect(getOwner()).rejects.toMatchObject({ code: "forbidden" });
  });

  it("refuses a reader in every upload route", async () => {
    const send = (method: string) =>
      new Request("http://tracker.test/api/uploads/1", {
        method,
        headers: { origin: "http://tracker.test", host: "tracker.test" },
        ...(method === "DELETE" ? {} : { body: "{}" }),
      });
    const context = { params: Promise.resolve({ id: "1" }) };
    for (const response of [
      await uploadsRoute.POST(send("POST")),
      await uploadRoute.PUT(send("PUT"), context),
      await uploadRoute.DELETE(send("DELETE"), context),
    ]) {
      expect(response.status).toBe(403);
      expect(await response.json()).toMatchObject({ code: "forbidden" });
    }
  });
});

describe("the proxy", () => {
  const action = { "next-action": "abc" };
  it.each([
    ["GET", "/APP-42", {}, true],
    ["HEAD", "/attachments/1", {}, true],
    ["GET", "/api/events", {}, true],
    ["POST", "/APP-42", action, true], // run() decides
    ["POST", "/APP-42", {}, false],
    ["PUT", "/APP-42", action, false],
    ["DELETE", "/attachments/1", {}, false],
    ["POST", "/api/uploads", action, false],
    ["POST", "/api/events", action, false],
    ["GET", "/api/a-route-added-later", {}, false],
  ])("a reader's %s %s %j: %s", (method, path, headers, allowed) => {
    expect(readerMaySend(method, path, new Headers(headers))).toBe(allowed);
  });
});
