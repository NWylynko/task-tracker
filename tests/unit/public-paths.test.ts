import { describe, expect, it } from "vitest";
import { isPublicPath } from "@/server/auth/public-paths";

describe("isPublicPath", () => {
  it.each([
    "/mcp",
    "/skill.md",
    "/healthz",
    "/readyz",
    "/connect",
    "/connect/wait",
    "/api/auth/oauth2/authorize",
    "/.well-known/oauth-authorization-server",
    "/.well-known/oauth-protected-resource/mcp",
    "/_next/static/chunk.js",
  ])("lets %s through without Cloudflare Access", (path) => {
    expect(isPublicPath(path)).toBe(true);
  });

  it.each([
    "/",
    "/projects/APP",
    "/APP-42",
    "/settings/agents",
    "/api/events",
    "/api/overview", // its own token, but never a Cloudflare bypass (TT-87)
    "/mcpx",
    "/connected",
    "/skill.md.bak",
    "/api/authx",
  ])("requires Cloudflare Access for %s", (path) => {
    expect(isPublicPath(path)).toBe(false);
  });
});
