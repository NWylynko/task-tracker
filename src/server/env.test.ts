import { describe, expect, it } from "vitest";
import { parseEnv } from "./env";

const base = {
  DATABASE_URL: "postgres://u:p@localhost:5432/db",
  PUBLIC_URL: "https://tracker.example.com/",
  BETTER_AUTH_SECRET: "x".repeat(32),
  CF_ACCESS_TEAM_DOMAIN: "team.cloudflareaccess.com",
  CF_ACCESS_AUD: "aud-tag",
};

describe("parseEnv", () => {
  it("accepts a complete production configuration", () => {
    const env = parseEnv({ ...base, NODE_ENV: "production" });
    expect(env.PUBLIC_URL).toBe("https://tracker.example.com");
    expect(env.CLAIM_STALE_HOURS).toBe(4);
    expect(env.AUTH_DEV_BYPASS).toBe(false);
    expect(env.MCP_EXTRA_REDIRECT_URIS).toEqual([]);
  });

  it("requires Cloudflare Access settings unless the dev bypass is on", () => {
    expect(() => parseEnv({ ...base, CF_ACCESS_AUD: undefined })).toThrow(
      /CF_ACCESS_AUD/,
    );
    expect(() =>
      parseEnv({ ...base, CF_ACCESS_AUD: undefined, AUTH_DEV_BYPASS: "true" }),
    ).not.toThrow();
  });

  it("refuses the dev bypass in production", () => {
    expect(() =>
      parseEnv({ ...base, NODE_ENV: "production", AUTH_DEV_BYPASS: "true" }),
    ).toThrow(/must not be set in production/);
  });

  it("names every problem and points at .env.example", () => {
    expect(() => parseEnv({})).toThrow(
      /DATABASE_URL[\s\S]*PUBLIC_URL[\s\S]*\.env\.example/,
    );
  });

  it("splits extra redirect URIs", () => {
    const env = parseEnv({
      ...base,
      MCP_EXTRA_REDIRECT_URIS:
        "https://a.example.com/cb, https://b.example.com/cb",
    });
    expect(env.MCP_EXTRA_REDIRECT_URIS).toEqual([
      "https://a.example.com/cb",
      "https://b.example.com/cb",
    ]);
  });
});
